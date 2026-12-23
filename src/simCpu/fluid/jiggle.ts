// The quiver of a firm fluid (jelly), as src/sim/fluid/shaders/jiggle.wgsl has it. A follower of each particle goes after
// it on a lightly damped spring, so it lags when the lump is moved and swings past when it stops. Only what is drawn
// takes the lag: the solver never sees it. A held poke moves what the follower goes after, which dents the lump.

import type { DistanceField } from '../../geometry/distanceField';
import type { Poke } from '../../sim/fluid/params';
import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import { readField } from '../coupling/object';
import { smoothstep } from '../fabric/solver';
import { FLUID_MASK, GENERATION_MASK, type Particles } from './particles';

/** How far the follower may get from its particle beyond the dent, in particle spacings. */
const FARTHEST = 3;
/** A lump wobbles on its base: what lies on the object takes this share of the lag, and all of it this far above. */
const BASE_SHARE = 0.25;
const FREE_HEIGHT = 0.045;

export class Jiggle {
  // By slot.
  private readonly follower: Float64Array;
  private readonly speed: Float64Array;
  /** The generation of the particle that the follower goes after, and 1; 0 when it does not run. */
  private readonly running: Int32Array;
  private readonly push = new Float64Array(3);
  private readonly sample = new Float64Array(4);

  constructor(
    capacity: number, private readonly field: DistanceField, private readonly spacing: number,
    private readonly radius: number,
  ) {
    this.follower = new Float64Array(capacity * 3);
    this.speed = new Float64Array(capacity * 3);
    this.running = new Int32Array(capacity);
  }

  clear(): void {
    this.running.fill(0);
  }

  /** Once per substep, after the corrections. `joined` marks the slots that a spring holds, at either end. */
  step(
    particles: Particles, joined: Uint8Array, fluids: readonly FluidNumbers[], dt: number, poke: Poke | null,
  ): void {
    const { follower, speed, running, push, spacing } = this;
    const { x, bits, slot, live } = particles;
    for (let i = 0; i < live; i++) {
      const flags = bits[i]!;
      const fluid = fluids[flags & FLUID_MASK]!;
      if (!(fluid.firm > 0)) continue;
      const s = slot[i]!;
      // What is joined to nothing does not wobble: the falling stream, and a slot that was just taken again.
      if (!joined[s]) {
        running[s] = 0;
        continue;
      }
      const px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
      if (poke) this.dent(poke, px, py, pz);
      else push.fill(0);
      const tx = px + push[0]!, ty = py + push[1]!, tz = pz + push[2]!;
      const at = s * 3;
      const stamp = (flags & GENERATION_MASK) | 1;
      if (running[s] !== stamp) {
        running[s] = stamp;
        follower[at] = tx;
        follower[at + 1] = ty;
        follower[at + 2] = tz;
        speed[at] = speed[at + 1] = speed[at + 2] = 0;
      }
      const pull = fluid.wobbleStiffness * dt;
      const damped = 1 / (1 + fluid.wobbleDamping * dt);
      const vx = (speed[at]! + (tx - follower[at]!) * pull) * damped;
      const vy = (speed[at + 1]! + (ty - follower[at + 1]!) * pull) * damped;
      const vz = (speed[at + 2]! + (tz - follower[at + 2]!) * pull) * damped;
      speed[at] = vx;
      speed[at + 1] = vy;
      speed[at + 2] = vz;
      let ox = follower[at]! + vx * dt - px, oy = follower[at + 1]! + vy * dt - py, oz = follower[at + 2]! + vz * dt - pz;
      const long = Math.sqrt(ox * ox + oy * oy + oz * oz);
      const most = FARTHEST * spacing + Math.sqrt(push[0]! ** 2 + push[1]! ** 2 + push[2]! ** 2);
      if (long > most) {
        ox *= most / long;
        oy *= most / long;
        oz *= most / long;
      }
      follower[at] = px + ox;
      follower[at + 1] = py + oy;
      follower[at + 2] = pz + oz;
    }
  }

  /**
   * Writes where the particle of `slot`, at (x, y, z), is drawn into `out`: off its place by the lag of its follower,
   * and never in the object. Returns false, and writes nothing, for one that does not wobble. For firm fluids only.
   */
  draw(slot: number, fluid: FluidNumbers, x: number, y: number, z: number, out: Float32Array, at: number): boolean {
    if (this.running[slot] === 0) return false;
    const { follower, field, radius, sample } = this;
    readField(field, x, y, z, sample);
    const share = fluid.wobbleGain * (BASE_SHARE + (1 - BASE_SHARE) * smoothstep(0, FREE_HEIGHT, sample[3]! - radius));
    let dx = x + (follower[slot * 3]! - x) * share;
    let dy = y + (follower[slot * 3 + 1]! - y) * share;
    let dz = z + (follower[slot * 3 + 2]! - z) * share;
    readField(field, dx, dy, dz, sample);
    if (sample[3]! < radius) {
      const back = (radius - sample[3]!) / Math.max(Math.sqrt(sample[0]! ** 2 + sample[1]! ** 2 + sample[2]! ** 2), 1e-6);
      dx += sample[0]! * back;
      dy += sample[1]! * back;
      dz += sample[2]! * back;
    }
    out[at] = dx;
    out[at + 1] = dy;
    out[at + 2] = dz;
    return true;
  }

  /**
   * Where the poke pushes what is at a place, into `push`: along the ray under the finger, and outwards around it, as a
   * soft body that is pressed gives way to the sides.
   */
  private dent({ origin, direction, radius, reach, depth }: Poke, x: number, y: number, z: number): void {
    const { push } = this;
    push.fill(0);
    const ax = x - origin[0], ay = y - origin[1], az = z - origin[2];
    const along = ax * direction[0] + ay * direction[1] + az * direction[2];
    if (!(radius > 0) || along > reach || along < reach - 0.3) return;
    const sx = ax - direction[0] * along, sy = ay - direction[1] * along, sz = az - direction[2] * along;
    const far = Math.sqrt(sx * sx + sy * sy + sz * sz) / radius;
    if (far >= 1.5) return;
    const down = depth * Math.exp(-2 * far * far);
    const out = (depth * 2.2 * Math.exp(-1.5 * far * far)) / radius;
    push[0] = direction[0] * down + sx * out;
    push[1] = direction[1] * down + sy * out;
    push[2] = direction[2] * down + sz * out;
  }
}
