// The page of part S3 (real simulation, real stage), with a look into the passes of the fluid.

import { WebGPURenderer, type RenderTarget } from 'three/webgpu';

/** Every target that the renderer has drawn into, by the name of its texture. */
const targets = new Map<string, RenderTarget>();
let renderer: WebGPURenderer | undefined;
const setRenderTarget = WebGPURenderer.prototype.setRenderTarget;
WebGPURenderer.prototype.setRenderTarget = function (this: WebGPURenderer, ...given: Parameters<typeof setRenderTarget>) {
  const [target] = given;
  // The shadow map hands over a target of another kind, without a texture.
  if (target?.texture) targets.set(target.texture.name, target);
  renderer = this;
  return setRenderTarget.apply(this, given);
};
await import('../s3/sim');

const half = (bits: number): number => {
  const [sign, exponent, part] = [bits & 0x8000 ? -1 : 1, (bits >> 10) & 31, bits & 1023];
  if (exponent === 0) return sign * part * 2 ** -24;
  return exponent === 31 ? NaN : sign * (1 + part / 1024) * 2 ** (exponent - 15);
};

const api = {
  names: () => [...targets.keys()],
  /** What a pass wrote in the last picture, row by row from the top. */
  async read(name: string) {
    const target = targets.get(name)!;
    const { width, height } = target;
    const raw = await renderer!.readRenderTargetPixelsAsync(target, 0, 0, width, height) as Float32Array | Uint16Array;
    // The rows of a copy are padded to 256 bytes.
    const channels = target.texture.format === 1030 ? 2 : 4;
    const row = Math.ceil((width * channels * raw.BYTES_PER_ELEMENT) / 256) * 256 / raw.BYTES_PER_ELEMENT;
    const data = new Float32Array(width * height * channels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width * channels; x++) {
        const value = raw[y * row + x]!;
        data[y * width * channels + x] = raw instanceof Uint16Array ? half(value) : value;
      }
    }
    return { width, height, channels, data };
  },
};
export type PassApi = typeof api;
declare global {
  interface Window {
    passes?: PassApi;
  }
}
window.passes = api;
