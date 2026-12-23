// Stain, film and moisture of the stub fabric, and the film volume of the object.

import {
  ClampToEdgeWrapping, Data3DTexture, DataTexture, DataUtils, HalfFloatType, LinearFilter, RepeatWrapping, RGBAFormat,
  RGFormat, UnsignedByteType, type Vector3,
} from 'three/webgpu';
import { TIER_SPECS } from '../contracts/quality';
import type { Grid } from './grid';

/** Thickest film, in world units. */
const MAX_FILM = 0.03;
export const VOLUME_HALF_EXTENT = 1.6;

export type LinearColor = readonly [number, number, number];

export interface Stamp {
  readonly u: number;
  readonly v: number;
  /** World units. */
  readonly radius: number;
  readonly color: LinearColor;
  /** Share of the stain that the centre takes on, 0 to 1. */
  readonly stain: number;
  /** Film thickness that is added at the centre, in world units. */
  readonly film: number;
  readonly gloss: number;
}

/** Float values for the stub and for readback, and a half float texture for the renderer. */
class FloatMap {
  readonly values: Float32Array;
  readonly texture: DataTexture;
  private readonly half: Uint16Array;
  private readonly dirtyRows: Uint8Array;

  constructor(readonly width: number, readonly height: number, readonly channels: 2 | 4, closedV: boolean) {
    this.values = new Float32Array(width * height * channels);
    this.half = new Uint16Array(this.values.length);
    this.dirtyRows = new Uint8Array(height);
    this.texture = new DataTexture(this.half, width, height, channels === 4 ? RGBAFormat : RGFormat, HalfFloatType);
    this.texture.magFilter = this.texture.minFilter = LinearFilter;
    this.texture.wrapS = RepeatWrapping;
    this.texture.wrapT = closedV ? RepeatWrapping : ClampToEdgeWrapping;
    this.texture.needsUpdate = true;
  }

  touch(row: number): void {
    this.dirtyRows[row] = 1;
  }

  clear(): void {
    this.values.fill(0);
    this.dirtyRows.fill(1);
  }

  commit(): void {
    const rowLength = this.width * this.channels;
    this.dirtyRows.forEach((dirty, row) => {
      if (!dirty) return;
      for (let i = row * rowLength; i < (row + 1) * rowLength; i++) this.half[i] = DataUtils.toHalfFloat(this.values[i]!);
      this.texture.needsUpdate = true;
    });
    this.dirtyRows.fill(0);
  }
}

export class StubMaps {
  readonly stain: FloatMap;
  readonly film: FloatMap;
  readonly moisture: FloatMap;
  readonly volume: Data3DTexture;
  private readonly volumeSize = TIER_SPECS.lite.sdfResolution;

  constructor(private readonly grid: Grid) {
    const [width, height] = [grid.cells[0] * TIER_SPECS.lite.texelsPerCell, grid.cells[1] * TIER_SPECS.lite.texelsPerCell];
    this.stain = new FloatMap(width, height, 4, grid.closedV);
    this.film = new FloatMap(width, height, 4, grid.closedV);
    this.moisture = new FloatMap(width, height, 2, grid.closedV);
    const n = this.volumeSize;
    this.volume = new Data3DTexture(new Uint8Array(n ** 3 * 4), n, n, n);
    this.volume.format = RGBAFormat;
    this.volume.type = UnsignedByteType;
    this.volume.magFilter = this.volume.minFilter = LinearFilter;
    this.volume.needsUpdate = true;
  }

  clear(): void {
    for (const map of [this.stain, this.film, this.moisture]) map.clear();
    (this.volume.image.data as Uint8Array).fill(0);
    this.volume.needsUpdate = true;
  }

  stamp({ u, v, radius, color, stain, film, gloss }: Stamp): void {
    const { stain: s, film: f, moisture: m } = this;
    this.eachTexel(u, v, radius, (texel, row, falloff) => {
      const at = texel * 4;
      const soaked = stain * falloff;
      const before = f.values[at + 3]!;
      const added = Math.min(MAX_FILM - before, film * falloff);
      for (let k = 0; k < 3; k++) {
        s.values[at + k] = s.values[at + k]! * (1 - soaked) + color[k]! * soaked;
        f.values[at + k] = f.values[at + k]! + color[k]! * added;
      }
      s.values[at + 3] = s.values[at + 3]! * (1 - soaked) + soaked;
      f.values[at + 3] = before + added;
      m.values[texel * 2] = Math.max(m.values[texel * 2]!, falloff);
      m.values[texel * 2 + 1] = m.values[texel * 2 + 1]! * (1 - falloff) + gloss * falloff;
      for (const map of [s, f, m]) map.touch(row);
    });
  }

