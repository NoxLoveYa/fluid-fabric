// Ballistic particles that stick to the first surface point, slide down and drop off, and the strings between them.

import { Color, DynamicDrawUsage, InstancedBufferAttribute, Vector3 } from 'three/webgpu';
import { TIER_SPECS } from '../contracts/quality';
import { FLUID_IDS, type FluidId, type Settings } from '../contracts/settings';
import type { ParticleOutputs, SegmentOutputs, Vec3 } from '../contracts/simulation';
import { FABRIC_OFFSET } from './grid';
import type { StubFabric } from './fabric';
import type { LinearColor, StubMaps } from './maps';

export const MAX_PARTICLES = TIER_SPECS.lite.maxParticles;
/** A particle disappears when this share of its mass is left. */
const LAST_MASS = 0.15;
const LOSS_PER_SECOND = 0.09;
const BUCKET = 0.08;
const SCENE = { side: 1.6, bottom: -1.8, top: 2.5 };

type Place = 'falling' | 'fabric' | 'object';

interface Particle {
  readonly fluid: number;
  /** Position in the order of emission, and the size of one layer of the rope. */
  readonly order: number;
  readonly layer: number;
  readonly fullRadius: number;
  readonly position: Vector3;
  readonly velocity: Vector3;
  mass: number;
  place: Place;
  /** True once the particle is between the fabric and the object. */
  inside: boolean;
  /** Seconds spent hanging from an underside. */
  hanging: number;
  u: number;
  v: number;
}

export interface Nozzle {
  readonly position: Vec3;
  readonly fluid: FluidId;
  /** Direction of the stream, or null for straight down. */
  readonly aim: Vector3 | null;
}

export class StubParticles {
  readonly fluid: ParticleOutputs & { count: number };
  readonly strings: SegmentOutputs & { count: number };
  maxLive = MAX_PARTICLES;
  private list: Particle[] = [];
  private emitted = 0;
  private pendingLayers = 0;
  private buckets = new Map<number, number[]>();
  private bucketVersion = -1;

  constructor(
    private readonly fabric: StubFabric, private readonly maps: StubMaps, private readonly random: () => number,
  ) {
    this.fluid = {
      maxCount: MAX_PARTICLES, count: 0, drawArgs: null,
      position: instanced(MAX_PARTICLES), axis: instanced(MAX_PARTICLES), velocity: instanced(MAX_PARTICLES),
    };
    this.strings = {
      maxCount: MAX_PARTICLES, count: 0, drawArgs: null, a: instanced(MAX_PARTICLES), b: instanced(MAX_PARTICLES),
    };
  }

  clear(): void {
    this.list = [];
    this.pendingLayers = 0;
  }

  removeNear(centre: Vector3, radius: number): void {
    this.list = this.list.filter((p) => p.position.distanceTo(centre) > radius);
  }

  emit(nozzle: Nozzle, settings: Readonly<Settings>, down: Vector3, dt: number): void {
    const stream = nozzle.aim ?? down;
    const rope = settings['pour.radius'];
    const speed = settings['pour.speed'];
    const step = TIER_SPECS.lite.particleSpacing / 2;
    const layer = Math.min(8, Math.max(1, Math.round((rope / 0.0115) ** 2)));
    this.pendingLayers += (speed * dt) / step;
    for (; this.pendingLayers >= 1; this.pendingLayers--) {
      const along = (this.pendingLayers - 1) * step;
      for (let k = 0; k < layer; k++) {
        const angle = (this.emitted + k) * 2.39996;
        const out = rope * 0.7 * Math.sqrt((k + 0.5) / layer);
        const side = new Vector3(Math.cos(angle), 0, Math.sin(angle));
        this.list.push({
          fluid: FLUID_IDS.indexOf(nozzle.fluid), order: this.emitted, layer, fullRadius: 0.011 + 0.3 * rope,
          position: new Vector3(...nozzle.position).addScaledVector(side, out).addScaledVector(stream, along),
          velocity: stream.clone().multiplyScalar(speed).addScaledVector(side, 0.04 * this.random()),
          mass: 1, place: 'falling', inside: false, hanging: 0, u: 0, v: 0,
        });
        this.emitted++;
      }
    }
    // The oldest particles make room for the new ones.
    if (this.list.length > this.maxLive) this.list.splice(0, this.list.length - this.maxLive);
  }

  /** `acceleration` gives gravity plus the tools at a position. */
  tick(dt: number, tickIndex: number, settings: Readonly<Settings>, acceleration: (position: Vector3) => Vector3): void {
    this.rebuildBuckets();
    this.list = this.list.filter((p) => {
      const pull = acceleration(p.position);
      if (p.place === 'falling') this.fall(p, dt, settings, pull);
      else this.slide(p, dt, tickIndex, settings, pull);
      const { x, y, z } = p.position;
      return p.mass > LAST_MASS && y > SCENE.bottom && y < SCENE.top && Math.abs(x) < SCENE.side && Math.abs(z) < SCENE.side;
    });
  }

