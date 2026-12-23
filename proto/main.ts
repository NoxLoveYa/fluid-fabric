// Start-up of the prototype page and the hook that the gate checks drive it through.

import { shapePoints, type Shape } from './block';
import { TIERS, type SceneConfig } from './config';
import { requestGpu } from './gpu/device';
import type { FrameTime } from './gpu/timing';
import type { Camera } from './render/camera';
import { createRenderer } from './render/renderer';
import type { ScriptName } from './script';
import { Simulation } from './sim/simulation';

export type ProtoHook = Awaited<ReturnType<typeof createHook>>;

declare global {
  interface Window {
    __proto?: ProtoHook;
    __protoError?: string;
  }
}

const VIEW: Camera = { eye: [0.7, 0.9, 2.9], target: [0, 0, 0], fov: 40 };

async function createHook(canvas: HTMLCanvasElement) {
  const gpu = await requestGpu();
  const renderer = await createRenderer(gpu.device, canvas);
  let current: Simulation | null = null;
  const sim = () => {
    if (!current) throw new Error('call setup first');
    return current;
  };

  return {
    adapter: { name: gpu.adapterName, isFallback: gpu.isFallback },
    errors: gpu.errors,

    async setup(config: SceneConfig): Promise<void> {
      current?.destroy();
      current = await Simulation.create(gpu.device, config);
    },
    script(name: ScriptName, emitLimit?: number): void {
      sim().setScript(name, emitLimit);
    },
    /** Advances whole 60 Hz frames of two ticks each. */
    async advance(frames: number): Promise<void> {
      for (let i = 0; i < frames; i++) {
        sim().step();
        if (i % 8 === 7) await gpu.device.queue.onSubmittedWorkDone();
      }
      await gpu.device.queue.onSubmittedWorkDone();
    },
    timedFrames(count: number): Promise<FrameTime[]> {
      return sim().timedFrames(count);
    },
    spawn(...shapes: Shape[]): number {
      const spacing = TIERS[sim().config.tier].particleSpacing;
      const points = shapes.flatMap((shape) => shapePoints(shape, spacing));
      sim().spawn(points);
      return points.length;
    },
    resetFluid(): void {
      sim().resetFluid();
    },
    emitted(): number {
      return sim().emitted;
    },
    particles() {
      return sim().readParticles();
    },
    springs() {
      return sim().readSprings();
    },
    fabric() {
      return sim().readFabric();
    },
    neighbourUse() {
      return sim().readNeighbourUse();
    },
    guards() {
      return sim().readGuards();
    },
    async capture(camera: Camera = VIEW): Promise<void> {
      renderer.render(sim(), camera);
      await gpu.device.queue.onSubmittedWorkDone();
    },
    /** Filtered fluid depth of the last picture inside a rectangle, row by row. Empty pixels are 1e6. */
    async fluidDepth(x: number, y: number, width: number, height: number): Promise<Float32Array> {
      const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
      const staging = gpu.device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const encoder = gpu.device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: renderer.fluidDepth, origin: [x, y] }, { buffer: staging, bytesPerRow }, [width, height]);
      gpu.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const all = new Float32Array(staging.getMappedRange());
      const out = new Float32Array(width * height);
      for (let row = 0; row < height; row++) out.set(all.subarray((row * bytesPerRow) / 4, (row * bytesPerRow) / 4 + width), row * width);
      staging.destroy();
      return out;
    },
  };
}

const canvas = document.querySelector('canvas')!;
canvas.width = window.innerWidth;
canvas.height = window.innerHeight;

createHook(canvas).then(
  async (hook) => {
    window.__proto = hook;
    // Opened by hand: run the drag script and draw every frame.
    if (new URLSearchParams(location.search).has('test')) return;
    await hook.setup({ tier: 'high', scene: 'knot', fabric: 'fishnet', netSize: 0.085 });
    hook.script('drag');
    const frame = () => {
      void hook.advance(1).then(() => hook.capture()).then(() => requestAnimationFrame(frame));
    };
    frame();
  },
  (error: unknown) => {
    window.__protoError = error instanceof Error ? error.message : String(error);
    document.body.textContent = window.__protoError;
  },
);
