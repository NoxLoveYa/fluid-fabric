import { WebGPURenderer } from 'three/webgpu';
import type { GpuContext } from '../contracts/simulation';
import type { TestHook } from '../contracts/testHook';

const OPTIONAL_FEATURES: readonly GPUFeatureName[] = ['timestamp-query', 'float32-filterable'];

/** The browser offers neither WebGPU nor WebGL2. */
export class NoGraphicsError extends Error {}

/** Uses WebGL2 when it is forced, and when the browser gives no WebGPU adapter or device. Rejects with NoGraphicsError. */
export async function createGpuContext(canvas: HTMLCanvasElement, forceWebgl2: boolean): Promise<GpuContext> {
  // No powerPreference: Chromium on Windows ignores it and logs a warning, which the checks count as an error.
  const adapter = forceWebgl2 ? null : ((await navigator.gpu?.requestAdapter()) ?? null);
  // A browser can offer an adapter and then refuse the device. WebGL2 still works there.
  const device = adapter && (await adapter.requestDevice({
    requiredFeatures: OPTIONAL_FEATURES.filter((feature) => adapter.features.has(feature)),
  }).catch((error: unknown) => {
    console.warn(error);
    return null;
  }));
  if (!device) {
    if (!document.createElement('canvas').getContext('webgl2')) throw new NoGraphicsError('No WebGPU and no WebGL2');
    const renderer = new WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
    await renderer.init();
    return { backend: 'webgl2', renderer, device: null };
  }
  const renderer = new WebGPURenderer({ canvas, antialias: true, device });
  await renderer.init();
  return { backend: 'webgpu', renderer, device };
}

export function describeAdapter({ device, renderer }: GpuContext): TestHook['adapter'] {
  if (device) {
    const { vendor, architecture, isFallbackAdapter } = device.adapterInfo;
    return { vendor, architecture, isFallback: isFallbackAdapter };
  }
  const gl = renderer.getContext() as unknown as WebGL2RenderingContext;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const vendor = String(gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR));
  return { vendor, architecture: name, isFallback: /swiftshader|llvmpipe|basic render/i.test(name) };
}

/** Resolves when the GPU has finished everything that was submitted before the call. */
export async function gpuFinished({ device, renderer }: GpuContext): Promise<void> {
  if (device) await device.queue.onSubmittedWorkDone();
  else (renderer.getContext() as unknown as WebGL2RenderingContext).finish();
}
