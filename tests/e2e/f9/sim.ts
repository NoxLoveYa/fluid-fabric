// The tearing page with ready-made wet, dried, torn and poured scenes, each drawn in both styles.

import { scenes } from './layers';
import '../s6/sim';
import type { Material, Mesh } from 'three/webgpu';
import { TIER_SPECS } from '../../../src/contracts/quality';
import type { FabricType, FluidId, Settings } from '../../../src/contracts/settings';
import type { Vec3 } from '../../../src/contracts/simulation';
import { buildObject } from '../../../src/geometry';

const s = window.s6!;
type Patch = Partial<Settings>;
type Pictures = Record<string, string>;
type Color = Settings['fabric.color'];
type Camera = readonly [Vec3, Vec3];
/** Grain differs from frame to frame. */
const STILL = { 'post.grain': 0 } as const;
/** Over the top of the front strand of the knot. */
const ON_KNOT = [0.35, 1.2] as const;
const WIDE: Camera = [[0.6, 1.3, 1.5], [0.3, 0.4, 0.2]];
const NEAR: Camera = [[0.5, 1.0, 0.95], [0.32, 0.45, 0.2]];

let bare = false;
/** Hides or shows the fabric and its fine shadow. */
function cloth(shown: boolean): void {
  for (const scene of scenes) scene.traverse((part) => {
    const { name } = ((part as Mesh).material as Material | undefined) ?? { name: '' };
    if (/^(fabric-|loose-thread|cloth-)/.test(name)) part.visible = shown;
  });
}

function look([position, at]: Camera, style: Settings['style.mode'] = 'realistic', fov = 40): string {
  s.set({ 'style.mode': style });
  const picture = s.view(position, at, fov);
  if (!bare) return picture;
  cloth(false);
  const alone = s.view(position, at, fov);
  cloth(true);
  return alone;
}
function both(out: Pictures, name: string, camera: Camera, fov?: number): void {
  out[name] = look(camera, 'realistic', fov);
  out[`${name}-toon`] = look(camera, 'toon', fov);
}

let loaded = false;
async function start(type: FabricType, patch: Patch = {}): Promise<void> {
  if (!loaded) await s.load('knot', 'high');
  loaded = true;
  bare = false;
  await s.restart({ ...STILL, ...patch });
  s.fabric(type, { ...STILL, ...patch });
  await s.frames(30);
}
async function dry(rounds = 10): Promise<void> {
  s.set({ 'fluid.ink.dryingSpeed': 1, 'fluid.water.dryingSpeed': 1 });
  s.reset('fluid');
  for (let i = 0; i < rounds; i++) await s.frames(300);
}

