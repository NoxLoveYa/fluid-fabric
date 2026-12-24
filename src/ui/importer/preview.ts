// The model in 3D, in the material and the light of the scene. It has a small canvas and a WebGL2 context of its own, which
// exist only while the window is open, and it draws only while something moves.

import {
  AgXToneMapping, ACESFilmicToneMapping, BufferAttribute, BufferGeometry, Color, DataTexture, DirectionalLight, DoubleSide, Group, HemisphereLight, Mesh,
  MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshToonNodeMaterial, NeutralToneMapping, NoToneMapping, PerspectiveCamera, PlaneGeometry, Quaternion,
  RedFormat, Scene, ShadowNodeMaterial, Vector3, WebGPURenderer,
} from 'three/webgpu';
import { length, smoothstep, uv } from 'three/tsl';
import type { ModelPlacement, ObjectMeshData } from '../../contracts/geometry';
import type { Settings } from '../../contracts/settings';
import { createEnvironment } from '../../render/scene/environment';
import { directionOf, RIGS } from '../../render/scene/rigs';
import { RING_INDEX, sleeveRings } from './rings';

/** The view from the front, a little from the right and from above, as in the scene. In radians. */
const HOME = { around: 0.42, over: 1.24 };
const FIELD = 28;
/** The model and its rings fit into a sphere of this radius. */
const REACH = 1.12;
const MOST_PIXELS = 2;
/** The fabric of the scene takes a part of the light from the object, and here it is bare. */
const DIMMED = 0.82;
/** Seconds after which about two thirds of a movement of the view are done. */
const GLIDE = 0.11;
/** Radians per second. */
const IDLE_SPEED = 0.32;
/** Milliseconds that the view rests before it begins to turn by itself, after a button and after a hand. */
const REST = { placed: 1600, held: 4000 };
const TURN_MS = 420;
const RING_MS = 320;
const RING_STEP_MS = 34;
const TONES = { neutral: NeutralToneMapping, agx: AgXToneMapping, aces: ACESFilmicToneMapping, none: NoToneMapping } as const;
const AXES = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) } as const;

const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

export interface Preview {
  /** Turns the model to its place and lays the rings around it. `placed` is the model after the turns. */
  place(turns: ModelPlacement['turns'], placed: ObjectMeshData): void;
  dispose(): void;
}

/** Rejects without WebGL2. `mesh` is the model as it came. */
export async function createPreview(
  holder: HTMLElement, mesh: ObjectMeshData, settings: Readonly<Settings>, isStill: () => boolean,
): Promise<Preview> {
  // With a canvas of ours three.js would leave the context to the garbage collector, and a browser has only a few of them.
  const renderer = new WebGPURenderer({ antialias: true, alpha: true, forceWebGL: true });
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');
  try {
    await renderer.init();
    return setUp(renderer, holder, mesh, settings, isStill);
  } catch (error) {
    // A browser has only a few contexts, and nobody else would free this one.
    void renderer.dispose();
    throw error;
  }
}

