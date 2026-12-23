// Drives the real simulation with exact world rays, and draws the object and the fluid without the fabric, which the
// fluid does not touch before part S4.

import {
  BufferAttribute, BufferGeometry, Color, DirectionalLight, HemisphereLight, Mesh, MeshStandardNodeMaterial,
  PerspectiveCamera, Raycaster, Scene, Vector3, type Data3DTexture,
} from 'three/webgpu';
import { gravityOf } from '../../../src/app/frameInput';
import { createGpuContext } from '../../../src/app/gpuContext';
import { SettingsStore } from '../../../src/app/settingsStore';
import { collectErrors } from '../../../src/app/testHook';
import type { ObjectMeshData, ObjectSource } from '../../../src/contracts/geometry';
import { FLUID_IDS, type SettingKey, type Settings, type TierId } from '../../../src/contracts/settings';
import type { PointerPhase, SimTool, Simulation, Vec3 } from '../../../src/contracts/simulation';
import { buildObject } from '../../../src/geometry';
import { createLook, particleMesh, stringMesh, type InstancedMesh } from '../../../src/render/placeholder';
import { createSimulation } from '../../../src/sim';
import type { Fluid } from '../../../src/sim/fluid/fluid';
import { readBuffer } from '../../../src/gpu/readback';

const WIDTH = 960;
const HEIGHT = 720;

const errors = collectErrors() as string[];
const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, false);
const device = context.device!;
const settings: Settings = { ...new SettingsStore().values };

let simulation: Simulation | undefined;
let mesh: ObjectMeshData;
const sim = () => simulation!;

const scene = new Scene();
scene.background = new Color('#22262c');
const sky = new HemisphereLight(0xffffff, 0x404048, 1.4);
const sun = new DirectionalLight(0xffffff, 2.2);
sun.position.set(2, 3, 2.5);
scene.add(sky, sun);
const camera = new PerspectiveCamera(35, WIDTH / HEIGHT, 0.05, 20);
const look = createLook();
let drawn: { object: Mesh; particles: InstancedMesh; strings: InstancedMesh } | null = null;

function bind(): void {
  if (drawn) for (const part of Object.values(drawn)) scene.remove(part);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions.slice(), 3));
  geometry.setAttribute('normal', new BufferAttribute(mesh.normals.slice(), 3));
  geometry.setIndex(new BufferAttribute(mesh.indices.slice(), 1));
  const { fluid, strings } = sim().outputs;
  drawn = {
    object: new Mesh(geometry, new MeshStandardNodeMaterial({ color: '#8d9096', roughness: 0.6 })),
    particles: particleMesh(fluid, look),
    strings: stringMesh(strings, look),
  };
  drawn.particles.frustumCulled = drawn.strings.frustumCulled = false;
  scene.add(...Object.values(drawn));
}

async function load(object: Exclude<ObjectSource['kind'], 'upload'> | { name: string; bytes: number[] }, tier: TierId = 'high'): Promise<void> {
  mesh = await buildObject(typeof object === 'string'
    ? { kind: object }
    : { kind: 'upload', file: new File([new Uint8Array(object.bytes)], object.name) });
  if (!simulation) {
    simulation = await createSimulation({ context, object: mesh, settings, tier, seed: 1 });
    simulation.on('error', (error) => errors.push(`${error.code}: ${error.message}`));
  } else {
    await simulation.loadObject(mesh);
  }
}

function set(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  simulation?.applySettings(settings, new Set(Object.keys(patch) as SettingKey[]));
}

