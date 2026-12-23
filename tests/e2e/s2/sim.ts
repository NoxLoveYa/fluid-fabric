// Drives the real simulation with exact world rays and measures the fabric in the page.

import { MeshBVH } from 'three-mesh-bvh';
import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three/webgpu';
import { gravityOf } from '../../../src/app/frameInput';
import { createGpuContext } from '../../../src/app/gpuContext';
import { SettingsStore } from '../../../src/app/settingsStore';
import { collectErrors } from '../../../src/app/testHook';
import type { ObjectMeshData } from '../../../src/contracts/geometry';
import type { PointerHit, PointerPhase, SimTool, Simulation, Vec3 } from '../../../src/contracts/simulation';
import { buildObject } from '../../../src/geometry';
import { createSimulation } from '../../../src/sim';

export type TestObject = 'knot' | 'sphere' | 'vase' | 'balloonDog' | 'statue' | { name: string; bytes: number[] };

const errors = collectErrors() as string[];
const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, false);
const device = context.device;
if (!device) throw new Error('no WebGPU');
const settings = new SettingsStore().values;
const gravity = gravityOf(settings);

let simulation: Simulation | undefined;
let surface: MeshBVH;
let mesh: ObjectMeshData;
const hits: PointerHit[] = [];
const events: string[] = [];
let snapshot: Float32Array;

const sim = () => simulation!;
const liveBuffers = () => (sim() as unknown as { liveBuffers: number }).liveBuffers;
const settle = () => device.queue.onSubmittedWorkDone().then(() => new Promise((resolve) => setTimeout(resolve)));

async function load(object: TestObject): Promise<void> {
  mesh = await buildObject(typeof object === 'string'
    ? { kind: object }
    : { kind: 'upload', file: new File([new Uint8Array(object.bytes)], object.name) });
  if (!simulation) {
    simulation = await createSimulation({ context, object: mesh, settings, tier: 'high', seed: 1 });
    simulation.on('pointerHit', (hit) => hits.push(hit));
    simulation.on('error', (error) => errors.push(`${error.code}: ${error.message}`));
    simulation.on('outputsChanged', (outputs) => events.push(`outputsChanged ${outputs.generation}`));
    simulation.on('undoDepth', (depth) => events.push(`undoDepth ${depth}`));
  } else {
    await simulation.loadObject(mesh);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions.slice(), 3));
  geometry.setIndex(new BufferAttribute(mesh.indices.slice(), 1));
  surface = new MeshBVH(geometry);
}

interface Pointer {
  readonly tool: SimTool;
  readonly phase: PointerPhase;
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/** One frame of 1/60 s with at most one pointer sample. */
function step(pointer?: Pointer, cameraForward: Vec3 = [0, 0, -1], timeScale = 1): void {
  sim().step({
    deltaSeconds: 1 / 60, timeScale, gravity, cameraForward,
    pointers: pointer ? [{ pointerId: 1, pressure: 1, ...pointer }] : [],
  });
}

async function frames(count: number): Promise<void> {
  for (let i = 1; i <= count; i++) {
    step();
    if (i % 4 === 0 || i === count) await settle();
  }
}

/** The simulation vertices, xyz and the area ratio, without the duplicated seam of the render vertices. */
async function read(source: 'fabric.position' | 'fabric.normal' = 'fabric.position'): Promise<Float32Array> {
  const render = await sim().readback(source);
  const { cells, closedV } = sim().outputs.fabric;
  const rows = closedV ? cells[1] : cells[1] + 1;
  const result = new Float32Array(cells[0] * rows * 4);
  for (let j = 0; j < rows; j++) {
    const from = j * (cells[0] + 1) * 4;
    result.set(render.subarray(from, from + cells[0] * 4), j * cells[0] * 4);
  }
  return result;
}

const point = (data: Float32Array, v: number): Vec3 => [data[v * 4]!, data[v * 4 + 1]!, data[v * 4 + 2]!];
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const along = (p: Vec3, d: Vec3, t: number): Vec3 => [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];
const negate = (d: Vec3): Vec3 => [-d[0], -d[1], -d[2]];

async function takeSnapshot(): Promise<void> {
  snapshot = await read();
}

/** Farthest that a vertex is from where it was at the snapshot. Infinity when a position is not a number. */
async function farthestMove(): Promise<number> {
  const now = await read();
  let worst = 0;
  for (let v = 0; v < now.length / 4; v++) {
    const moved = distance(point(now, v), point(snapshot, v));
    if (!Number.isFinite(moved)) return Infinity;
    worst = Math.max(worst, moved);
  }
  return worst;
}

const upward = new Vector3(0.5411, 0.6513, 0.5319).normalize();

/** The distance of a point to the triangles of the object when it is inside, else 0. */
function depthAt(at: Vec3, atLeast = 0): number {
  const ray = new Ray(new Vector3(...at), upward);
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 };
  surface.closestPointToPoint(ray.origin, target);
  if (target.distance <= atLeast) return 0;
  const index = surface.geometry.index!;
  const corners = surface.geometry.getAttribute('position');
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  // Signed crossings, so that overlapping parts of one object count as inside.
  let inside = 0;
  for (const hit of surface.raycast(ray, DoubleSide)) {
    const face = hit.faceIndex! * 3;
    a.fromBufferAttribute(corners, index.getX(face));
    b.fromBufferAttribute(corners, index.getX(face + 1)).sub(a);
    c.fromBufferAttribute(corners, index.getX(face + 2)).sub(a);
    inside += b.cross(c).dot(ray.direction) > 0 ? 1 : -1;
  }
  return inside > 0 ? target.distance : 0;
}

