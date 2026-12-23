// One scene of the CPU simulation: the tools, the ticks, the picks and the events of a frame. It runs in the worker,
// and the unit tests drive it directly.

import { TICK_RATE, TIER_SPECS, type TierSpec } from '../contracts/quality';
import type { Settings, TierId } from '../contracts/settings';
import type { PointerHit, PointerSample, SimCommand, Vec3 } from '../contracts/simulation';
import { PRETENSION, type FabricGrid } from '../geometry/fabricGrid';
import type { RestState } from '../geometry/restState';
import { packParams, type Step, type ToolUniform } from '../sim/fabric/params';
import { pointerHit } from '../sim/fabric/pointerHit';
import { FABRIC_TOOLS, FabricTools } from '../sim/fabric/tools';
import { innerStep } from '../sim/frame';
import { pickFabric } from './fabric/pick';
import { FabricSolver } from './fabric/solver';
import { SurfaceWriter, type SurfaceArrays } from './fabric/surface';
import { CpuTearing, type TearNews } from './fabric/tearing';

/** Ticks that a new fabric runs without anchors before its shape becomes the rest shape, as on the GPU. */
const SETTLE_TICKS = 960;
/** More vertices than this caught by the NaN guard within one second raise 'unstable'. */
const UNSTABLE_LIMIT = 100;

export interface WorldFrame {
  readonly ticks: number;
  /** Real seconds since the last frame. */
  readonly seconds: number;
  readonly timeScale: number;
  readonly gravity: Vec3;
  readonly cameraForward: Vec3;
  readonly pointers: readonly PointerSample[];
  /** Inner steps of one substep, from the budget. */
  readonly iterations: number;
}

export interface WorldResult extends TearNews {
  /** The outputs are not what they were. */
  readonly changed: boolean;
  readonly hits: PointerHit[];
  readonly tornCells: number;
  readonly unstable: boolean;
}

export class CpuWorld {
  readonly fabric: FabricSolver;
  readonly tearing: CpuTearing;
  readonly grid: FabricGrid;
  private readonly spec: TierSpec;
  private readonly surface: SurfaceWriter;
  private readonly tools = new FabricTools();
  private settings: Readonly<Settings>;
  private previousInner: number;
  private refresh = true;
  private depth: number | undefined;
  private badSeen = 0;
  private sinceCheck = 0;

  constructor(private readonly state: RestState, settings: Readonly<Settings>, tier: TierId, seed: number) {
    this.spec = TIER_SPECS[tier];
    this.grid = state.grid;
    this.settings = settings;
    this.fabric = new FabricSolver(state.grid, state.field);
    this.tearing = new CpuTearing(this.fabric, state.grid, seed >>> 0);
    this.surface = new SurfaceWriter(this.fabric);
    this.previousInner = innerStep(1, this.spec.substepsPerTick, this.spec.fabricIterations);
    this.settle();
  }

  applySettings(settings: Readonly<Settings>): void {
    this.settings = settings;
  }

  command(command: SimCommand): void {
    if (command.type === 'undoTear') {
      if (!this.tearing.undo()) return;
      this.depth = this.tearing.depth;
    } else {
      // Fluid and stains come with part S7b.
      if (command.scope === 'fluid' || command.scope === 'stains') return;
      this.fabric.restore();
      this.tearing.reset();
      this.depth = 0;
    }
    this.tools.clear();
    this.refresh = true;
  }

  frame(input: WorldFrame): WorldResult {
    const { fabric, tearing, tools, settings } = this;
    const { ticks, timeScale, iterations } = input;
    tools.handle(input.pointers, input.cameraForward);
    if (input.pointers.some(({ phase, tool }) => phase === 'down' && FABRIC_TOOLS.has(tool))) tearing.beginStroke();

    const substeps = this.spec.substepsPerTick;
    const inner = ticks > 0 ? innerStep(timeScale, substeps, iterations) : this.previousInner;
    if (inner !== this.previousInner) fabric.rescale(inner / this.previousInner);
    this.previousInner = inner;
    tearing.plan(settings['fabric.type'], settings['fabric.tearStrength'], timeScale);
    const uniforms = tools.uniforms(settings, (ticks * timeScale) / TICK_RATE, ticks * substeps);
    const released = tools.freeFor(ticks * substeps * iterations * inner);
    const tear = tearing.solver();
    const params = this.params({ inner, iterations, gravity: input.gravity, released, tear }, uniforms);
    const spacingV = (this.grid.uvWorldSize[1] * PRETENSION) / this.grid.cells[1];

    const cut = tearing.prepare();
    for (let tick = 0; tick < ticks; tick++) {
      // Part S7b: the fluid moves around this loop, and pushes the fabric through fabric.push and fabric.weight.
      for (let i = 0; i < substeps * iterations; i++) fabric.step(params, uniforms, iterations);
      tearing.step(uniforms, released, spacingV);
    }

    const hits: PointerHit[] = [];
    for (const request of tools.takeRequests(Infinity)) {
      const hit = pickFabric(fabric, request.ray);
      if (request.purpose === 'hit') hits.push(pointerHit(request.pointerId, request.ray, hit, this.state.field));
      else if (request.purpose === 'cut') tearing.cut(request.stroke!, hit);
      else tools.answer(request, hit);
    }

    const news = tearing.report();
    const depth = news.depth ?? this.depth;
    this.depth = undefined;
    const changed = ticks > 0 || cut || this.refresh;
    this.refresh = false;
    return {
      changed, hits, torn: news.torn, depth, tornCells: tearing.torn, unstable: this.unstable(input.seconds),
    };
  }

  write(out: SurfaceArrays): void {
    this.surface.write(out);
  }

  private params(
    step: Pick<Step, 'inner' | 'iterations' | 'gravity'> & Partial<Step>, tools: readonly ToolUniform[],
  ): Float32Array {
    return new Float32Array(packParams(this.grid, {
      particleSpacing: this.spec.particleSpacing, stretch: this.settings['fabric.stretch'], velocityRatio: 1, ...step,
    }, tools));
  }

  private settle(): void {
    const { substepsPerTick: substeps, fabricIterations: iterations } = this.spec;
    const params = this.params({
      inner: this.previousInner, iterations, gravity: [0, -this.settings['world.gravity'], 0], settling: true,
    }, []);
    for (let i = 0; i < SETTLE_TICKS * substeps * iterations; i++) this.fabric.step(params, [], iterations);
    this.fabric.adopt();
  }

  private unstable(seconds: number): boolean {
    this.sinceCheck += seconds;
    const fresh = this.fabric.bad - this.badSeen;
    if (fresh <= UNSTABLE_LIMIT && this.sinceCheck < 1) return false;
    this.badSeen = this.fabric.bad;
    this.sinceCheck = 0;
    return fresh > UNSTABLE_LIMIT;
  }
}
