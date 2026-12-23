// Drives the real simulation and draws it with the real stage, with exact world rays, and measures fluid against fabric
// in the page.

import { gravityOf } from '../../../src/app/frameInput';
import { createGpuContext } from '../../../src/app/gpuContext';
import { SettingsStore } from '../../../src/app/settingsStore';
import { collectErrors } from '../../../src/app/testHook';
import type { ObjectSource } from '../../../src/contracts/geometry';
import { TIER_SPECS } from '../../../src/contracts/quality';
import { FABRIC_TYPE_PATCH, type FabricType, type SettingKey, type Settings, type TierId } from '../../../src/contracts/settings';
import type { PointerPhase, SimTool, Simulation, Vec3 } from '../../../src/contracts/simulation';
import { buildObject } from '../../../src/geometry';
import { buildWeaveTile } from '../../../src/geometry/weaveTile';
import { readBuffer } from '../../../src/gpu/readback';
import { createStage } from '../../../src/render';
import { createSimulation } from '../../../src/sim';
import { FLUID_IDS } from '../../../src/contracts/settings';
import openingCode from '../../../src/sim/coupling/openings.wgsl?raw';
import type { Fabric } from '../../../src/sim/fabric/fabric';
import type { Fluid } from '../../../src/sim/fluid/fluid';
import { countInside } from '../../helpers/meshMeasures';

const errors = collectErrors() as string[];
const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, false);
const device = context.device!;
const initial: Readonly<Settings> = { ...new SettingsStore().values };
const settings: Settings = { ...initial };

let simulation: Simulation | undefined;
let loaded: TierId = 'high';
const sim = () => simulation!;
const stage = createStage(context);
let woven = '';
const camera = stage.camera;

type ObjectName = Exclude<ObjectSource['kind'], 'upload'>;

async function load(object: ObjectName | { name: string; bytes: number[] } = 'knot', tier: TierId = 'high'): Promise<void> {
  const mesh = await buildObject(typeof object === 'string'
    ? { kind: object }
    : { kind: 'upload', file: new File([new Uint8Array(object.bytes)], object.name) });
  if (!simulation) {
    loaded = tier;
    simulation = await createSimulation({ context, object: mesh, settings, tier, seed: 1 });
    simulation.on('error', (error) => errors.push(`${error.code}: ${error.message}`));
  } else {
    if (tier !== loaded) throw new Error('one tier for each page');
    await simulation.loadObject(mesh);
  }
  // The renderer takes `count` as the instance count when it binds, also with `drawArgs`, and three.js skips a draw of
  // no instances. With `drawArgs` the number only has to be above zero.
  const real = sim().outputs;
  const outputs = {
    ...real,
    fluid: { ...real.fluid, count: real.fluid.maxCount },
    strings: { ...real.strings, count: real.strings.maxCount },
  };
  stage.bind({ outputs, get stats() { return sim().stats; } } as unknown as Simulation, mesh);
}

function set(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  simulation?.applySettings(settings, new Set(Object.keys(patch) as SettingKey[]));
}

/** A fabric type with its preset values, then `patch`. */
function fabric(type: FabricType, patch: Partial<Settings> = {}): void {
  set({ 'fabric.type': type, ...FABRIC_TYPE_PATCH[type], ...patch });
}

interface Pointer {
  readonly id: number;
  readonly tool: SimTool;
  readonly phase: PointerPhase;
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/** One frame of 1/60 s. */
function step(pointers: readonly Pointer[] = []): void {
  sim().step({
    deltaSeconds: 1 / 60, timeScale: settings['world.timeScale'], gravity: gravityOf(settings), cameraForward: [0, 0, -1],
    pointers: pointers.map(({ id, ...pointer }) => ({ pointerId: id, pressure: 1, ...pointer })),
  });
}

const settle = () => device.queue.onSubmittedWorkDone().then(() => new Promise<void>((resolve) => setTimeout(resolve)));

async function frames(count: number): Promise<void> {
  for (let i = 1; i <= count; i++) {
    step();
    if (i % 4 === 0 || i === count) await settle();
  }
}

/** A pointer that is held: the origin of its ray for each frame. All rays run along `direction`. */
interface Stroke {
  readonly tool: SimTool;
  readonly direction: Vec3;
  readonly from: number;
  readonly to: number;
  origin(seconds: number): Vec3;
}

/** Plays strokes together for a number of frames, each held from its frame `from` to its frame `to`. */
async function play(strokes: readonly Stroke[], count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const pointers: Pointer[] = [];
    strokes.forEach((stroke, id) => {
      if (i < stroke.from || i > stroke.to) return;
      const phase = i === stroke.from ? 'down' : i === stroke.to ? 'up' : 'move';
      const origin = stroke.origin((i - stroke.from) / 60);
      pointers.push({ id: id + 1, tool: stroke.tool, phase, origin, direction: stroke.direction });
    });
    step(pointers);
    // The answer to the pick of a grab arrives after a frame: wait for it, so that runs repeat.
    if (i % 4 === 3 || strokes.some((stroke) => stroke.from === i)) await settle();
  }
  await settle();
}

