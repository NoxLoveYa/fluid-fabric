// The S4 page with what the tearing checks add: pulls and cuts with rays made for them, and what was torn.

import '../s4/sim';
import { gravityOf } from '../../../src/app/frameInput';
import type { PointerPhase, SimTool, Vec3 } from '../../../src/contracts/simulation';
import { STATE_BITS } from '../../../src/sim/fabric/tearing/pieces';
import { readBuffer } from '../../../src/gpu/readback';

const base = window.s4!;
const sim = () => base.simulation();
const events = { tears: [] as { cells: number; position: Vec3 }[], depth: 0 };
let watched = false;

async function load(...args: Parameters<typeof base.load>): Promise<void> {
  await base.load(...args);
  if (watched) return;
  watched = true;
  sim().on('tear', (event) => events.tears.push(event));
  sim().on('undoDepth', (depth) => (events.depth = depth));
}

const add = (a: Vec3, b: Vec3, s = 1) => a.map((v, k) => v + b[k]! * s) as unknown as Vec3;
const unit = (a: Vec3) => a.map((v) => v / Math.hypot(...a)) as unknown as Vec3;
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function step(tool: SimTool, phase: PointerPhase, origin: Vec3, direction: Vec3, facing: Vec3 = direction): void {
  sim().step({
    deltaSeconds: 1 / 60, timeScale: base.settings['world.timeScale'], gravity: gravityOf(base.settings),
    cameraForward: facing, pointers: [{ pointerId: 9, tool, phase, origin, direction, pressure: 1 }],
  });
}

/** The vertex of the fabric farthest out in a direction, where the outward normal is about that direction. */
async function outermost(direction: Vec3): Promise<Vec3> {
  const at = await base.fabricPositions();
  const d = unit(direction);
  let best = -Infinity;
  let point: Vec3 = [0, 0, 0];
  for (let v = 0; v < at.length; v += 4) {
    const along = at[v]! * d[0] + at[v + 1]! * d[1] + at[v + 2]! * d[2];
    // Not a piece that has fallen out of the scene.
    if (along > best && at[v + 1]! > -1.2) {
      best = along;
      point = [at[v]!, at[v + 1]!, at[v + 2]!];
    }
  }
  return point;
}

export interface Pull {
  /** From the middle of the scene to where the fabric is pinched; the pull goes out along it. */
  readonly direction: Vec3;
  readonly amount: number;
  /** Frames until the pull is at its full length, and frames that it is held there. */
  readonly ramp: number;
  readonly hold: number;
}

let held: { point: Vec3; out: Vec3; side: Vec3; frame: number; pull: Pull } | null = null;

