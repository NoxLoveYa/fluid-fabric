// One scene of the CPU simulation: fabric and fluid, the tools, the ticks, the picks and the events of a frame. It runs
// in the worker, and the unit tests drive it directly.

import { TICK_RATE, TIER_SPECS, type TierSpec } from '../contracts/quality';
import type { Settings, TierId } from '../contracts/settings';
import type { PointerHit, PointerSample, SimCommand, Simulation, Vec3 } from '../contracts/simulation';
import { PRETENSION, type FabricGrid } from '../geometry/fabricGrid';
import type { RestState } from '../geometry/restState';
import { packParams, type Step, type ToolUniform } from '../sim/fabric/params';
import { pointerHit } from '../sim/fabric/pointerHit';
import { FABRIC_TOOLS, FabricTools } from '../sim/fabric/tools';
import { substepSeconds } from '../sim/fluid/params';
import { innerStep } from '../sim/frame';
import { pickFabric } from './fabric/pick';
import { FabricSolver } from './fabric/solver';
import { SurfaceWriter, type SurfaceArrays } from './fabric/surface';
import { FabricContact } from './coupling/fabric';
import type { MapArrays } from './coupling/maps/write';
import { Traces } from './coupling/traces';
import { CpuTearing, type TearNews } from './fabric/tearing';
import type { FluidArrays } from './fluid/output';
import { CpuFluid } from './fluid/solver';

/** Ticks that a new fabric runs without anchors before its shape becomes the rest shape, as on the GPU. */
const SETTLE_TICKS = 960;
/** More vertices and particles than this caught by the NaN guards within one second raise 'unstable'. */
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
  /** The most particles that may live, from the budget. The tier's number when absent. */
  readonly maxParticles?: number;
  /** Live particles beyond this many go, the oldest first. The worker sets it from its own frame times. */
  readonly keep?: number;
}

export interface WorldResult extends TearNews {
  /** The outputs are not what they were. */
  readonly changed: boolean;
  readonly hits: PointerHit[];
  readonly tornCells: number;
  readonly unstable: boolean;
  readonly liveParticles: number;
  readonly nozzle: Simulation['nozzle'];
}

export class CpuWorld {
  readonly fabric: FabricSolver;
  readonly tearing: CpuTearing;
  readonly fluid: CpuFluid;
  readonly grid: FabricGrid;
  private readonly spec: TierSpec;
  private readonly surface: SurfaceWriter;
  private readonly tools = new FabricTools();
  private readonly contact: FabricContact;
  readonly traces: Traces;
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
    this.fluid = new CpuFluid(state.field, tier, seed >>> 0);
    this.contact = new FabricContact(this.fabric, state.grid, this.spec);
    this.traces = new Traces(this.fabric, state.grid, state.field, this.spec);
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
      if (command.scope === 'all' || command.scope === 'stains') {
        this.traces.clear();
        this.refresh = true;
      }
      if (command.scope === 'stains') return;
      if (command.scope !== 'fabric') {
        this.fluid.clear();
        this.refresh = true;
        if (command.scope === 'fluid') return;
      }
      this.fabric.restore();
      this.tearing.reset();
      this.depth = 0;
    }
    this.tools.clear();
    this.refresh = true;
  }

  frame(input: WorldFrame): WorldResult {
    const { fabric, tearing, fluid, contact, traces, tools, settings } = this;
    const { ticks, timeScale, iterations } = input;
    tools.handle(input.pointers, input.cameraForward);
    fluid.handle(input.pointers);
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
    fluid.setBudget(input.maxParticles ?? this.spec.maxParticles);
    if (ticks > 0 && input.keep !== undefined) fluid.keep(input.keep);
    const dt = substepSeconds(timeScale, substeps);
    fluid.plan(settings, input.gravity, dt, ticks * substeps, input.seconds);
    contact.plan(settings, dt, inner);
    traces.plan(settings, input.gravity, timeScale);
    const wipe = fluid.brush(settings['tool.radius'], ticks);
    const blow = uniforms.find((tool) => tool.kind === 'blow') ?? null;
    for (let tick = 0; tick < ticks; tick++) {
      if (wipe) fluid.erase(wipe);
      for (let substep = 0; substep < substeps; substep++) {
        const wet = fluid.active;
        // The particles move around the fabric, and push it through fabric.push and fabric.weight.
        if (wet) fluid.begin(blow, contact);
        for (let i = 0; i < iterations; i++) fabric.step(params, uniforms, iterations);
        if (wet) fluid.solve(contact);
      }
      tearing.step(uniforms, released, spacingV);
      traces.tick(fluid.active ? fluid.particles : null, contact, wipe);
    }
    if (ticks > 0 || cut) traces.settle();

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
    const changed = ticks > 0 || cut || this.refresh || traces.pending;
    this.refresh = false;
    return {
      changed, hits, torn: news.torn, depth, tornCells: tearing.torn, unstable: this.unstable(input.seconds),
      liveParticles: fluid.output.count, nozzle: fluid.nozzle,
    };
  }

  /** Returns which map was written (coupling/maps/write.ts), or 0. */
  write(out: SurfaceArrays & FluidArrays & MapArrays): number {
    this.surface.write(out);
    this.fluid.output.write(out);
    return this.traces.write(out);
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
    const bad = this.fabric.bad + this.fluid.bad;
    const fresh = bad - this.badSeen;
    if (fresh <= UNSTABLE_LIMIT && this.sinceCheck < 1) return false;
    this.badSeen = bad;
    this.sinceCheck = 0;
    return fresh > UNSTABLE_LIMIT;
  }
}
