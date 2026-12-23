// A flat square of fabric in front of a plain wall, drawn with the real materials into a target that can be read back.

import {
  BufferAttribute, DataTexture, DataUtils, DirectionalLight, FloatType, HalfFloatType, HemisphereLight, Mesh, MeshBasicNodeMaterial, NoToneMapping,
  PerspectiveCamera, PlaneGeometry, QuadMesh, RenderTarget, RGBAFormat, Scene, type WebGPURenderer,
} from 'three/webgpu';
import { uniform, uv, vec4 } from 'three/tsl';
import { defaultSettings, FABRIC_TYPE_PATCH, type Settings } from '../../../src/contracts/settings';
import type { FabricOutputs, SegmentOutputs } from '../../../src/contracts/simulation';
import * as contract from '../../../src/contracts/weave';
import { createFabricLayer } from '../../../src/render/fabric';
import { openingClearance, threadHalfWidth } from '../../../src/render/fabric/weave';
import { createOpenness } from '../../../src/render/scene/object';
import { createToonLook } from '../../../src/render/toon/look';

const CELLS = 32;
const PIXELS = 512;
const FIELD = 40;

function flatFabric(strain: number): FabricOutputs {
  const side = CELLS + 1;
  const count = side * side;
  const vectors = (value: (i: number, j: number) => readonly number[], size = 4) =>
    new BufferAttribute(new Float32Array(Array.from({ length: count }, (_, k) => value(k % side, Math.floor(k / side))).flat()), size);

  const index = new Uint32Array(CELLS * CELLS * 6);
  for (let cell = 0; cell < CELLS * CELLS; cell++) {
    const a = Math.floor(cell / CELLS) * side + (cell % CELLS);
    index.set([a, a + 1, a + side + 1, a, a + side + 1, a + side], cell * 6);
  }
  const map = (bytes: readonly number[]) => {
    const texture = new DataTexture(new Uint8Array(bytes), 1, 1, RGBAFormat);
    texture.needsUpdate = true;
    return texture;
  };
  return {
    cells: [CELLS, CELLS], closedV: false, uvWorldSize: [1, 1], vertexCount: count, index: new BufferAttribute(index, 1),
    gridUv: vectors((i, j) => [i / CELLS, j / CELLS], 2),
    position: vectors((i, j) => [i / CELLS - 0.5, j / CELLS - 0.5, 0, strain * strain]),
    normal: vectors(() => [0, 0, 1, 0]),
    tangent: vectors(() => [1, 0, 0, 0]),
    strain: vectors(() => [strain, strain, 0, 0]),
    cellMap: map([255, 0, 0, 0]), stainMap: map([0, 0, 0, 0]), filmMap: map([0, 0, 0, 0]), moistureMap: map([0, 0, 0, 0]),
  };
}

const NO_THREADS: SegmentOutputs = {
  maxCount: 1, count: 0, drawArgs: null, a: new BufferAttribute(new Float32Array(4), 4), b: new BufferAttribute(new Float32Array(4), 4),
};

function createPatch(tile: contract.WeaveTile, strain: number, wall: boolean, overrides: Partial<Settings> = {}) {
  const openness = createOpenness();
  const layer = createFabricLayer(openness, createToonLook());
  const settings = { ...defaultSettings(), ...FABRIC_TYPE_PATCH[tile.type], ...overrides };
  layer.setWeave(tile);
  layer.bind(flatFabric(strain), NO_THREADS);
  layer.set(settings, [0.4, 0.5, 0.77], 0.6);
  layer.update();
  const scene = new Scene();
  const sun = new DirectionalLight('#ffffff', 2);
  sun.position.set(0.4, 0.5, 0.77);
  scene.add(sun, new HemisphereLight('#ffffff', '#888888', 1), layer.group);
  const background = new Mesh(new PlaneGeometry(40, 40), new MeshBasicNodeMaterial({ color: '#d0d0d0' }));
  background.position.z = -0.5;
  if (wall) scene.add(background);
  const camera = new PerspectiveCamera(FIELD, 1, 0.05, 50);
  // WebGPU cannot blend into 32-bit floats.
  const target = new RenderTarget(PIXELS, PIXELS, { type: HalfFloatType });
  target.texture.generateMipmaps = false;

  return {
    camera,
    async pixels(renderer: WebGPURenderer): Promise<Float32Array> {
      const before = renderer.toneMapping;
      const { r, g, b } = renderer.getClearColor(sun.color.clone() as never);
      renderer.toneMapping = NoToneMapping;
      renderer.setRenderTarget(target);
      renderer.setClearColor('#000000', 0);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.toneMapping = before;
      renderer.setClearColor(sun.color.clone().setRGB(r, g, b), 1);
      const halves = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, PIXELS, PIXELS)) as Uint16Array;
      return Float32Array.from(halves, (half) => DataUtils.fromHalfFloat(half));
    },
    dispose() {
      layer.dispose();
      openness.dispose();
      background.geometry.dispose();
      background.material.dispose();
      target.dispose();
    },
  };
}