  wipe(u: number, v: number, radius: number): void {
    this.eachTexel(u, v, radius, (texel, row, falloff) => {
      for (const map of [this.stain, this.film, this.moisture]) {
        for (let k = 0; k < map.channels; k++) map.values[texel * map.channels + k]! *= 1 - falloff;
        map.touch(row);
      }
    });
  }

  /** `keep` is the share of film and moisture that is left. The stain stays. */
  dry(keep: number): void {
    const { film, moisture } = this;
    for (let row = 0; row < film.height; row++) {
      let wet = false;
      for (let texel = row * film.width; texel < (row + 1) * film.width; texel++) {
        if (moisture.values[texel * 2] === 0 && film.values[texel * 4 + 3] === 0) continue;
        wet = true;
        const left = moisture.values[texel * 2]! < 1e-3 ? 0 : keep;
        moisture.values[texel * 2]! *= left;
        for (let k = 0; k < 4; k++) film.values[texel * 4 + k]! *= left;
      }
      if (wet) {
        film.touch(row);
        moisture.touch(row);
      }
    }
  }

  /** Adds a soft sphere to the object film, or with `color` null removes one. */
  stampVolume(centre: Vector3, radius: number, color: LinearColor | null, strength: number): void {
    const n = this.volumeSize;
    const data = this.volume.image.data as Uint8Array;
    const voxel = (2 * VOLUME_HALF_EXTENT) / n;
    const c = centre.toArray().map((x) => (x + VOLUME_HALF_EXTENT) / voxel - 0.5);
    const reach = radius / voxel;
    const range = (x: number) => [Math.max(0, Math.ceil(x - reach)), Math.min(n - 1, Math.floor(x + reach))] as const;
    const [[x0, x1], [y0, y1], [z0, z1]] = [range(c[0]!), range(c[1]!), range(c[2]!)];
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const share = strength * soft(Math.hypot(x - c[0]!, y - c[1]!, z - c[2]!) / reach);
          const at = ((z * n + y) * n + x) * 4;
          for (let k = 0; k < 4; k++) {
            const value = color === null ? 0 : (color[k] ?? 1);
            data[at + k] = Math.round(data[at + k]! * (1 - share) + 255 * value * share);
          }
        }
      }
    }
    this.volume.needsUpdate = true;
  }

  commit(): void {
    for (const map of [this.stain, this.film, this.moisture]) map.commit();
  }

  dispose(): void {
    for (const map of [this.stain, this.film, this.moisture]) map.texture.dispose();
    this.volume.dispose();
  }

  private eachTexel(u: number, v: number, radius: number, visit: (texel: number, row: number, falloff: number) => void): void {
    const { width, height } = this.stain;
    const { uvWorldSize, closedV } = this.grid;
    const [texelU, texelV] = [uvWorldSize[0] / width, uvWorldSize[1] / height];
    const [x, y] = [u * width - 0.5, v * height - 0.5];
    const [reachX, reachY] = [Math.min(width / 2 - 1, radius / texelU), Math.min(height / 2 - 1, radius / texelV)];
    for (let j = Math.ceil(y - reachY); j <= y + reachY; j++) {
      if (!closedV && (j < 0 || j >= height)) continue;
      const row = (j + height) % height;
      for (let i = Math.ceil(x - reachX); i <= x + reachX; i++) {
        const falloff = soft(Math.hypot((i - x) * texelU, (j - y) * texelV) / radius);
        if (falloff > 0) visit(row * width + ((i + width) % width), row, falloff);
      }
    }
  }
}

/** 1 at the centre, 0 from a distance of 1 on, and smooth between. */
function soft(distance: number): number {
  return distance >= 1 ? 0 : (1 - distance * distance) ** 2;
}
