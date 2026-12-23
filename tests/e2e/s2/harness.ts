// Draws with three.js what raw compute has written: a triangle, an indirect instanced quad, a 2D and a 3D texture.

import {
  BufferAttribute, BufferGeometry, IndirectStorageBufferAttribute, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial,
  NoToneMapping, OrthographicCamera, PlaneGeometry, Scene, StorageBufferAttribute, StorageInstancedBufferAttribute,
  type Node,
} from 'three/webgpu';
import { attribute, positionLocal, texture, texture3D, uv, vec3 } from 'three/tsl';
import { createGpuContext } from '../../../src/app/gpuContext';
import { collectErrors } from '../../../src/app/testHook';
import { compileModule, dispatch, GpuPool, KernelFactory } from '../../../src/gpu/kernel';
import { sharedBuffer, sharedTexture } from '../../../src/gpu/threeBridge';

const code = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> corners: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> offsets: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> args: array<u32>;
@group(0) @binding(3) var flat2d: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var volume: texture_storage_3d<rgba8unorm, write>;

@compute @workgroup_size(1) fn triangle() {
  corners[0] = vec4f(-0.9, 0.1, 0.0, 1.0);
  corners[1] = vec4f(-0.1, 0.1, 0.0, 1.0);
  corners[2] = vec4f(-0.5, 0.9, 0.0, 1.0);
}
@compute @workgroup_size(1) fn instances() {
  for (var i = 0u; i < 3u; i++) { offsets[i] = vec4f(0.2 + 0.3 * f32(i), 0.5, 0.0, 0.0); }
  args[0] = 6u; args[1] = 3u; args[2] = 0u; args[3] = 0u; args[4] = 0u;
}
// Left half blue, right half white.
@compute @workgroup_size(64) fn paint2d(@builtin(global_invocation_id) i: vec3u) {
  let id = vec2u(i.x % 16u, i.x / 16u);
  let white = select(0.0, 1.0, id.x >= 8u);
  textureStore(flat2d, id, vec4f(white, white, 1.0, 1.0));
}
// Magenta in the near half of the depth, yellow in the far half.
@compute @workgroup_size(64) fn paint3d(@builtin(global_invocation_id) i: vec3u) {
  let id = vec3u(i.x % 8u, (i.x / 8u) % 8u, i.x / 64u);
  let far = id.z >= 4u;
  textureStore(volume, id, vec4f(1.0, select(0.0, 1.0, far), select(1.0, 0.0, far), 1.0));
}
`;

export interface Bridge {
  /** RGB at each point, given in clip space. */
  draw(points: readonly (readonly [number, number])[]): Promise<number[][]>;
  /** Destroys everything and returns the number of buffers that are still alive. */
  destroy(): number;
  errors: readonly string[];
}
declare global {
  interface Window {
    bridge?: Bridge;
  }
}

const errors = collectErrors();
const canvas = document.querySelector('canvas')!;
const { renderer, device } = await createGpuContext(canvas, false);
if (!device) throw new Error('no WebGPU');
renderer.toneMapping = NoToneMapping;
renderer.setSize(256, 256, false);

const pool = new GpuPool(device);
const corners = new StorageBufferAttribute(3, 4);
const offsets = new StorageInstancedBufferAttribute(3, 4);
const indirect = new IndirectStorageBufferAttribute(new Uint32Array(5), 1);
const cornerBuffer = sharedBuffer(renderer, pool, corners);
const offsetBuffer = sharedBuffer(renderer, pool, offsets);
const argsBuffer = sharedBuffer(renderer, pool, indirect, 'indirect');
const flat = sharedTexture(pool, { label: 'flat', size: [16, 16], format: 'rgba8unorm' });
const volume = sharedTexture(pool, { label: 'volume', size: [8, 8, 8], format: 'rgba8unorm' });

const module = await compileModule(device, 'bridge', code);
const factory = new KernelFactory(device);
const kernels = [
  [await factory.create(module, 'triangle', { 0: { buffer: cornerBuffer } }), 1],
  [await factory.create(module, 'instances', { 1: { buffer: offsetBuffer }, 2: { buffer: argsBuffer } }), 1],
  [await factory.create(module, 'paint2d', { 3: flat.gpu.createView() }), 4],
  [await factory.create(module, 'paint3d', { 4: volume.gpu.createView() }), 8],
] as const;

const scene = new Scene();
const camera = new OrthographicCamera(-1, 1, 1, -1, -1, 1);

function add(geometry: BufferGeometry, color: Node<'vec3'>, position?: Node<'vec3'>): Mesh {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = color;
  if (position) material.positionNode = position;
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

const triangle = new BufferGeometry();
triangle.setAttribute('position', corners);
add(triangle, vec3(1, 0, 0));

const quad = new PlaneGeometry(0.16, 0.16);
const instanced = new InstancedBufferGeometry();
instanced.setIndex(quad.index);
instanced.setAttribute('position', quad.getAttribute('position') as BufferAttribute);
instanced.setAttribute('offset', offsets);
instanced.setIndirect(indirect);
add(instanced, vec3(0, 1, 0), positionLocal.add(attribute('offset', 'vec4').xyz));

const at = (x: number, y: number) => new PlaneGeometry(0.4, 0.4).translate(x, y, 0);
add(at(-0.5, -0.5), texture(flat.texture, uv()).rgb);
add(at(0.25, -0.5), texture3D(volume.texture as never, vec3(uv(), 0.2) as never).rgb as Node<'vec3'>);
add(at(0.75, -0.5), texture3D(volume.texture as never, vec3(uv(), 0.8) as never).rgb as Node<'vec3'>);

window.bridge = {
  errors,
  async draw(points) {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    for (const [kernel, groups] of kernels) dispatch(pass, kernel, groups);
    pass.end();
    device.queue.submit([encoder.finish()]);
    renderer.render(scene, camera);
    // The canvas can be read only in the task that drew it.
    const url = canvas.toDataURL('image/png');
    const image = await createImageBitmap(await (await fetch(url)).blob());
    const copy = new OffscreenCanvas(256, 256).getContext('2d', { willReadFrequently: true })!;
    copy.drawImage(image, 0, 0);
    return points.map(([x, y]) => [...copy.getImageData(Math.floor((x + 1) * 128), Math.floor((1 - y) * 128), 1, 1).data.slice(0, 3)]);
  },
  destroy() {
    scene.clear();
    pool.destroy();
    return pool.liveBuffers;
  },
};
