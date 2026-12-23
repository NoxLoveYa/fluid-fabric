// The page of part F3 with the real stage and hand-made fluid, plus the time of every single pass.

import { GPUTimer, WebGPURenderer, type Camera, type Object3D } from 'three/webgpu';

export interface PassTimes {
  /** GPU time from the first pass to the last, one entry per frame. */
  readonly frames: number[];
  /** The same for each pass, in the order of the frame. A pass that draws another one inside does not count its time. */
  readonly passes: Record<string, number[]>;
}
declare global {
  interface Window {
    /** Renders this many frames. */
    passTimes?: (frames: number) => Promise<PassTimes>;
  }
}

type Render = (this: WebGPURenderer, scene: Object3D, camera: Camera) => unknown;
interface Entry {
  readonly name: string;
  readonly time: Promise<{ readonly delta: number } | null>;
  readonly inside: Entry[];
}
let recording: Entry[] | null = null;
let open: Entry[] | null = null;

const original = (WebGPURenderer.prototype as unknown as { render: Render }).render;
(WebGPURenderer.prototype as unknown as { render: Render }).render = function render(scene, camera) {
  if (!recording) return original.call(this, scene, camera);
  const target = this.getRenderTarget();
  const parent = open;
  const inside: Entry[] = [];
  const timer = new GPUTimer(this);
  timer.begin();
  open = inside;
  try {
    return original.call(this, scene, camera);
  } finally {
    open = parent;
    const name = target ? target.texture?.name || 'shadow' : 'screen';
    (parent ?? recording).push({ name, inside, time: timer.end() as Entry['time'] });
  }
};

await import('../f3/harness');

window.passTimes = async (frames) => {
  const result: PassTimes = { frames: [], passes: {} };
  const waiting: { readonly entries: Entry[]; readonly whole: Promise<number[]> }[] = [];
  for (let i = 0; i < frames; i++) {
    const entries: Entry[] = [];
    recording = entries;
    const whole = window.fluidChecks!.frameTimes(1);
    recording = null;
    waiting.push({ entries, whole });
    if (i % 8 === 7) await whole;
  }
  const add = (name: string, value: number) => (result.passes[name] ??= []).push(value);
  for (const { entries, whole } of waiting) {
    result.frames.push(...(await whole));
    const seen: Record<string, number> = {};
    const visit = async ({ name, time, inside }: Entry): Promise<number> => {
      const own = (await time)?.delta ?? 0;
      let nested = 0;
      for (const each of inside) nested += await visit(each);
      seen[name] = (seen[name] ?? 0) + Math.max(0, own - nested);
      return own;
    };
    for (const entry of entries) await visit(entry);
    for (const [name, value] of Object.entries(seen)) add(name, value);
  }
  return result;
};