/** How deep the deepest vertex is inside the object, measured against its triangles. */
async function deepest(): Promise<number> {
  const now = await read();
  let worst = 0;
  for (let v = 0; v < now.length / 4; v++) worst = Math.max(worst, depthAt(point(now, v), worst));
  return worst;
}

/** The vertex farthest toward +z away from the hems, with its place and normal. */
async function frontVertex(): Promise<{ vertex: number; position: Vec3; normal: Vec3 }> {
  const [positions, normals] = [await read(), await read('fabric.normal')];
  const { cells, closedV } = sim().outputs.fabric;
  const rows = positions.length / 4 / cells[0];
  let vertex = -1;
  for (let v = 0; v < positions.length / 4; v++) {
    const row = Math.floor(v / cells[0]);
    if (!closedV && (row < 12 || row >= rows - 12)) continue;
    if (vertex < 0 || positions[v * 4 + 2]! > positions[vertex * 4 + 2]!) vertex = v;
  }
  return { vertex, position: point(positions, vertex), normal: point(normals, vertex) };
}

/** The vertex that is farthest from the object, where the fabric spans a gap and can give way inward. */
async function loosestVertex(): ReturnType<typeof frontVertex> {
  const [positions, normals] = [await read(), await read('fabric.normal')];
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 };
  let vertex = 0;
  let farthest = 0;
  for (let v = 0; v < positions.length / 4; v += 7) {
    surface.closestPointToPoint(new Vector3(...point(positions, v)), target);
    if (target.distance > farthest) [vertex, farthest] = [v, target.distance];
  }
  return { vertex, position: point(positions, vertex), normal: point(normals, vertex) };
}

/**
 * Puts a pointer down with `tool` on the front of the fabric, or on its loosest place, from along its normal, and waits until the pick has
 * arrived. `facing` and `side` span, with the normal, the space around the pressed point: a drag moves in the plane
 * that faces `facing`, which holds the normal and `side`.
 */
async function press(tool: SimTool, place: 'front' | 'loosest' = 'front') {
  const front = await (place === 'front' ? frontVertex() : loosestVertex());
  const n = new Vector3(...front.normal);
  const facing = new Vector3(-1, 0, 0).addScaledVector(n, n.x).normalize();
  const side = new Vector3().crossVectors(n, facing);
  const ray = { origin: along(front.position, front.normal, 1), direction: negate(front.normal) };
  hits.length = 0;
  step({ tool, phase: 'down', ...ray }, facing.toArray());
  for (let i = 0; hits.length === 0; i++) {
    if (i === 30) throw new Error('no pointerHit after 30 frames');
    await settle();
    step();
  }
  return { ...front, facing: facing.toArray(), side: side.toArray(), hit: hits[0]! };
}

/** Moves a held pointer so that the dragged point goes from `from` to `to`, in the plane that faces `facing`. */
async function drag(from: Vec3, to: Vec3, facing: Vec3, count: number): Promise<void> {
  for (let i = 1; i <= count; i++) {
    const at = from.map((f, k) => f + ((to[k]! - f) * i) / count) as unknown as Vec3;
    step({ tool: 'grab', phase: 'move', origin: along(at, facing, -2), direction: facing });
    if (i % 4 === 0 || i === count) await settle();
  }
}

function release(tool: SimTool): void {
  step({ tool, phase: 'up', origin: [0, 0, 5], direction: [0, 0, -1] });
}

/** Area ratio of the vertices up to `ring` grid steps around one vertex, the vertex itself left out. */
async function areaBeside(vertex: number, ring: number): Promise<number> {
  const positions = await read();
  const around = sim().outputs.fabric.cells[0];
  const rows = positions.length / 4 / around;
  let most = 0;
  for (let dj = -ring; dj <= ring; dj++) {
    for (let di = -ring; di <= ring; di++) {
      if (di === 0 && dj === 0) continue;
      const i = ((vertex % around) + di + around) % around;
      const j = (Math.floor(vertex / around) + dj + rows) % rows;
      most = Math.max(most, positions[(j * around + i) * 4 + 3]!);
    }
  }
  return most;
}

async function vertexDistance(vertex: number, target: Vec3): Promise<number> {
  return distance(point(await read(), vertex), target);
}

const api = {
  errors, events, hits, load, step, frames, settle, takeSnapshot, farthestMove, deepest, depthAt, press, drag, release,
  areaBeside, vertexDistance, liveBuffers,
  stats: () => sim().stats,
  outputs: () => {
    const { generation, fabric } = sim().outputs;
    return { generation, cells: fabric.cells, closedV: fabric.closedV, vertexCount: fabric.vertexCount };
  },
  reset: () => sim().dispatch({ type: 'reset', scope: 'all' }),
  cellMap: async () => [...(await sim().readback('fabric.cellMap'))].filter((_, i) => i % 4 === 0).every((r) => r === 1),
  dispose: () => sim().dispose(),
};
export type SimApi = typeof api;
declare global {
  interface Window {
    s2?: SimApi;
  }
}
window.s2 = api;
