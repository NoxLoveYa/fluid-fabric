// The Params uniform of shaders/params.wgsl, and the physical constants of the solver.

import { HALF_EXTENT } from '../../geometry/distanceField';
import type { FabricGrid } from '../../geometry/fabricGrid';
import { FABRIC_OFFSET, PRETENSION } from '../../geometry/fabricGrid';
import type { Vec3 } from '../../contracts/simulation';

export const PARAMS_BYTES = 8 * 16 + 4 * 64;
export const MAX_TOOLS = 4;
export const TOOL_KIND = { grab: 1, poke: 2, blow: 3 } as const;

/** One held tool, as the integrate kernel sees it. */
export interface ToolUniform {
  readonly kind: keyof typeof TOOL_KIND;
  /** grab: target of the grabbed vertex; poke: centre of the ball; blow: origin of the air. */
  readonly centre: Vec3;
  /** grab: how far around the pinched vertex the fabric follows, on the rest shape. */
  readonly radius: number;
  /** blow: direction and acceleration. poke: direction of the push. */
  readonly vector: Vec3;
  readonly strength: number;
  /** grab: the grabbed vertex. */
  readonly vertex: number;
  /** grab: the outward normal where the fabric was picked, and how blunt the tip of the tent is. */
  readonly normal?: Vec3;
  readonly tip?: number;
  /** grab: the way to the camera, so that a rip starts where it can be seen. */
  readonly eye?: Vec3;
}

/** Structural compliance over dt squared, at the inner step that it was tuned at. */
const TUNED_STEP = 1 / 720;
const DAMPING = 3;
const ANCHOR_FREQUENCY = 10;
/** How firmly the fabric around a pinched point is guided into the shape of a tent, as a spring like the anchor. */
const GUIDE_FREQUENCY = 400;
/** Damping while a new fabric settles into its shape, without anchors. More than this, and slow waves creep instead of settling. */
const SETTLE_DAMPING = 2;
/** Longest move of one substep in particle spacings, so that contact of part S4 is found before a crossing. */
const SPEED_CLAMP = 1.2;

export interface Step {
  /** Seconds of one inner step, of which a tick has substeps times iterations. */
  readonly inner: number;
  readonly iterations: number;
  readonly particleSpacing: number;
  readonly gravity: Vec3;
  /** 0 to 1, from the fabric.stretch setting. */
  readonly stretch: number;
  /** The last inner step over this one; `rescale` keeps the velocity with it. */
  readonly velocityRatio: number;
  readonly settling?: boolean;
  /** Seconds that no tool has held the fabric. */
  readonly released?: number;
  /** What tearing does to the solver (tearing/tearing.ts). */
  readonly tear?: { readonly curl: number; readonly shrink: number; readonly draw?: number };
}

export function writeParams(
  device: GPUDevice, buffer: GPUBuffer, grid: ParamsGrid, step: Step, tools: readonly ToolUniform[],
): void {
  device.queue.writeBuffer(buffer, 0, packParams(grid, step, tools));
}

type ParamsGrid = Pick<FabricGrid, 'cells' | 'rows' | 'closedV' | 'uvWorldSize'>;

/** A direction in one word, as unpack4x8snorm reads it. */
function snorm8([x, y, z]: Vec3): number {
  const byte = (v: number) => Math.round(Math.min(1, Math.max(-1, v)) * 127) & 255;
  return (byte(x) | (byte(y) << 8) | (byte(z) << 16)) >>> 0;
}

/** The bytes of the Params uniform. The CPU solver of src/simCpu reads its constants from them too. */
export function packParams(grid: ParamsGrid, step: Step, tools: readonly ToolUniform[]): ArrayBuffer {
  const data = new ArrayBuffer(PARAMS_BYTES);
  const floats = new Float32Array(data);
  const words = new Uint32Array(data);
  const dt = step.inner;
  const squared = dt * dt;
  const anchor = step.settling ? 0 : ANCHOR_FREQUENCY ** 2 * squared;
  const alpha = ((0.5 + 2 * step.stretch) * TUNED_STEP ** 2) / squared;

  words.set([grid.cells[0], grid.rows, grid.closedV ? 1 : 0, grid.cells[1]], 0);
  floats.set([...step.gravity.map((g) => g * squared), Math.exp(-(step.settling ? SETTLE_DAMPING : DAMPING) * dt)], 4);
  floats.set([(SPEED_CLAMP * step.particleSpacing) / step.iterations, anchor / (1 + anchor), FABRIC_OFFSET, step.velocityRatio], 8);
  floats.set([alpha, 2 * alpha, 30 * alpha, dt], 12);
  floats.set([-HALF_EXTENT, -HALF_EXTENT, -HALF_EXTENT, 2 * HALF_EXTENT], 16);
  words.set([tools.length, step.iterations], 20);
  const guide = GUIDE_FREQUENCY ** 2 * squared;
  floats.set([(grid.uvWorldSize[1] * PRETENSION) / grid.cells[1], step.released ?? 0, guide / (1 + guide)], 24);
  const { curl, shrink, draw = 0 } = step.tear ?? { curl: 0, shrink: 0 };
  floats.set([curl * squared, shrink, draw], 28);
  tools.forEach((tool, i) => {
    const at = 32 + i * 16;
    floats.set([...tool.centre, tool.radius], at);
    floats.set([...tool.vector, tool.strength], at + 4);
    words.set([TOOL_KIND[tool.kind], tool.vertex, snorm8(tool.eye ?? [0, 0, 0])], at + 8);
    floats.set([...(tool.normal ?? [0, 0, 0]), tool.tip ?? 0], at + 12);
  });
  return data;
}