interface Pointer {
  readonly tool: SimTool;
  readonly phase: PointerPhase;
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/** One frame of 1/60 s with at most one pointer sample. */
function step(pointer?: Pointer): void {
  sim().step({
    deltaSeconds: 1 / 60, timeScale: settings['world.timeScale'], gravity: gravityOf(settings), cameraForward: [0, 0, -1],
    pointers: pointer ? [{ pointerId: 1, pressure: 1, ...pointer }] : [],
  });
}

const settle = () => device.queue.onSubmittedWorkDone().then(() => new Promise<void>((resolve) => setTimeout(resolve)));

async function frames(count: number): Promise<void> {
  for (let i = 1; i <= count; i++) {
    step();
    if (i % 4 === 0 || i === count) await settle();
  }
}

/** Holds a tool on a ray for a number of frames. `origins` moves the pointer from the first to the second. */
async function hold(tool: SimTool, origins: readonly [Vec3, Vec3], direction: Vec3, count: number): Promise<void> {
  const [a, b] = origins;
  for (let i = 0; i < count; i++) {
    const origin = a.map((v, k) => v + ((b[k]! - v) * i) / Math.max(1, count - 1)) as unknown as Vec3;
    step({ tool, phase: i === 0 ? 'down' : 'move', origin, direction });
    if (i % 4 === 3) await settle();
  }
  step({ tool, phase: 'up', origin: b, direction });
  await settle();
}

/** Pours with a horizontal pointer ray through `at`, along -z. */
const pour = (at: Vec3, count: number) => hold('pour', [[at[0], at[1], 4], [at[0], at[1], 4]], [0, 0, -1], count);

interface Particles {
  readonly count: number;
  readonly position: Float32Array;
  readonly axis: Float32Array;
  readonly velocity: Float32Array;
  readonly contact: Float32Array;
}

async function particles(): Promise<Particles> {
  const [position, axis, velocity, contact] = await Promise.all(
    (['fluid.position', 'fluid.axis', 'fluid.velocity', 'fluid.contact'] as const).map((s) => sim().readback(s)),
  );
  return { count: position!.length / 4, position: position!, axis: axis!, velocity: velocity!, contact: contact! };
}

async function view(position: Vec3, target: Vec3): Promise<string> {
  bind();
  FLUID_IDS.forEach((id, i) => (look.fluidColors.array![i] as Color).set(settings[`fluid.${id}.color`]));
  const { fluid, strings } = sim().outputs;
  drawn!.particles.geometry.instanceCount = fluid.count;
  drawn!.strings.geometry.instanceCount = strings.count;
  camera.position.set(...position);
  camera.lookAt(...target);
  context.renderer.setPixelRatio(1);
  context.renderer.setSize(WIDTH, HEIGHT, false);
  context.renderer.render(scene, camera);
  return canvas.toDataURL('image/png');
}

/** The height at which a vertical ray from above (1) or below (-1) meets the object at (x, z), or null. */
function surface(x: number, z: number, side: 1 | -1): number | null {
  bind();
  const hit = new Raycaster(new Vector3(x, 3 * side, z), new Vector3(0, -side, 0)).intersectObject(drawn!.object)[0];
  return hit ? hit.point.y : null;
}

/** The fluid of the simulation, which keeps it private: the checks look into its buffers. */
const fluid = () => (sim() as unknown as { fluid: Fluid }).fluid;
const read = (buffer: GPUBuffer) => readBuffer(device, buffer);
const floats = async (buffer: GPUBuffer) => new Float32Array(await read(buffer));
const words = async (buffer: GPUBuffer) => new Uint32Array(await read(buffer));

/**
 * Replaces the fluid with a still body around `centre`: the particles of a cubic lattice that `shape` accepts, the
 * nearest first. The slots are claimed by pouring, and then written over. Returns the number of particles.
 */
async function place(centre: Vec3, shape: (x: number, y: number, z: number) => boolean, count: number): Promise<number> {
  const spacing = 0.0125;
  const points: Vec3[] = [];
  for (let x = -20; x <= 20; x++) {
    for (let y = -20; y <= 20; y++) {
      for (let z = -20; z <= 20; z++) {
        const p: Vec3 = [x * spacing, y * spacing, z * spacing];
        if (shape(...p)) points.push(p);
      }
    }
  }
  points.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  sim().dispatch({ type: 'reset', scope: 'fluid' });
  const at: Vec3 = [centre[0], centre[1], 4];
  for (let i = 0; fluid().outputs.fluid.count < Math.min(count, points.length); i++) {
    step({ tool: 'pour', phase: i === 0 ? 'down' : 'move', origin: at, direction: [0, 0, -1] });
  }
  step({ tool: 'pour', phase: 'up', origin: at, direction: [0, 0, -1] });
  await settle();
  const slots = fluid().outputs.fluid.count;
  const kind = FLUID_IDS.indexOf(settings['pour.fluid']);
  const position = new Float32Array(slots * 4);
  const flags = new Uint32Array(slots).fill(64 | kind);
  for (let i = 0; i < Math.min(slots, points.length); i++) {
    position.set([...points[i]!.map((v, k) => v + centre[k]!), 1], i * 4);
  }
  const { buffers } = fluid();
  device.queue.writeBuffer(buffers.position, 0, position);
  device.queue.writeBuffer(buffers.velocity, 0, new Float32Array(slots * 4));
  device.queue.writeBuffer(buffers.flags, 0, flags);
  const encoder = device.createCommandEncoder();
  encoder.clearBuffer(buffers.springs);
  device.queue.submit([encoder.finish()]);
  return Math.min(slots, points.length);
}

/** The particles by slot, with the springs: eight pairs of partner word and rest length for each. */
async function slots() {
  const count = fluid().outputs.fluid.count;
  const { buffers } = fluid();
  const [position, velocity, flags, springs] = await Promise.all(
    [floats(buffers.position), floats(buffers.velocity), words(buffers.flags), words(buffers.springs)],
  );
  return {
    position: position.slice(0, count * 4), velocity: velocity.slice(0, count * 4), flags: flags.slice(0, count),
    springs: springs.slice(0, count * 16),
  };
}

/** Runs the sort of one substep on its own, and returns what it wrote. */
async function sortOnly() {
  const dt = 1 / 120;
  const f = fluid();
  f.plan({ substeps: 1, dt, gravity: gravityOf(settings), settings, pour: null, blow: null, wipe: null });
  const encoder = device.createCommandEncoder();
  f.begin(encoder, 0);
  const pass = encoder.beginComputePass();
  f.sort(pass);
  pass.end();
  device.queue.submit([encoder.finish()]);
  const { buffers } = f;
  const [position, velocity, predicted, sortedSlot, slotSorted, cells] = await Promise.all([
    floats(buffers.position), floats(buffers.velocity), floats(buffers.predicted), words(buffers.sortedSlot),
    words(buffers.slotSorted), words(buffers.cells),
  ]);
  return { dt, used: f.outputs.fluid.count, position, velocity, predicted, sortedSlot, slotSorted, cells };
}

/** Renders the fluid alone, white on black, and returns the covered pixels of each row of the rectangle. */
async function rowsCovered(eye: Vec3, target: Vec3, fov: number, corners: readonly [Vec3, Vec3]): Promise<number[]> {
  bind();
  const [width, height] = [1920, 1080];
  camera.fov = fov;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  camera.position.set(...eye);
  camera.lookAt(...target);
  camera.updateMatrixWorld();
  drawn!.object.visible = false;
  const background = scene.background;
  scene.background = new Color('#000000');
  const { fluid: particles, strings } = sim().outputs;
  drawn!.particles.geometry.instanceCount = particles.count;
  drawn!.strings.geometry.instanceCount = strings.count;
  context.renderer.setSize(width, height, false);
  context.renderer.render(scene, camera);
  const copy = new OffscreenCanvas(width, height).getContext('2d')!;
  copy.drawImage(canvas, 0, 0);
  scene.background = background;
  const [a, b] = corners.map((corner) => {
    const clip = new Vector3(...corner).project(camera);
    return [Math.round((clip.x * 0.5 + 0.5) * width), Math.round((0.5 - clip.y * 0.5) * height)] as const;
  });
  camera.fov = 35;
  camera.aspect = WIDTH / HEIGHT;
  camera.updateProjectionMatrix();
  const [left, top] = a!;
  const [right, bottom] = b!;
  const pixels = copy.getImageData(left, top, right - left, bottom - top).data;
  return Array.from({ length: bottom - top }, (_, y) => {
    let covered = 0;
    for (let x = 0; x < right - left; x++) if (pixels[(y * (right - left) + x) * 4]! > 40) covered++;
    return covered;
  });
}

const api = {
  errors, settings, load, set, step, frames, settle, hold, pour, particles, view, surface, place, slots, sortOnly, rowsCovered,
  stats: () => sim().stats,
  nozzle: () => sim().nozzle,
  counts: () => {
    const { fluid, strings } = sim().outputs;
    return { particles: fluid.count, strings: strings.count };
  },
  setBudget: (maxLiveParticles: number) => sim().setBudget({ maxLiveParticles, fabricIterations: 3 }),
  reset: (scope: 'all' | 'fluid' = 'all') => sim().dispatch({ type: 'reset', scope }),
  /** The simulation itself, for checks that read its buffers. */
  simulation: sim,
  device,
  film: (): Data3DTexture | unknown => sim().outputs.objectFilm.map,
};
export type SimApi = typeof api;
declare global {
  interface Window {
    s3?: SimApi;
  }
}
window.s3 = api;
