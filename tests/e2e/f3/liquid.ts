// Fluid made by hand: ropes, runs over the fabric, pools, drops and strings, at the particle spacing of a tier, with a
// little disorder, and moving. It stands in for the simulation, whose outputs have the same form.

import { InstancedBufferAttribute, Vector3 } from 'three/webgpu';
import type { FabricOutputs, ParticleOutputs, SegmentOutputs } from '../../../src/contracts/simulation';

/** Not marked as dynamic: three.js would upload it again before every pass, which the buffers of the simulation never need. */
const instanced = (count: number) => new InstancedBufferAttribute(new Float32Array(count * 4), 4);

/** Same number for the same input, 0 to 1. */
function hash(...at: number[]): number {
  let h = 2166136261;
  for (const value of at) h = Math.imul(h ^ Math.round(value * 1009), 16777619) ^ (h >>> 13);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

export type Path = (s: number) => Vector3;

export class Liquid {
  readonly fluid: ParticleOutputs & { count: number };
  readonly strings: SegmentOutputs & { count: number };
  time = 0;
  /** Radius over spacing that particles have in the outputs. */
  static readonly RADIUS = 0.8;

  constructor(readonly spacing: number, readonly disorder = 0.16, max = 65536) {
    this.fluid = { maxCount: max, count: 0, drawArgs: null, position: instanced(max), axis: instanced(max), velocity: instanced(max) };
    this.strings = { maxCount: 4096, count: 0, drawArgs: null, a: instanced(4096), b: instanced(4096) };
  }

  clear(): void {
    this.fluid.count = this.strings.count = 0;
  }

  finish(): void {
    for (const part of [this.fluid.position, this.fluid.axis, this.fluid.velocity, this.strings.a, this.strings.b]) part.needsUpdate = true;
  }

  add(at: Vector3, axis: Vector3, ratio: number, fluid: number, size = 1): void {
    const i = this.fluid.count;
    if (i >= this.fluid.maxCount) return;
    this.fluid.count++;
    const off = (k: number) => (hash(i, k) - 0.5) * 2 * this.disorder * this.spacing * Math.cos(this.time * (3 + 2 * hash(i, k + 7)) + 6 * hash(i, k + 3));
    this.fluid.position.setXYZW(i, at.x + off(0), at.y + off(1), at.z + off(2), Liquid.RADIUS * this.spacing * size);
    this.fluid.axis.setXYZW(i, axis.x, axis.y, axis.z, ratio);
    this.fluid.velocity.setXYZW(i, 0, 0, 0, fluid);
  }

  /** A round strand along a path of the given length. The particles travel along it. */
  strand(path: Path, length: number, radius: (s: number) => number, fluid: number, speed = 0.6): void {
    const { spacing } = this;
    const layers = Math.max(1, Math.round(length / (spacing * 0.92)));
    const step = length / layers;
    for (let layer = 0; layer < layers; layer++) {
      const s = (layer * step + this.time * speed) % length;
      const at = path(s);
      const along = path(Math.min(s + 1e-3, length)).sub(path(Math.max(s - 1e-3, 0))).normalize();
      const side = new Vector3(0.3, 0.1, 0.9).cross(along).normalize();
      const up = along.clone().cross(side);
      const r = Math.max(radius(s) - spacing * 0.5, 0);
      const rings = Math.round(r / spacing);
      for (let ring = 0; ring <= rings; ring++) {
        const around = ring === 0 ? 1 : ring * 6;
        for (let k = 0; k < around; k++) {
          const angle = (2 * Math.PI * (k + (layer % 2) * 0.5)) / around + layer * 0.7;
          const away = rings === 0 ? 0 : (ring / rings) * r;
          this.add(at.clone().addScaledVector(side, Math.cos(angle) * away).addScaledVector(up, Math.sin(angle) * away), along, 1.35, fluid);
        }
      }
    }
  }

  /** A ball or a drop that hangs from a thin neck. */
  drop(centre: Vector3, radius: number, fluid: number, neck = 0): void {
    const { spacing } = this;
    const n = Math.ceil((radius + neck) / spacing);
    for (let y = -n; y <= n; y++) {
      for (let x = -n; x <= n; x++) {
        for (let z = -n; z <= n; z++) {
          const p = new Vector3(x + (Math.abs(y) % 2) * 0.5, y * 0.87, z + (Math.abs(y) % 2) * 0.5).multiplyScalar(spacing);
          const wide = p.y > 0 && neck > 0 ? (radius - spacing * 0.5) * Math.max(0, 1 - p.y / (radius + neck)) ** 0.8 : 0;
          const inside = p.y > 0 && neck > 0 ? Math.hypot(p.x, p.z) <= wide : p.length() <= radius - spacing * 0.4;
          if (inside) this.add(p.add(centre), new Vector3(0, 1, 0), 1, fluid);
        }
      }
    }
  }

  /** Fluid that lies on the fabric. `height` is its thickness, 0 where there is none. `u` and `v` run around and along. */
  sheet(skin: Skin, from: readonly [number, number], to: readonly [number, number], height: (u: number, v: number) => number, fluid: number, flow = 0): void {
    const { spacing } = this;
    const [nu, nv] = [((to[0] - from[0]) * skin.size[0]) / spacing, ((to[1] - from[1]) * skin.size[1]) / spacing];
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        for (let layer = 0; layer < 6; layer++) {
          const u = from[0] + (((i + (layer % 2) * 0.5 + (j % 2) * 0.5 + this.time * flow) % nu) / nu) * (to[0] - from[0]);
          const v = from[1] + ((j + (layer % 2) * 0.5) / nv) * (to[1] - from[1]);
          const lift = (layer + 0.55) * spacing * 0.85;
          if (lift > height(u, v)) break;
          const { at, normal } = skin.at(u, v);
          this.add(at.addScaledVector(normal, lift), normal, 0.75, fluid);
        }
      }
    }
  }

  /** A string that gets thinner towards its middle. */
  string(from: Vector3, to: Vector3, thick: number, thin: number, fluid: number, sag = 0): void {
    const parts = Math.max(2, Math.round((from.distanceTo(to) / this.spacing) * 0.8));
    const at = (k: number) => {
      const p = from.clone().lerp(to, k / parts);
      p.y -= Math.sin((Math.PI * k) / parts) * sag;
      return p;
    };
    for (let k = 0; k < parts; k++) {
      const middle = Math.sin((Math.PI * (k + 0.5)) / parts);
      const radius = thin + (thick - thin) * (1 - middle) ** 2.2;
      const [a, b] = [at(k), at(k + 1)];
      const i = this.strings.count++;
      this.strings.a.setXYZW(i, a.x, a.y, a.z, radius);
      this.strings.b.setXYZW(i, b.x, b.y, b.z, fluid);
    }
  }
}

