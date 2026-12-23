// A CPU scene on a built-in object, and the pointer moves that the checks make in it.

import { TIER_SPECS } from '../../../src/contracts/quality';
import { defaultSettings, type Settings } from '../../../src/contracts/settings';
import type { PointerPhase, PointerSample, SimTool, Vec3 } from '../../../src/contracts/simulation';
import { buildDistanceField, sampleField } from '../../../src/geometry/distanceField';
import { buildFabricGrid } from '../../../src/geometry/fabricGrid';
import type { RestState } from '../../../src/geometry/restState';
import { pickFabric } from '../../../src/simCpu/fabric/pick';
import { CpuWorld, type WorldFrame, type WorldResult } from '../../../src/simCpu/world';
import { meshOf, type ObjectName } from '../s1/meshes';

const built = new Map<ObjectName, Promise<RestState>>();

export function restStateOf(name: ObjectName): Promise<RestState> {
  const state = built.get(name) ?? meshOf(name).then((mesh) => {
    const spec = TIER_SPECS.lite;
    const field = buildDistanceField(mesh, spec.sdfResolution);
    const cells = mesh.topology.kind === 'tube' ? spec.tubeGrid : spec.sleeveGrid;
    return { field, grid: buildFabricGrid(mesh, field, cells), milliseconds: { field: 0, grid: 0 } };
  });
  built.set(name, state);
  return state;
}

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

export class Scene {
  readonly settings: Settings;
  last!: WorldResult;
  /** The particle budget, when a check lowers it. */
  budget: number | undefined;
  private forward: Vec3 = [0, 0, -1];

  private constructor(readonly world: CpuWorld, private readonly state: RestState, settings: Settings) {
    this.settings = settings;
  }

  static async of(name: ObjectName, patch: Partial<Settings> = {}): Promise<Scene> {
    const state = await restStateOf(name);
    const settings = { ...defaultSettings(), ...patch };
    return new Scene(new CpuWorld(state, settings, 'lite', 1), state, settings);
  }

  /** Frames of 1/60 s, two ticks each. The samples go with the first one. */
  run(frames: number, pointers: readonly PointerSample[] = [], patch: Partial<WorldFrame> = {}): WorldResult {
    for (let i = 0; i < frames; i++) {
      this.last = this.world.frame({
        ticks: 2, seconds: 1 / 60, timeScale: 1, gravity: [0, -this.settings['world.gravity'], 0],
        cameraForward: this.forward, pointers: i === 0 ? pointers : [], iterations: 1, maxParticles: this.budget, ...patch,
      });
    }
    return this.last;
  }

  /** Holds the pour tool on the place, seen from the front, and runs one frame. */
  pour(at: Vec3): void {
    this.run(1, [this.sample('pour', 'down', at, [0, 0, -1])]);
  }

  stopPour(): void {
    this.run(1, [this.sample('pour', 'up', [0, 0, 0], [0, 0, -1])]);
  }

  /** vec4 per live particle: centre, radius. */
  particles(): Float32Array {
    const { output } = this.world.fluid;
    return output.arrays.particlePosition.subarray(0, output.count * 4);
  }

  /** The smallest distance of a particle to the object. */
  deepestParticle(): number {
    const p = this.particles();
    let least = Infinity;
    for (let i = 0; i < p.length; i += 4) least = Math.min(least, sampleField(this.state.field, p[i]!, p[i + 1]!, p[i + 2]!));
    return least;
  }

  /** The vertex that is farthest from the object, where the fabric spans a gap and can give way inward. */
  loosestVertex(): { vertex: number; normal: Vec3 } {
    let [vertex, farthest] = [0, 0];
    for (let v = 0; v < this.world.fabric.count; v++) {
      const distance = this.distanceToObject(v);
      if (distance > farthest) [vertex, farthest] = [v, distance];
    }
    return { vertex, normal: this.world.fabric.homeNormal(vertex) };
  }