/** Mean of one channel over the middle of the picture. `half` is half of its side in pixels. */
function mean(pixels: Float32Array, channel: number, half: number): number {
  const [from, to] = [Math.round(PIXELS / 2 - half), Math.round(PIXELS / 2 + half)];
  let sum = 0;
  for (let y = from; y < to; y++) for (let x = from; x < to; x++) sum += pixels[(y * PIXELS + x) * 4 + channel]!;
  return sum / (to - from) ** 2;
}

/** Pixels for one unit of the scene at this distance. */
const scaleAt = (distance: number) => PIXELS / (2 * distance * Math.tan((FIELD * Math.PI) / 360));

export async function brightnessOfPatch(renderer: WebGPURenderer, tile: contract.WeaveTile, distance: number): Promise<number> {
  const patch = createPatch(tile, 1, true);
  patch.camera.position.z = distance;
  const pixels = await patch.pixels(renderer);
  patch.dispose();
  // Whole repeats from the middle, so that near and far measure the same piece.
  const cells = contract.weaveCells([1, 1], FABRIC_TYPE_PATCH[tile.type]['fabric.netSize']!)[0];
  return mean(pixels, 1, (Math.floor(cells * 0.2) / cells) * scaleAt(distance));
}

export async function alphaOfPatch(renderer: WebGPURenderer, tile: contract.WeaveTile, strain: number): Promise<number> {
  const distance = 1.6;
  const patch = createPatch(tile, strain, false);
  patch.camera.position.z = distance;
  const pixels = await patch.pixels(renderer);
  patch.dispose();
  return mean(pixels, 3, 0.2 * scaleAt(distance));
}

export async function flickerOfPatch(renderer: WebGPURenderer, tile: contract.WeaveTile, distance: number): Promise<number> {
  const patch = createPatch(tile, 1, true);
  const block = 16;
  const half = Math.floor((0.36 * scaleAt(distance)) / block);
  let last: number[] | null = null;
  let most = 0;
  for (let frame = 0; frame < 40; frame++) {
    const angle = 0.35 + (frame * 0.05 * Math.PI) / 180;
    patch.camera.position.set(Math.sin(angle) * distance, 0.2 * distance, Math.cos(angle) * distance);
    patch.camera.lookAt(0, 0, 0);
    const pixels = await patch.pixels(renderer);
    const blocks: number[] = [];
    for (let by = -half; by < half; by++) {
      for (let bx = -half; bx < half; bx++) {
        let sum = 0;
        for (let y = 0; y < block; y++) {
          for (let x = 0; x < block; x++) sum += pixels[((PIXELS / 2 + by * block + y) * PIXELS + PIXELS / 2 + bx * block + x) * 4 + 1]!;
        }
        blocks.push(sum / block ** 2);
      }
    }
    if (last) blocks.forEach((value, i) => (most = Math.max(most, Math.abs(value - last![i]!) / Math.max(value, last![i]!))));
    last = blocks;
  }
  patch.dispose();
  return most;
}

/** The functions run over the whole tile, with thickness and stretch that change across the picture. */
export async function compareWeave(renderer: WebGPURenderer, tile: contract.WeaveTile): Promise<number> {
  const size = tile.size;
  const texture = new DataTexture(tile.data as Uint8Array<ArrayBuffer>, size, size, RGBAFormat);
  texture.needsUpdate = true;
  const material = new MeshBasicNodeMaterial();
  const at = uv();
  const net = uniform(1);
  const inputs = { thickness: at.x.mul(0.58).add(0.02), u: at.y.mul(2.6).add(0.1), v: at.x.mul(1.7).add(0.3) };
  const node = (await import('three/tsl')).texture(texture, at);
  const half = threadHalfWidth(inputs.thickness, inputs.u, inputs.v);
  material.fragmentNode = vec4(half, openingClearance(node.r, node.a, tile.type, net, half, inputs.u, inputs.v), at);
  const target = new RenderTarget(size, size, { type: FloatType, depthBuffer: false });
  target.texture.generateMipmaps = false;
  renderer.setRenderTarget(target);
  new QuadMesh(material).render(renderer);
  renderer.setRenderTarget(null);
  const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Float32Array;
  let most = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [x, y] = [pixels[i + 2]!, pixels[i + 3]!];
    const texel = (Math.floor(y * size) * size + Math.floor(x * size)) * 4;
    const [u, v] = [y * 2.6 + 0.1, x * 1.7 + 0.3];
    const width = contract.threadHalfWidth(x * 0.58 + 0.02, u, v);
    const open = contract.openingClearance(tile.data[texel]! / 255, tile.data[texel + 3]! / 255, tile.type, 1, width, u, v);
    most = Math.max(most, Math.abs(width - pixels[i]!), Math.abs(open - pixels[i + 1]!));
  }
  texture.dispose();
  material.dispose();
  target.dispose();
  return most;
}