  /** Copies the particles into the attributes. */
  write(stringiness: (fluid: number) => number): void {
    const { position, axis, velocity } = this.fluid;
    this.list.forEach((p, i) => {
      const speed = p.velocity.length();
      const radius = p.fullRadius * Math.cbrt(p.mass);
      position.setXYZW(i, p.position.x, p.position.y, p.position.z, radius);
      if (speed > 1e-6) {
        axis.setXYZW(i, p.velocity.x / speed, p.velocity.y / speed, p.velocity.z / speed, 1 + 2 * Math.min(1, speed / 3));
      } else axis.setXYZW(i, 0, 1, 0, 1);
      velocity.setXYZW(i, p.velocity.x, p.velocity.y, p.velocity.z, p.fluid);
    });
    this.fluid.count = this.list.length;

    // Emission order is kept, so the partner in the layer before is at most one layer back in the list.
    const { a, b } = this.strings;
    let count = 0;
    this.list.forEach((p, i) => {
      if (p.place !== 'falling' || stringiness(p.fluid) <= 0.5) return;
      for (let k = i - 1; k >= 0 && k >= i - p.layer; k--) {
        const other = this.list[k]!;
        if (other.order !== p.order - p.layer) continue;
        if (other.place === 'falling' && other.fluid === p.fluid && other.position.distanceTo(p.position) < 0.15) {
          a.setXYZW(count, p.position.x, p.position.y, p.position.z, p.fullRadius * 0.5);
          b.setXYZW(count, other.position.x, other.position.y, other.position.z, p.fluid);
          count++;
        }
        break;
      }
    });
    this.strings.count = count;
    for (const attribute of [position, axis, velocity, a, b]) attribute.needsUpdate = true;
  }

  /** vec4 per live particle, as 'fluid.contact' in the contract. */
  contacts(): Float32Array {
    return new Float32Array(this.list.flatMap((p) => [
      p.place === 'fabric' ? 1 : p.inside ? -1 : 0, p.place === 'fabric' ? 1 : 0, p.place === 'object' ? 1 : 0, p.mass,
    ]));
  }

  private fall(p: Particle, dt: number, settings: Readonly<Settings>, pull: Vector3): void {
    p.velocity.addScaledVector(pull, dt).clampLength(0, 4);
    p.position.addScaledVector(p.velocity, dt);
    const near = this.project(p.position);
    if (!near) {
      p.inside = false;
      return;
    }
    const { u, v, height, normal } = near;
    const radius = p.fullRadius * Math.cbrt(p.mass);
    if (height > radius * 0.6) p.inside = false;
    if (height > radius * 0.6 || height < -BUCKET || p.velocity.dot(normal) > 0) return;
    if (!p.inside && this.passes(u, v, radius, settings)) p.inside = true;
    if (p.inside && height > radius * 0.6 - FABRIC_OFFSET) return;
    p.place = p.inside ? 'object' : 'fabric';
    p.u = u;
    p.v = v;
    p.hanging = 0;
    p.velocity.set(0, 0, 0);
    this.stamp(p, settings, 1);
  }

  private slide(p: Particle, dt: number, tickIndex: number, settings: Readonly<Settings>, pull: Vector3): void {
    const { grid } = this.fabric;
    if (p.place === 'fabric' && this.fabric.cells[this.fabric.cellAt(p.u, p.v)] === 0) {
      p.place = 'falling';
      p.inside = true;
      return;
    }
    const id = FLUID_IDS[p.fluid]!;
    const slip = 0.03 * (1 - 0.9 * settings[`fluid.${id}.stickiness`]) * (1 - 0.8 * settings[`fluid.${id}.viscosity`]);
    const from = this.fabric.surfaceAt(p.u, p.v, p.place === 'object');
    p.velocity.copy(pull).addScaledVector(from.normal, -pull.dot(from.normal)).multiplyScalar(slip);
    p.u += (p.velocity.dot(from.tangentU) * dt) / grid.uvWorldSize[0];
    p.v += (p.velocity.dot(from.tangentV) * dt) / grid.uvWorldSize[1];
    p.u -= Math.floor(p.u);
    const leaves = !grid.closedV && (p.v < 0 || p.v >= 1);
    p.v = grid.closedV ? p.v - Math.floor(p.v) : Math.min(0.9999, Math.max(0, p.v));

    const to = this.fabric.surfaceAt(p.u, p.v, p.place === 'object');
    const radius = p.fullRadius * Math.cbrt(p.mass);
    const lift = p.place === 'object' ? radius * 0.6 - FABRIC_OFFSET : radius * 0.6;
    p.position.copy(to.position).addScaledVector(to.normal, lift);
    p.mass -= LOSS_PER_SECOND * dt;
    if ((tickIndex + p.order) % 10 === 0) this.stamp(p, settings, 0.12);

    // On an underside the drop hangs for a moment, longer when it is sticky, and then lets go.
    const strength = pull.length();
    if (strength > 0 && to.normal.dot(pull) > 0.75 * strength) p.hanging += dt;
    if (leaves || p.hanging > 0.3 + 1.2 * settings[`fluid.${id}.stickiness`] + 0.4 * ((p.order * 0.618) % 1)) {
      p.place = 'falling';
      p.velocity.copy(to.normal).multiplyScalar(0.05);
      p.position.addScaledVector(to.normal, radius);
    }
  }