/** Puts the grab on the fabric. `pullFrames` then drags it. */
async function grab(pull: Pull): Promise<void> {
  const out = unit(pull.direction);
  const point = await outermost(out);
  const side = unit(cross(out, Math.abs(out[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
  held = { point, out, side, frame: 0, pull };
  step('grab', 'down', add(point, out, 3), out.map((v) => -v) as unknown as Vec3, side);
  await base.settle();
}

/** Where the ray of the held grab comes from in frame `frame`: it looks along `side`, so that the drag goes outward. */
function pullRay(frame: number): [Vec3, Vec3] {
  const { point, out, side, pull } = held!;
  const length = pull.amount * Math.min(1, frame / pull.ramp);
  return [add(add(point, out, length), side, -3), side];
}

/** Plays frames of the held grab and returns the torn cells after each, as the statistics have them. */
async function pullFrames(count: number): Promise<number[]> {
  const torn: number[] = [];
  for (let i = 0; i < count; i++) {
    held!.frame++;
    step('grab', 'move', ...pullRay(held!.frame));
    // Every frame is waited for, so that the counts that are read back keep up and runs repeat.
    await base.settle();
    torn.push(sim().stats.tornCells);
  }
  return torn;
}

async function release(frames = 0): Promise<void> {
  step('grab', 'up', ...pullRay(held!.frame));
  held = null;
  await base.frames(Math.max(1, frames));
}

async function pull(options: Pull, releaseFrames = 60): Promise<number[]> {
  await grab(options);
  const torn = await pullFrames(options.ramp + options.hold);
  await release(releaseFrames);
  return torn;
}

/** Drags the cut tool along the points of a plane facing +z, from one (x, y) to another. */
async function cut(from: readonly [number, number], to: readonly [number, number], count = 30): Promise<void> {
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const origin: Vec3 = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, 4];
    step('cut', i === 0 ? 'down' : i === count ? 'up' : 'move', origin, [0, 0, -1]);
    await base.settle();
  }
  await base.frames(8);
}

const words = async () => new Uint32Array(await readBuffer(base.device, base.inner().fabric.state.torn));

/** What fabricState holds now: cells dead, edges of u and v broken, free vertices, and the cells that are dead. */
async function damage() {
  const state = await words();
  const [around, along] = sim().outputs.fabric.cells;
  const rows = sim().outputs.fabric.closedV ? along : along + 1;
  const dead: number[] = [];
  let edges = 0;
  let free = 0;
  for (let v = 0; v < around * rows; v++) {
    const word = state[v]!;
    if (word & STATE_BITS.dead && v < around * along) dead.push(v);
    edges += (word & 1) + ((word >> 1) & 1);
    if (word & STATE_BITS.free) free++;
  }
  return { dead, edges, free, around, along, pieces: components(dead, around, along) };
}

/** Sizes of the groups of dead cells that touch, largest first. */
function components(dead: readonly number[], around: number, along: number): number[] {
  const left = new Set(dead);
  const sizes: number[] = [];
  const closed = sim().outputs.fabric.closedV;
  for (const seed of dead) {
    if (!left.delete(seed)) continue;
    const queue = [seed];
    for (let k = 0; k < queue.length; k++) {
      const [i, j] = [queue[k]! % around, Math.floor(queue[k]! / around)];
      for (let y = -1; y <= 1; y++) {
        for (let x = -1; x <= 1; x++) {
          const row = closed ? (j + y + along) % along : j + y;
          const next = row * around + ((i + x + around) % around);
          if (left.delete(next)) queue.push(next);
        }
      }
    }
    sizes.push(queue.length);
  }
  return sizes.sort((a, b) => b - a);
}

/** The least share of the normal of a dead cell along a direction: above 0, all of them face that way. */
async function deadFacing(direction: Vec3): Promise<number> {
  const [normals, { dead, around }] = [await sim().readback('fabric.normal'), await damage()];
  const d = unit(direction);
  return Math.min(...dead.map((v) => {
    const r = 4 * (Math.floor(v / around) * (around + 1) + (v % around));
    return normals[r]! * d[0] + normals[r + 1]! * d[1] + normals[r + 2]! * d[2];
  }));
}

/** Pours from above onto (x, z) for a number of frames, and then lets what is in the air land. */
async function pourDown(x: number, z: number, count: number, after = 60): Promise<void> {
  for (let i = 0; i <= count; i++) {
    step('pour', i === 0 ? 'down' : i === count ? 'up' : 'move', [x, 4, z], [0, -1, 0], [0, 0, -1]);
    if (i % 4 === 0) await base.settle();
  }
  await base.frames(after);
}

/** Cuts along a line seen from above, from one (x, z) to another. */
async function cutDown(from: readonly [number, number], to: readonly [number, number], count = 30): Promise<void> {
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const origin: Vec3 = [from[0] + (to[0] - from[0]) * t, 4, from[1] + (to[1] - from[1]) * t];
    step('cut', i === 0 ? 'down' : i === count ? 'up' : 'move', origin, [0, -1, 0], [0, 0, -1]);
    await base.settle();
  }
  await base.frames(8);
}

/**
 * Pulls and cuts all over the fabric for a number of frames, with some undos and resets between them. Waits less often
 * than the other helpers, so that reads come back late as they can in the app.
 */
async function rampage(frames: number): Promise<{ frames: number; pulls: number; cuts: number; most: number }> {
  let seed = 11;
  const random = (from: number, to: number) => {
    seed = (seed * 48271) % 2147483647;
    return from + ((to - from) * seed) / 2147483647;
  };
  const tally = { frames: 0, pulls: 0, cuts: 0, most: 0 };
  const types = ['fishnet', 'latex', 'nylon', 'knit', 'lace'] as const;
  while (tally.frames < frames) {
    if (random(0, 1) < 0.7) {
      const direction: Vec3 = [random(-1, 1), random(-1, 1), random(-0.3, 1)];
      const [ramp, hold, after] = [Math.round(random(5, 50)), Math.round(random(0, 30)), Math.round(random(5, 60))];
      await grab({ direction, amount: random(0.3, 2), ramp, hold });
      for (let i = 0; i < ramp + hold; i++) {
        held!.frame++;
        step('grab', 'move', ...pullRay(held!.frame));
        if (i % 4 === 3) await base.settle();
      }
      await release(after);
      tally.pulls++;
      tally.frames += ramp + hold + after + 1;
    } else {
      await cut([random(-0.9, 0.9), random(-0.9, 0.9)], [random(-0.9, 0.9), random(-0.9, 0.9)], 16);
      tally.cuts++;
      tally.frames += 25;
    }
    tally.most = Math.max(tally.most, sim().stats.tornCells);
    const what = random(0, 1);
    if (what < 0.15) sim().dispatch({ type: 'undoTear' });
    else if (what < 0.19) sim().dispatch({ type: 'reset', scope: 'all' });
    else if (what < 0.26) base.fabric(types[Math.floor(random(0, 4.999))]!);
    else if (what < 0.32) {
      await pourDown(random(-0.5, 0.8), random(-0.3, 0.3), 40, 20);
      tally.frames += 61;
    }
  }
  return tally;
}

/** Whether every number of the fabric and of the fluid is finite. */
async function finite(): Promise<boolean> {
  const sources = ['fabric.position', 'fabric.normal', 'fabric.strain', 'fluid.position', 'fluid.velocity'] as const;
  for (const source of sources) if (!(await sim().readback(source)).every(Number.isFinite)) return false;
  return true;
}

/** A camera position `distance` out from the middle of the holes, and that middle. */
async function aim(distance: number, turn = 0): Promise<[Vec3, Vec3]> {
  const [at, normals, { dead, around }] = [await base.fabricPositions(), await sim().readback('fabric.normal'), await damage()];
  const middle = [0, 0, 0];
  const out = [0, 0, 0];
  for (const v of dead) {
    const r = 4 * (Math.floor(v / around) * (around + 1) + (v % around));
    if (at[r + 1]! < -1.2) continue;
    for (let k = 0; k < 3; k++) {
      middle[k]! += at[r + k]! / dead.length;
      out[k]! += normals[r + k]!;
    }
  }
  const n = unit(out as unknown as Vec3);
  const side = unit(cross(n, [0, 1, 0]));
  return [add(add(middle as unknown as Vec3, n, distance), side, distance * turn), middle as unknown as Vec3];
}

const api = {
  ...base,
  aim, deadFacing, pourDown, cutDown, rampage, finite,
  load, grab, pullFrames, release, pull, cut, damage, words, outermost, events,
  cellMap: async () => Array.from(await sim().readback('fabric.cellMap')),
  undo: async () => {
    sim().dispatch({ type: 'undoTear' });
    await base.settle();
    await base.frames(2);
  },
};
export type TearingApi = typeof api;
declare global {
  interface Window {
    s6?: TearingApi;
  }
}
window.s6 = api;