function setUp(
  renderer: WebGPURenderer, holder: HTMLElement, mesh: ObjectMeshData, settings: Readonly<Settings>, isStill: () => boolean,
): Preview {
  const canvas = renderer.domElement;
  const isDrawn = settings['style.mode'] === 'toon';
  renderer.toneMapping = isDrawn ? NoToneMapping : TONES[settings['post.toneMapping']];
  renderer.toneMappingExposure = 2 ** settings['post.exposure'];
  renderer.shadowMap.enabled = true;
  renderer.setClearColor(0x000000, 0);

  // ---------- the scene ----------

  const scene = new Scene();
  const camera = new PerspectiveCamera(FIELD, 1, 0.1, 20);
  const environment = createEnvironment(renderer, settings['light.environment'], 128);
  scene.environment = environment.texture;
  scene.environmentIntensity = settings['light.intensity'] * DIMMED;
  scene.environmentRotation.y = (settings['light.rotation'] * Math.PI) / 180;
  const { key } = RIGS[settings['light.environment']];
  const light = new DirectionalLight(new Color(...key.color), settings['light.key'] * DIMMED);
  light.position.set(...directionOf(key.azimuth + settings['light.rotation'], key.elevation)).multiplyScalar(4);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.radius = 5;
  light.shadow.normalBias = 0.02;
  Object.assign(light.shadow.camera, { left: -1.6, right: 1.6, top: 1.6, bottom: -1.6, near: 0.5, far: 9 });
  scene.add(light);

  const paint = { color: new Color(settings['object.color']), side: DoubleSide };
  const tones = new DataTexture(Uint8Array.from({ length: settings['style.bands'] }, (_, i, all = settings['style.bands']) => 90 + (165 * i) / (all - 1)), settings['style.bands'], 1, RedFormat);
  tones.needsUpdate = true;
  const material = isDrawn ? new MeshToonNodeMaterial({ ...paint, gradientMap: tones }) : new MeshPhysicalNodeMaterial({
    ...paint, roughness: settings['object.roughness'], metalness: settings['object.metalness'],
    clearcoat: settings['object.clearcoat'], clearcoatRoughness: 0.05,
  });
  if (isDrawn) scene.add(new HemisphereLight(0xffffff, 0xb0a8b8, 1.6));
  const geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(mesh.positions, 3))
    .setAttribute('normal', new BufferAttribute(mesh.normals, 3))
    .setIndex(new BufferAttribute(mesh.indices, 1));
  const model = new Mesh(geometry, material);
  model.castShadow = model.receiveShadow = true;

  const fabric = new MeshPhysicalNodeMaterial({ color: new Color(settings['fabric.color']), roughness: 0.42, sheen: 0.6, sheenRoughness: 0.5 });
  const bands = new Group();
  // Where the model stands: a soft dark place under it, and the shadow of the lamp.
  const ground = new Group();
  const flat = new PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const contact = new MeshBasicNodeMaterial({ color: 0x000000, transparent: true, depthWrite: false });
  contact.opacityNode = smoothstep(1, 0.1, length(uv().mul(2).sub(1))).pow(1.6).mul(0.42);
  const cast = new ShadowNodeMaterial({ transparent: true, opacity: 0.2, depthWrite: false });
  const under = new Mesh(flat, contact);
  const floor = new Mesh(flat, cast);
  floor.scale.setScalar(4);
  floor.receiveShadow = true;
  ground.add(under, floor);
  scene.add(model, bands, ground);

  // ---------- movement ----------

  const view = { ...HOME };
  const goal = { ...HOME };
  let turning = false;
  let restTimer = 0;
  let asked = 0;
  let last = 0;
  let turn: { from: Quaternion; to: Quaternion; start: number } | null = null;
  let laid = -Infinity;

  function draw(now: number): void {
    asked = 0;
    const seconds = Math.min(0.05, (now - last) / 1000);
    last = now;
    let moves = turning;
    if (turning) goal.around += IDLE_SPEED * seconds;
    const share = isStill() ? 1 : 1 - Math.exp(-seconds / GLIDE);
    for (const angle of ['around', 'over'] as const) {
      view[angle] += (goal[angle] - view[angle]) * share;
      moves ||= Math.abs(goal[angle] - view[angle]) > 1e-4;
    }
    if (turn) {
      const t = isStill() ? 1 : easeOut((now - turn.start) / TURN_MS);
      model.quaternion.slerpQuaternions(turn.from, turn.to, t);
      if (t === 1) turn = null;
      moves = true;
    }
    bands.children.forEach((band, i) => {
      const t = isStill() ? 1 : (now - laid - i * RING_STEP_MS) / RING_MS;
      band.visible = t > 0;
      band.scale.setScalar(1 + 0.22 * (1 - easeOut(t)));
      moves ||= t < 1;
    });
    const half = Math.tan((FIELD * Math.PI) / 360) * Math.min(1, camera.aspect);
    camera.position.setFromSphericalCoords(REACH / Math.sin(Math.atan(half)), view.over, view.around);
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);
    if (moves) wake();
  }
  function wake(): void {
    if (asked) return;
    asked = requestAnimationFrame(draw);
  }
  function rest(milliseconds: number): void {
    turning = false;
    clearTimeout(restTimer);
    restTimer = window.setTimeout(() => {
      if (isStill()) return;
      turning = true;
      last = performance.now();
      wake();
    }, milliseconds);
  }

  const orbit = (around: number, over: number) => {
    goal.around += around;
    goal.over = Math.min(Math.PI - 0.15, Math.max(0.15, goal.over + over));
    rest(REST.held);
    wake();
  };
  const gone = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void) =>
    holder.addEventListener(type, listener, { signal: gone.signal });
  let held = { x: 0, y: 0 };
  on('pointerdown', (event) => {
    if (event.button !== 0) return;
    holder.setPointerCapture(event.pointerId);
    held = { x: event.clientX, y: event.clientY };
    orbit(0, 0);
  });
  on('pointermove', ({ pointerId, clientX: x, clientY: y }) => {
    if (!holder.hasPointerCapture(pointerId)) return;
    orbit((held.x - x) * 0.009, (held.y - y) * 0.009);
    held = { x, y };
  });
  on('keydown', (event) => {
    const [around, over] = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] }[event.key] ?? [0, 0];
    if (!around && !over) return;
    event.preventDefault();
    orbit(around!, over!);
  });

  const sized = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = holder;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(MOST_PIXELS, devicePixelRatio));
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    wake();
  });
  holder.append(canvas);
  sized.observe(holder);

  const clearBands = () => {
    for (const band of bands.children as Mesh[]) band.geometry.dispose();
    bands.clear();
  };
  let shown: string | null = null;
  return {
    place(turns, placed) {
      const now = performance.now();
      const to = turns.reduce((sum, axis) => sum.premultiply(new Quaternion().setFromAxisAngle(AXES[axis], Math.PI / 2)), new Quaternion());
      const isTurned = shown !== null && shown !== turns.join();
      if (shown === null) model.quaternion.copy(to);
      else if (isTurned) turn = { from: model.quaternion.clone(), to, start: now };
      shown = turns.join();

      clearBands();
      const index = new BufferAttribute(RING_INDEX, 1);
      for (const { centre, positions, normals } of sleeveRings(placed)) {
        const band = new Mesh(new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3))
          .setAttribute('normal', new BufferAttribute(normals, 3)).setIndex(index), fabric);
        band.position.set(...centre);
        band.castShadow = band.receiveShadow = true;
        band.visible = false;
        bands.add(band);
      }
      // The rings come when the model stands.
      laid = now + (isTurned ? TURN_MS * 0.7 : 120);

      const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
      for (let i = 0; i < placed.positions.length; i++) {
        low[i % 3] = Math.min(low[i % 3]!, placed.positions[i]!);
        high[i % 3] = Math.max(high[i % 3]!, placed.positions[i]!);
      }
      ground.position.y = low[1]! - 0.03;
      under.scale.set((high[0]! - low[0]!) * 0.5 + 0.28, 1, (high[2]! - low[2]!) * 0.5 + 0.28);
      under.position.y = 0.002;

      // "Forward" and "sideways" mean what they say when the view is from the front, whatever way the user looked before.
      goal.around = HOME.around + 2 * Math.PI * Math.round((goal.around - HOME.around) / (2 * Math.PI));
      goal.over = HOME.over;
      last = now;
      rest(REST.placed);
      wake();
    },
    dispose() {
      gone.abort();
      sized.disconnect();
      clearTimeout(restTimer);
      cancelAnimationFrame(asked);
      clearBands();
      geometry.dispose();
      flat.dispose();
      tones.dispose();
      for (const one of [material, fabric, contact, cast]) one.dispose();
      light.dispose();
      environment.dispose();
      void renderer.dispose();
      canvas.remove();
    },
  };
}