  private stamp(p: Particle, settings: Readonly<Settings>, amount: number): void {
    const id = FLUID_IDS[p.fluid]!;
    const color = linearColor(settings[`fluid.${id}.color`]);
    if (p.place === 'object') {
      this.maps.stampVolume(p.position, 0.09, color, 0.35 * amount);
      return;
    }
    this.maps.stamp({
      u: p.u, v: p.v, radius: p.fullRadius * 2.6, color, film: 0.003 * amount,
      stain: 0.5 * settings[`fluid.${id}.stainStrength`] * amount, gloss: settings[`fluid.${id}.gloss`],
    });
  }

  /** A torn cell always lets the particle through; the openings of a weave let through a random share. */
  private passes(u: number, v: number, radius: number, settings: Readonly<Settings>): boolean {
    if (this.fabric.cells[this.fabric.cellAt(u, v)] === 0) return true;
    if (settings['fabric.type'] === 'latex') return false;
    const opening = (1 - settings['fabric.threadThickness']) * settings['fabric.netSize'];
    const share = Math.min(1, Math.max(0, (opening - radius) / (8 * radius)));
    return this.random() < share;
  }

  private rebuildBuckets(): void {
    if (this.bucketVersion === this.fabric.shapeVersion) return;
    this.bucketVersion = this.fabric.shapeVersion;
    this.buckets.clear();
    const { position } = this.fabric;
    for (let i = 0; i < position.count; i++) {
      const key = bucketKey(bucket(position.getX(i)), bucket(position.getY(i)), bucket(position.getZ(i)));
      const list = this.buckets.get(key);
      if (list) list.push(i);
      else this.buckets.set(key, [i]);
    }
  }

  /** Nearest place on the fabric, and the height above it. Null when the fabric is farther away than a bucket. */
  private project(point: Vector3): { u: number; v: number; height: number; normal: Vector3 } | null {
    const { position, gridUv, grid } = this.fabric;
    const [x, y, z] = [bucket(point.x), bucket(point.y), bucket(point.z)];
    let vertex = -1;
    let nearest = BUCKET * BUCKET;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const i of this.buckets.get(bucketKey(x + dx, y + dy, z + dz)) ?? []) {
            const d = (position.getX(i) - point.x) ** 2 + (position.getY(i) - point.y) ** 2 + (position.getZ(i) - point.z) ** 2;
            if (d < nearest) [nearest, vertex] = [d, i];
          }
        }
      }
    }
    if (vertex < 0) return null;
    // One step along the tangents of the nearest vertex finds the foot point.
    let u = gridUv.getX(vertex) % 1;
    let v = grid.closedV ? gridUv.getY(vertex) % 1 : Math.min(0.9999, gridUv.getY(vertex));
    const start = this.fabric.surfaceAt(u, v);
    const away = point.clone().sub(start.position);
    u = wrap(u + away.dot(start.tangentU) / grid.uvWorldSize[0]);
    v += away.dot(start.tangentV) / grid.uvWorldSize[1];
    v = grid.closedV ? wrap(v) : Math.min(0.9999, Math.max(0, v));
    const foot = this.fabric.surfaceAt(u, v);
    return { u, v, height: point.clone().sub(foot.position).dot(foot.normal), normal: foot.normal };
  }
}

const wrap = (x: number) => x - Math.floor(x);
const bucket = (x: number) => Math.floor(x / BUCKET);
const bucketKey = (x: number, y: number, z: number) => (x + 512) + 1024 * ((y + 512) + 1024 * (z + 512));

export function instanced(count: number): InstancedBufferAttribute {
  return new InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
}

export function linearColor(hex: string): LinearColor {
  return new Color(hex).toArray() as [number, number, number];
}

/** Highest fabric point below `from` within a small column, or null. */
export function surfaceBelow(fabric: StubFabric, from: Vector3): number | null {
  const { position } = fabric;
  let top: number | null = null;
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    if (y > from.y || (top !== null && y <= top)) continue;
    if ((position.getX(i) - from.x) ** 2 + (position.getZ(i) - from.z) ** 2 < 0.04 ** 2) top = y;
  }
  return top;
}