const places = {
  /** Dry, wet and dried again, without the fluid itself. */
  async water(type: FabricType = 'knit', color: Color = '#e8e2da') {
    const out: Pictures = {};
    await start(type, { 'fabric.color': color, 'pour.fluid': 'water' });
    both(out, 'dry', NEAR);
    await s.pour(...ON_KNOT, 150);
    s.reset('fluid');
    await s.frames(30);
    both(out, 'wet', NEAR);
    await dry(8);
    both(out, 'dried', NEAR);
    return out;
  },
  async stain(type: FabricType = 'knit', color: Color = '#e8e2da', fluid: FluidId = 'ink') {
    const out: Pictures = {};
    await start(type, { 'fabric.color': color, 'pour.fluid': fluid });
    await s.pour(...ON_KNOT, 150);
    await s.frames(120);
    both(out, 'poured', WIDE);
    s.reset('fluid');
    await s.frames(10);
    both(out, 'wet', NEAR);
    await dry();
    both(out, 'dry', NEAR);
    both(out, 'wide', WIDE);
    return out;
  },
  /** What fluid leaves on the object, with the fabric out of the way. */
  async film(fluid: FluidId = 'ink', color: Color = '#e9e2d8') {
    const out: Pictures = {};
    await start('fishnet', { 'pour.fluid': fluid, 'object.color': color });
    bare = true;
    both(out, 'clean', NEAR);
    bare = false;
    await s.pour(...ON_KNOT, 150);
    await s.frames(60);
    s.reset('fluid');
    await s.frames(30);
    both(out, 'net', NEAR);
    bare = true;
    both(out, 'near', NEAR);
    both(out, 'wide', [[0.5, 0.75, 1.9], [0.3, 0.2, 0.2]]);
    return out;
  },
  async torn(type: FabricType = 'fishnet', color?: Color) {
    const out: Pictures = {};
    await start(type, color ? { 'fabric.color': color } : {});
    for (const amount of [1, 1.5, 2.2, 3]) {
      await s.pull({ direction: [1, 0.15, 0.6], ramp: 45, hold: 30, amount });
      if ((await s.damage()).dead.length > 20) break;
    }
    both(out, 'edge', await s.aim(0.95, 0.35));
    both(out, 'side', await s.aim(1.3, -0.8));
    both(out, 'close', await s.aim(0.95, 0.35), 14);
    return out;
  },
  async mixed(first: FluidId = 'glue', second: FluidId = 'ink') {
    const out: Pictures = {};
    await start('fishnet', { 'pour.fluid': first });
    await s.pour(...ON_KNOT, 130);
    await s.frames(60);
    s.set({ 'pour.fluid': second });
    await s.pour(ON_KNOT[0] + 0.05, ON_KNOT[1], 70);
    both(out, 'pouring', NEAR);
    await s.frames(40);
    both(out, 'near', [[0.45, 0.72, 0.85], [0.36, 0.45, 0.2]]);
    both(out, 'front', [[0.5, 0.45, 1.35], [0.35, 0.3, 0.2]]);
    return out;
  },
  /** A drop that hangs under the strand nearest to the camera, high above the floor, with a thin pool above it. */
  async threads(fluid: FluidId = 'glue', color: Color = '#141416') {
    const out: Pictures = {};
    await start('fishnet', { 'pour.fluid': fluid, 'object.color': color });
    const { positions, normals } = await buildObject({ kind: 'knot' });
    let low: Vec3 = [0, 0, -9];
    for (let i = 0; i < positions.length; i += 3) {
      if (normals[i + 1]! < -0.985 && positions[i + 1]! > 0 && positions[i + 2]! > low[2]) low = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    }
    const { particleSpacing: d } = TIER_SPECS.high;
    const places: number[] = [];
    for (let x = -9; x <= 9; x++) for (let y = -16; y <= -1; y++) for (let z = -9; z <= 9; z++) {
      const inPool = y >= -3 && Math.hypot(x, z) <= 7;
      if (inPool || Math.hypot(x, y + 8.7, z) <= 6) places.push(low[0] + x * d, low[1] + y * d, low[2] + z * d, 1);
    }
    await s.drop(low, places.length / 4);
    s.device.queue.writeBuffer(s.inner().fluid.buffers.position, 0, new Float32Array(places));
    const camera: Camera = [[low[0] + 0.25, low[1] + 0.12, low[2] + 1.15], [low[0], low[1] - 0.13, low[2]]];
    for (const at of [15, 30, 45, 60]) {
      await s.frames(15);
      both(out, `at-${at}`, camera);
    }
    return out;
  },  /** The object beside drips, enlarged twice. */
  async drips() {
    const out: Pictures = {};
    await start('fishnet', { 'pour.fluid': 'ink' });
    await s.pour(...ON_KNOT, 200);
    await s.frames(60);
    both(out, 'whole', [[0.7, 0.9, 2.9], [0, 0, 0]]);
    both(out, 'zoomed', [[0.7, 0.9, 2.9], [0.3, 0.15, 0.2]], 20);
    return out;
  },
};

/** What a picture holds, as red, green and blue from 0 to 255 and alpha. */
async function pixels(url: string): Promise<Uint8ClampedArray> {
  const image = await createImageBitmap(await (await fetch(url)).blob());
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height).data;
}

const api = { ...s, places, pixels, look, start, cloth, camera: { WIDE, NEAR } };
declare global {
  interface Window {
    f9?: typeof api;
  }
}
window.f9 = api;
