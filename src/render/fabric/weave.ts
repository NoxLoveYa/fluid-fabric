// The weave on the GPU: the contract functions in TSL, and textures with what the shader needs around each thread.

import {
  ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, RGBAFormat,
  UnsignedByteType, type Node,
} from 'three/webgpu';
import { float, max, min, select, sqrt, step, vec2 } from 'three/tsl';
import type { FabricType } from '../../contracts/settings';
import { FINENESS, type WeaveTile } from '../../contracts/weave';

type Float = Node<'float'>;

/** `threadHalfWidth` of src/contracts/weave.ts. */
export function threadHalfWidth(threadThickness: Float, strainU: Float, strainV: Float): Float {
  const stretch = max(0.25, sqrt(max(0, strainU.mul(strainV))));
  return min(1, threadThickness.div(stretch.mul(sqrt(stretch))));
}

/** `openingClearance` of src/contracts/weave.ts. */
export function openingClearance(
  tileR: Float, tileA: Float, type: FabricType, netSize: Float, halfWidth: Float, strainU: Float, strainV: Float,
): Float {
  const closed = netSize.mul(-0.5);
  if (type === 'latex') return closed;
  const open = tileR.sub(halfWidth).mul(0.5).mul(netSize).mul(min(strainU, strainV)).div(FINENESS[type]);
  return select(tileA.greaterThan(0.5), closed, open);
}

/**
 * Share of a pixel that a thread covers, when `half` is half the width of the pixel in the unit of channel R. It is
 * exact for one straight thread, so a thread keeps its weight when it gets thinner than a pixel.
 */
export function threadCoverage(tileR: Float, halfWidth: Float, half: Float): Float {
  const inside = min(halfWidth, tileR.add(half)).sub(max(halfWidth.negate(), tileR.sub(half)));
  return inside.div(half.mul(2)).clamp(0, 1);
}

/** Unit direction along the thread from the cosine and sine of twice its angle. The sign is arbitrary. */
export function threadDirection(double: Node<'vec2'>): Node<'vec2'> {
  // Of the two forms, the one that is far from zero.
  const upright = step(double.x, 0);
  return vec2(double.x.add(1).mul(upright.oneMinus()).add(double.y.mul(upright)),
    double.y.mul(upright.oneMinus()).add(float(1).sub(double.x).mul(upright))).normalize();
}

export interface WeaveTextures {
  /** The tile: distance, height, direction, motif. */
  readonly tile: DataTexture;
  /** RG: away from the thread, 0.5 is zero. Inside a motif the slope of its relief. BA: double angle of the thread. */
  readonly frame: DataTexture;
  /** Mean coverage by half width, from 0 to 1. */
  readonly coverage: DataTexture;
  /** Growth of channel R over one repeat, measured straight away from a thread. */
  readonly steepness: number;
  dispose(): void;
}

const signed = (value: number) => Math.round((Math.min(1, Math.max(-1, value)) * 0.5 + 0.5) * 255);

export function weaveTextures({ type, data, size, coverage }: WeaveTile): WeaveTextures {
  const frame = new Uint8Array(data.length);
  const at = (x: number, y: number, channel: number) => data[(((y + size) % size) * size + ((x + size) % size)) * 4 + channel]! / 255;
  const slope = (x: number, y: number, channel: number) => [
    ((at(x + 1, y, channel) - at(x - 1, y, channel)) * size) / 2, ((at(x, y + 1, channel) - at(x, y - 1, channel)) * size) / 2,
  ] as const;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inMotif = at(x, y, 3) > 0.5;
      const [du, dv] = slope(x, y, inMotif ? 1 : 0);
      const length = Math.hypot(du, dv);
      // The height of a motif rises by about 1 over a few texels, which stands for a slope of 45 degrees.
      const scale = inMotif ? -8 / size : 1 / Math.max(length, 1e-6);
      const angle = 2 * Math.PI * at(x, y, 2);
      frame.set([signed(du * scale), signed(dv * scale), signed(Math.cos(angle)), signed(Math.sin(angle))], (y * size + x) * 4);
    }
  }

  const repeating = (bytes: Uint8Array) => {
    const result = new DataTexture(bytes as Uint8Array<ArrayBuffer>, size, size, RGBAFormat, UnsignedByteType);
    result.wrapS = result.wrapT = RepeatWrapping;
    result.magFilter = LinearFilter;
    result.minFilter = LinearMipmapLinearFilter;
    result.generateMipmaps = true;
    result.anisotropy = 8;
    result.needsUpdate = true;
    return result;
  };
  const shares = Uint8Array.from(coverage, (share) => Math.round(share * 255));
  const table = new DataTexture(shares, shares.length, 1, RedFormat, UnsignedByteType);
  table.wrapS = ClampToEdgeWrapping;
  table.magFilter = table.minFilter = LinearFilter;
  table.needsUpdate = true;
  const textures = { tile: repeating(data), frame: repeating(frame), coverage: table };
  return {
    ...textures,
    steepness: 2 * FINENESS[type],
    dispose: () => Object.values(textures).forEach((texture) => texture.dispose()),
  };
}
