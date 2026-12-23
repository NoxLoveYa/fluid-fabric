// The maps and the film of the object go to the main thread, which uploads each as a whole texture. Only one of the four
// goes in a frame, the next that has changed, so that no frame pays for more than one upload.

import type { ObjectFilm } from '../objectFilm';
import type { CpuMaps } from './maps';
import { FILM, MOISTURE, STAIN } from './maps';

/** The film of the object, after the three maps. */
export const VOLUME = 8;

export interface MapArrays {
  /** Half floats, as the textures hold them. */
  readonly stainMap: Uint16Array<ArrayBuffer>;
  readonly filmMap: Uint16Array<ArrayBuffer>;
  readonly moistureMap: Uint16Array<ArrayBuffer>;
  readonly objectFilm: Uint8Array<ArrayBuffer>;
}

export class MapWriter {
  private next = 0;

  /**
   * Writes the rows that have changed of one map, or the film of the object, into the arrays, which keep what they held
   * before. Returns which one, or 0.
   */
  write(maps: CpuMaps, film: ObjectFilm, out: MapArrays): number {
    for (let k = 0; k < 4; k++) {
      const turn = (this.next + k) % 4;
      const kind = 1 << turn;
      if (kind === VOLUME ? !film.changed : !maps.changed.some((changed) => changed & kind)) continue;
      this.next = turn + 1;
      if (kind === VOLUME) {
        out.objectFilm.set(film.data);
        film.changed = false;
      } else if (kind === STAIN) rows(maps, STAIN, maps.stain, out.stainMap, 4);
      else if (kind === FILM) rows(maps, FILM, maps.film, out.filmMap, 4);
      else rows(maps, MOISTURE, maps.moisture, out.moistureMap, 2);
      return kind;
    }
    return 0;
  }
}

function rows(maps: CpuMaps, kind: number, map: Float32Array, out: Uint16Array, channels: number): void {
  const { width, height, changed } = maps;
  const bits = new Int32Array(map.buffer, map.byteOffset, map.length);
  for (let y = 0; y < height; y++) {
    if (!(changed[y]! & kind)) continue;
    changed[y] = changed[y]! & ~kind;
    for (let k = y * width * channels, end = k + width * channels; k < end; k++) out[k] = half(bits[k]!);
  }
}

/** A half float from the bits of a float that is not negative. What is too small for a half float is 0. */
function half(bits: number): number {
  if (bits < 0x38800000) return 0;
  return bits >= 0x477fe000 ? 0x7bff : (bits - 0x38000000 + 0x1000) >> 13;
}
