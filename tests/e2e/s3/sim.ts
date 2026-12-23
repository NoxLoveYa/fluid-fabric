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
  await context.renderer.renderAsync(scene, camera);
  return canvas.toDataURL('image/png');
}

/** The height of the upper surface of the object under each place (x, z), or null where there is none. */
function tops(places: readonly (readonly [number, number])[]): ({ y: number; up: number } | null)[] {
  bind();
  const caster = new Raycaster();
  return places.map(([x, z]) => {
    caster.set(new Vector3(x, 3, z), new Vector3(0, -1, 0));
    const hit = caster.intersectObject(drawn!.object)[0];
    return hit ? { y: hit.point.y, up: hit.face!.normal.y } : null;
  });
}

const api = {
  errors, settings, load, set, step, frames, settle, hold, pour, particles, view, tops,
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
