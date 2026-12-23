// A test page that shows the geometry without the app: each object under studio light.

import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, FrontSide, LineBasicNodeMaterial,
  LineSegments, Mesh, MeshPhysicalNodeMaterial, PerspectiveCamera, PMREMGenerator, Scene, WebGPURenderer,
} from 'three/webgpu';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { ObjectMeshData } from '../../../src/contracts/geometry';
import type { ObjectKind } from '../../../src/contracts/settings';
import { buildObject } from '../../../src/geometry';
import type { FabricGrid } from '../../../src/geometry/fabricGrid';
import { buildRestState } from '../../../src/geometry/restState';
import { drawTiles } from './tiles';

export type Shown = Exclude<ObjectKind, 'upload'> | { readonly name: string; readonly bytes: readonly number[] };
export type View = 'front' | 'side' | 'top';

declare global {
  interface Window {
    s1?: {
      readonly fallback: boolean;
      show(object: Shown, view: View): Promise<{ vertices: number; triangles: number }>;
      capture(): Promise<string>;
      /** Builds the field and the fabric of the shown object in the worker, and draws the fabric over it. */
      wrap(tier: 'high' | 'lite'): Promise<{ field: number; grid: number; vertices: number }>;
      /** Looks at what is shown from another side. */
      look(view: View): void;
      /** A picture of the five weave tiles. */
      tiles(): string;
    };
  }
}

const EYES: Record<View, readonly [number, number, number]> = {
  front: [0.7, 0.9, 2.9], side: [3.1, 0.35, 0.2], top: [0.05, 3.1, 0.4],
};

const renderer = new WebGPURenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
document.body.append(renderer.domElement);
await renderer.init();

const scene = new Scene();
scene.background = new Color('#17161a');
scene.environment = new PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.3;
const key = new DirectionalLight('#fff2e0', 1.8);
key.position.set(-2, 2.5, 2);
const rim = new DirectionalLight('#9bb8ff', 1.6);
rim.position.set(2.5, 0.5, -2);
scene.add(key, rim);
const camera = new PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 20);
const material = new MeshPhysicalNodeMaterial({ color: '#e9e2d8', roughness: 0.35, clearcoat: 0.4 });
let mesh: Mesh | undefined;
let shown: ObjectMeshData | undefined;
let fabric: LineSegments | undefined;
const thread = new LineBasicNodeMaterial({ color: '#ff5d73' });
/** Fabric cells and field voxels of two tiers. */
const TIERS = {
  high: { tube: [64, 512], sleeve: [256, 128], resolution: 128 },
  lite: { tube: [32, 128], sleeve: [64, 64], resolution: 64 },
} as const;

/** Every `step`th grid line in both directions. */
function gridLines({ cells: [cu, cv], rows, positions }: FabricGrid, step: number): LineSegments {
  const indices: number[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cu; i++) {
      const at = j * cu + i;
      if (j % step === 0) indices.push(at, j * cu + ((i + 1) % cu));
      if (i % step === 0 && (rows === cv || j < cv)) indices.push(at, ((j + 1) % rows) * cu + i);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return new LineSegments(geometry, thread);
}

window.s1 = {
  fallback: (renderer.backend as { device?: GPUDevice }).device?.adapterInfo.isFallbackAdapter ?? true,
  async show(object, view) {
    const data = await buildObject(typeof object === 'string'
      ? { kind: object }
      : { kind: 'upload', file: new File([new Uint8Array(object.bytes)], object.name) });
    // An open model shows its inside only when both sides are drawn.
    material.side = typeof object === 'string' ? FrontSide : DoubleSide;
    material.needsUpdate = true;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
    geometry.setIndex(new BufferAttribute(data.indices, 1));
    if (mesh) scene.remove(mesh);
    if (fabric) scene.remove(fabric);
    shown = data;
    mesh = new Mesh(geometry, material);
    scene.add(mesh);
    camera.position.set(...EYES[view]);
    camera.lookAt(0, 0, 0);
    return { vertices: data.positions.length / 3, triangles: data.indices.length / 3 };
  },
  async wrap(tier) {
    const { resolution, ...sizes } = TIERS[tier];
    const { grid, milliseconds } = await buildRestState({ object: shown!, cells: sizes[shown!.topology.kind], resolution });
    if (fabric) scene.remove(fabric);
    fabric = gridLines(grid, tier === 'high' ? 4 : 2);
    scene.add(fabric);
    return { ...milliseconds, vertices: grid.positions.length / 3 };
  },
  look(view) {
    camera.position.set(...EYES[view]);
    camera.lookAt(0, 0, 0);
  },
  tiles: drawTiles,
  async capture() {
    // The canvas can be read only in the task that drew it.
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  },
};