/** The fabric as a surface to pour on. */
export class Skin {
  readonly size: readonly [number, number];
  readonly top: readonly [number, number];
  constructor(private readonly fabric: FabricOutputs) {
    this.size = fabric.uvWorldSize;
    this.top = this.highest(() => true);
  }
  /** The highest place of those that fit. */
  highest(fits: (point: Vector3) => boolean): readonly [number, number] {
    const { position, vertexCount, cells: [nu, nv] } = this.fabric;
    let [best, height] = [0, -Infinity];
    for (let i = 0; i < vertexCount; i++) {
      if (position.getY(i) > height && fits(new Vector3().fromBufferAttribute(position, i))) [best, height] = [i, position.getY(i)];
    }
    return [(best % (nu + 1)) / nu, Math.floor(best / (nu + 1)) / nv];
  }
  at(u: number, v: number): { at: Vector3; normal: Vector3 } {
    const [nu, nv] = this.fabric.cells;
    const [x, y] = [(((u % 1) + 1) % 1) * nu, (((v % 1) + 1) % 1) * nv];
    const [i, j] = [Math.min(Math.floor(x), nu - 1), Math.min(Math.floor(y), nv - 1)];
    const read = (buffer: FabricOutputs['position']) => {
      const get = (a: number, b: number) => new Vector3().fromBufferAttribute(buffer, b * (nu + 1) + a);
      return get(i, j).lerp(get(i + 1, j), x - i).lerp(get(i, j + 1).lerp(get(i + 1, j + 1), x - i), y - j);
    };
    return { at: read(this.fabric.position), normal: read(this.fabric.normal).normalize() };
  }
}