/** A pour along -z through (x, y): the stream falls from about the pour height above what is under it. */
const pourStroke = (x: number, y: number, from: number, to: number): Stroke => ({
  tool: 'pour', direction: [0, 0, -1], from, to, origin: () => [x, y, 4],
});

async function pour(x: number, y: number, count: number): Promise<void> {
  await play([pourStroke(x, y, 0, count)], count + 1);
}

/** Pours until the stream has given out `total` particles, and returns how many frames that took. */
async function pourTotal(x: number, y: number, total: number): Promise<number> {
  setBudget(total);
  const stroke = pourStroke(x, y, 0, 1);
  let i = 0;
  for (; sim().outputs.fluid.count < total && i < 3600; i++) {
    step([{ id: 1, tool: 'pour', phase: i === 0 ? 'down' : 'move', origin: stroke.origin(0), direction: stroke.direction }]);
    if (i % 4 === 3) await settle();
  }
  step([{ id: 1, tool: 'pour', phase: 'up', origin: stroke.origin(0), direction: stroke.direction }]);
  await settle();
  return i;
}

function setBudget(maxLiveParticles: number): void {
  sim().setBudget({ maxLiveParticles, fabricIterations: TIER_SPECS[loaded].fabricIterations });
}

/** The inside of the simulation, which keeps it private: the checks look into its buffers. */
const inner = () => sim() as unknown as { fabric: Fabric; fluid: Fluid };
const floats = async (buffer: GPUBuffer) => new Float32Array(await readBuffer(device, buffer));
const words = async (buffer: GPUBuffer) => new Uint32Array(await readBuffer(device, buffer));

interface Living {
  readonly count: number;
  /** vec4: position and mass share. */
  readonly position: Float32Array;
  readonly velocity: Float32Array;
  readonly flags: Uint32Array;
  /** The slot of each. */
  readonly slot: Uint32Array;
}

async function living(): Promise<Living> {
  const { buffers, outputs } = inner().fluid;
  const [position, velocity, flags] = await Promise.all(
    [floats(buffers.position), floats(buffers.velocity), words(buffers.flags)],
  );
  const slot: number[] = [];
  for (let i = 0; i < outputs.fluid.count; i++) if (position[i * 4 + 3]! > 0) slot.push(i);
  const pick = <T extends Float32Array | Uint32Array>(from: T, width: number, into: T) => {
    slot.forEach((s, i) => into.set(from.subarray(s * width, (s + 1) * width), i * width));
    return into;
  };
  return {
    count: slot.length,
    position: pick(position, 4, new Float32Array(slot.length * 4)),
    velocity: pick(velocity, 4, new Float32Array(slot.length * 4)),
    flags: pick(flags, 1, new Uint32Array(slot.length)),
    slot: Uint32Array.from(slot),
  };
}

const fabricPositions = () => sim().readback('fabric.position');

/** Three indices to a triangle of the simulation grid. */
function triangles(): Uint32Array {
  const { cells, closedV } = sim().outputs.fabric;
  const [around, along] = cells;
  const rows = closedV ? along : along + 1;
  const index = new Uint32Array(around * along * 6);
  for (let j = 0; j < along; j++) {
    for (let i = 0; i < around; i++) {
      const a = j * around + i;
      const b = j * around + ((i + 1) % around);
      const c = ((j + 1) % rows) * around + ((i + 1) % around);
      const d = ((j + 1) % rows) * around + i;
      index.set([a, b, c, a, c, d], a * 6);
    }
  }
  return index;
}

// The flags of the contacts of one substep are not kept here: the readback `fluid.contact` has them.
const FLAG = { crossed: 256, reachedObject: 128, touched: 1024 } as const;

/**
 * How many particles are alive and inside a closed fabric tube, and how many carry each flag. The flags are counted over
 * every particle of the run: a particle that has left the scene keeps them.
 */
/** `slots` counts the flags of more than the slots in use: a fluid of which nothing is left uses none. */
async function shares(slots = inner().fluid.outputs.fluid.count) {
  const now = await living();
  const all = (await words(inner().fluid.buffers.flags)).subarray(0, slots);
  const count = (bit: number) => all.reduce((sum, flags) => sum + (flags & bit ? 1 : 0), 0);
  const tube = sim().outputs.fabric.closedV;
  return {
    live: now.count,
    crossed: count(FLAG.crossed),
    reachedObject: count(FLAG.reachedObject),
    touched: count(FLAG.touched),
    inside: tube ? countInside(await fabricPositions(), triangles(), now.position) : NaN,
  };
}