  vertex(v: number): Vec3 {
    const p = this.world.fabric.position;
    return [p[v * 4]!, p[v * 4 + 1]!, p[v * 4 + 2]!];
  }

  home(v: number): Vec3 {
    const a = this.world.fabric.anchor;
    return [a[v * 4]!, a[v * 4 + 1]!, a[v * 4 + 2]!];
  }

  /** A vertex that a ray from outside reaches first, the nth of them in the order of the grid. */
  openVertex(nth = 0): { vertex: number; normal: Vec3; side: Vec3 } {
    const fabric = this.world.fabric;
    let found = 0;
    for (let k = 0; k < fabric.count; k++) {
      const vertex = (k * 131 + 517) % fabric.count;
      const normal = fabric.homeNormal(vertex);
      const hit = pickFabric(fabric, { origin: add(this.home(vertex), normal, 3), direction: add([0, 0, 0], normal, -1), atRest: true });
      if (!hit || hit.vertex !== vertex || this.clearAlong(this.home(vertex), normal) < 1) continue;
      // Across the pull, and along the cloth, so that a short stroke stays on the same strand.
      const next = (vertex + fabric.columns) % fabric.count;
      const along = add(this.home(next), this.home(vertex), -1);
      const out = along[0] * normal[0] + along[1] * normal[1] + along[2] * normal[2];
      const flat = add(along, normal, -out);
      const side = add([0, 0, 0], flat, 1 / Math.hypot(...flat));
      // Nothing else in the way a little to both sides either.
      const clear = [-0.1, 0.1].every((offset) => {
        const origin = add(add(this.home(vertex), side, offset), normal, 3);
        const near = pickFabric(fabric, { origin, direction: add([0, 0, 0], normal, -1), atRest: true });
        return near !== null && Math.abs(near.distance - 3) < 0.1;
      });
      if (!clear || found++ < nth) continue;
      return { vertex, normal, side };
    }
    throw new Error('no open vertex');
  }

  /** How far a way out from a place stays clear of the object, up to 1.2. */
  private clearAlong(from: Vec3, direction: Vec3): number {
    for (let t = 0.05; t < 1.2; t += 0.05) if (sampleField(this.state.field, ...add(from, direction, t)) < 0) return t;
    return 1.2;
  }

  sample(tool: SimTool, phase: PointerPhase, at: Vec3, direction: Vec3, pointerId = 1): PointerSample {
    return { pointerId, tool, phase, pressure: 1, origin: add(at, direction, -3), direction };
  }

  /** Presses the grab tool on the vertex and pulls it out along its normal. */
  grab(target: { vertex: number; normal: Vec3; side: Vec3 }, distance: number, frames: number): WorldResult {
    const { vertex, normal, side } = target;
    const inward = add([0, 0, 0], normal, -1);
    const at = this.vertex(vertex);
    this.forward = inward;
    // The down faces the fabric; the drag plane then has to hold the pull, so the camera looks across it.
    this.forward = side;
    const down = this.sample('grab', 'down', at, inward);
    this.run(1, [down]);
    const steps = Math.min(30, frames);
    for (let i = 1; i <= steps; i++) {
      this.run(1, [this.sample('grab', 'move', add(at, normal, (distance * i) / steps), side)]);
    }
    return this.run(frames - steps + 1);
  }

  release(pointerId = 1): void {
    this.run(1, [this.sample('grab', 'up', [0, 0, 0], [0, 0, -1], pointerId)]);
  }

  farthestFromHome(): number {
    let most = 0;
    for (let v = 0; v < this.world.fabric.count; v++) {
      const [a, b] = [this.vertex(v), this.home(v)];
      most = Math.max(most, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    return most;
  }

  finite(): boolean {
    return this.world.fabric.position.every(Number.isFinite);
  }

  distanceToObject(v: number): number {
    return sampleField(this.state.field, ...this.vertex(v));
  }
}