/** A pour over the top of the fabric: rope, pool, runs of different length, and drops that hang below. */
export function pour(liquid: Liquid, skin: Skin, fluid: number, options: { readonly rope?: number; readonly shift?: number; readonly runs?: number; readonly thick?: number; readonly long?: number; readonly at?: readonly [number, number] } = {}): void {
  const { rope = 0.02, shift = 0, runs = 7, thick = 1, long = 1, at = skin.top } = options;
  const [u0, v0] = [at[0], at[1] + shift / skin.size[1]];
  const [wu, wv] = skin.size;
  if (rope > 0) {
    const foot = skin.at(u0, v0);
    const sway = (s: number) => new Vector3(Math.sin(s * 5 + liquid.time * 1.4) * 0.006, 0, Math.cos(s * 4 + liquid.time) * 0.004);
    liquid.strand((s) => foot.at.clone().add(new Vector3(0, 0.6 - s, 0)).add(sway(s)), 0.585, (s) => rope * (1.12 - s * 0.25 + Math.max(0, s - 0.54) * 9), fluid, 1.2);
  }
  // Runs that leave the pool to both sides, each with a swollen end.
  const list = Array.from({ length: runs }, (_, k) => {
    const side = k % 2 ? 1 : -1;
    return {
      side, v: v0 + ((k - (runs - 1) / 2) * 0.047 + (hash(k, 1) - 0.5) * 0.02) / wv, length: Math.min(0.47, (0.16 + 0.3 * hash(k, 2) ** 0.7) * long),
      width: (0.013 + 0.008 * hash(k, 3)) * (0.8 + 0.2 * thick), wave: hash(k, 4) * 6,
    };
  });
  const reach = (runs * 0.047) / 2 + 0.035;
  liquid.sheet(skin, [u0 - 0.5, v0 - (reach + 0.03) / wv], [u0 + 0.5, v0 + (reach + 0.03) / wv], (u, v) => {
    const [x, y] = [(u - u0) * wu, (v - v0) * wv];
    const pool = 1 - (x / 0.115) ** 2 - (y / reach) ** 2;
    let height = pool > 0 ? 0.034 * thick * pool ** 0.45 : 0;
    for (const run of list) {
      const s = x * run.side;
      const end = run.length * wu * 1.0;
      if (s < 0 || s > end) continue;
      const bulb = Math.exp(-(((s - end + 0.03) / 0.028) ** 2));
      const neck = Math.exp(-s / 0.09) * 0.012;
      const width = run.width + bulb * 0.007 + neck;
      const off = (y - (run.v - v0) * wv - Math.sin(s * 13 + run.wave) * 0.004) / width;
      const cap = s > end - width ? 1 - ((s - end + width) / width) ** 2 : 1;
      const profile = (1 - off * off) * cap;
      if (profile > 0) height = Math.max(height, (0.017 + bulb * 0.012) * thick * profile ** 0.5);
    }
    return height;
  }, fluid, 0.6);
  // Drops under the tube, at different stages of letting go.
  for (const [k, lift] of [[-0.09, 0.05], [0.035, 0.028]] as const) {
    const under = skin.at(u0 + 0.5, v0 + k / wv);
    liquid.sheet(skin, [u0 + 0.5 - 0.05 / wu, v0 + (k - 0.05) / wv], [u0 + 0.5 + 0.05 / wu, v0 + (k + 0.05) / wv],
      (u, v) => 0.03 * Math.max(0, 1 - Math.hypot((u - u0 - 0.5) * wu, (v - v0) * wv - k) / 0.045), fluid);
    liquid.drop(under.at.clone().add(new Vector3(0, -lift - 0.03, 0)), 0.03, fluid, lift * 0.9);
  }
  liquid.drop(skin.at(u0 + 0.5, v0 - 0.09 / wv).at.add(new Vector3(0, -0.24 - ((liquid.time * 0.7) % 0.6), 0)), 0.024, fluid, 0.03);
}