/** Draws one picture from a camera and returns it. */
function view(position: Vec3, at: Vec3, fov = 40): string {
  stage.setResolution(canvas.width, canvas.height, 1, 1);
  const type = settings['fabric.type'];
  if (type !== woven) {
    woven = type;
    stage.setWeaveTile(buildWeaveTile(type));
  }
  stage.applySettings(settings, new Set(Object.keys(settings) as SettingKey[]));
  camera.fov = fov;
  camera.updateProjectionMatrix();
  camera.position.set(...position);
  camera.lookAt(...at);
  camera.updateMatrixWorld();
  stage.render();
  return canvas.toDataURL('image/png');
}

/** Runs the WGSL of openings.wgsl on rows of eight numbers, and returns thread half width and clearance for each. */
async function openings(rows: Float32Array<ArrayBuffer> | number[]): Promise<number[]> {
  const input = new Float32Array(rows);
  const count = input.length / 8;
  const module = device.createShaderModule({
    code: `${openingCode}
struct Row { thickness: f32, strainU: f32, strainV: f32, tileR: f32, tileA: f32, latex: f32, fineness: f32, netSize: f32 }
@group(0) @binding(0) var<storage, read> rows: array<Row>;
@group(0) @binding(1) var<storage, read_write> results: array<vec2f>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&rows)) { return; }
  let row = rows[id.x];
  let half = threadHalfWidth(row.thickness, row.strainU, row.strainV);
  results[id.x] = vec2f(half, openingClearance(
    row.tileR, row.tileA, row.latex > 0.5, row.fineness, row.netSize, half, row.strainU, row.strainV,
  ));
}`,
  });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const buffer = (size: number) => device.createBuffer({
    size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const [from, to] = [buffer(input.byteLength), buffer(count * 8)];
  device.queue.writeBuffer(from, 0, input);
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: from } }, { binding: 1, resource: { buffer: to } }],
  }));
  pass.dispatchWorkgroups(Math.ceil(count / 64));
  pass.end();
  device.queue.submit([encoder.finish()]);
  const result = Array.from(await floats(to));
  from.destroy();
  to.destroy();
  return result;
}

/**
 * Puts a ball of `count` particles of the pour fluid at `centre`, at rest, in place of all the fluid: for timing with
 * every particle of the tier alive. They are poured first, so that their slots exist.
 */
async function drop(centre: Vec3, count: number): Promise<void> {
  const { particleSpacing: spacing } = TIER_SPECS[loaded];
  const radius = Math.cbrt((3 * count) / (4 * Math.PI)) * spacing * 1.1;
  const points: Vec3[] = [];
  const reach = Math.ceil(radius / spacing);
  for (let x = -reach; x <= reach; x++) {
    for (let y = -reach; y <= reach; y++) {
      for (let z = -reach; z <= reach; z++) {
        const p: Vec3 = [x * spacing, y * spacing, z * spacing];
        if (Math.hypot(...p) <= radius) points.push(p);
      }
    }
  }
  points.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  await pourTotal(0, centre[1] + radius, count);
  const { fluid } = inner();
  const slots = fluid.outputs.fluid.count;
  const position = new Float32Array(slots * 4);
  for (let i = 0; i < Math.min(slots, points.length); i++) {
    position.set([...points[i]!.map((v, k) => v + centre[k]!), 1], i * 4);
  }
  device.queue.writeBuffer(fluid.buffers.position, 0, position);
  device.queue.writeBuffer(fluid.buffers.velocity, 0, new Float32Array(slots * 4));
  device.queue.writeBuffer(fluid.buffers.flags, 0, new Uint32Array(slots).fill(64 | FLUID_IDS.indexOf(settings['pour.fluid'])));
  await settle();
}

const api = {
  drop,
  openings, errors, settings, load, set, fabric, step, frames, settle, play, pour, pourStroke, pourTotal, setBudget, living,
  shares, fabricPositions, triangles, view,
  /** Settings back to their first values, and no fluid. */
  async restart(patch: Partial<Settings> = {}) {
    set({ ...initial, ...patch });
    sim().dispatch({ type: 'reset', scope: 'all' });
    setBudget(TIER_SPECS[loaded].maxParticles);
    await frames(90);
  },
  reset: (scope: 'all' | 'fluid' = 'all') => sim().dispatch({ type: 'reset', scope }),
  stats: () => sim().stats,
  nozzle: () => sim().nozzle,
  count: () => sim().outputs.fluid.count,
  contact: () => sim().readback('fluid.contact'),
  /** The simulation itself, for checks that read its buffers. */
  simulation: sim,
  inner,
  device,
};
export type CouplingApi = typeof api;
declare global {
  interface Window {
    s4?: CouplingApi;
  }
}
window.s4 = api;
