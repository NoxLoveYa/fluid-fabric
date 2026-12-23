# Simulation contracts

The interface between the simulation and its users. The rules, settings, tiers and the other interfaces are in [CONTRACTS.md](CONTRACTS.md).

## Simulation

```ts
// file: src/contracts/simulation.ts
import type {
  BufferAttribute, Data3DTexture, ExternalTexture, IndirectStorageBufferAttribute, Texture, WebGPURenderer,
} from 'three/webgpu';
import type { ObjectMeshData } from './geometry';
import type { FluidId, SettingKey, Settings, TierId } from './settings';

export type Vec3 = readonly [number, number, number];

/** Created by src/app/gpuContext.ts. `device` is null when the backend is webgl2. */
export interface GpuContext {
  readonly backend: 'webgpu' | 'webgl2';
  readonly renderer: WebGPURenderer;
  readonly device: GPUDevice | null;
}

// ---------- input ----------

export type SimTool = 'pour' | 'grab' | 'poke' | 'cut' | 'blow' | 'wipe';

/** 'hover' performs no action. It only asks for a 'pointerHit' event. */
export type PointerPhase = 'hover' | 'down' | 'move' | 'up' | 'cancel';

export interface PointerSample {
  readonly pointerId: number;
  readonly tool: SimTool;
  readonly phase: PointerPhase;
  /** World-space ray through the pointer. `direction` has length 1. */
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** 0 to 1. A mouse sends 1. */
  readonly pressure: number;
}

export interface FrameInput {
  /** Real time since the last call. The simulation clamps it to 0.05. */
  readonly deltaSeconds: number;
  /** 0 pauses. Otherwise 0.1 to 1. */
  readonly timeScale: number;
  /** World-space acceleration, after the tilt was applied. */
  readonly gravity: Vec3;
  readonly cameraForward: Vec3;
  /** In time order. A held pointer sends one 'move' sample every frame, even when it is still. */
  readonly pointers: readonly PointerSample[];
}

export type SimCommand =
  | { readonly type: 'reset'; readonly scope: 'all' | 'fluid' | 'fabric' | 'stains' }
  | { readonly type: 'undoTear' };

/** Limits that change without a rebuild. The quality controller uses them. */
export interface SimBudget {
  readonly maxLiveParticles: number;
  readonly fabricIterations: number;
}

// ---------- output ----------

export interface FabricOutputs {
  /** Cells around (u) and along (v). */
  readonly cells: readonly [number, number];
  /** True when the v axis also closes on itself (the knot). */
  readonly closedV: boolean;
  /** Mean rest length in world units of one full trip along u and along v. */
  readonly uvWorldSize: readonly [number, number];
  /** Render vertices: (cells[0] + 1) * (cells[1] + 1). Seam vertices are duplicated. */
  readonly vertexCount: number;
  /** Uint32, two triangles per cell, static, front faces point away from the object. */
  readonly index: BufferAttribute;
  /** vec2, static, 0 to 1 on both axes. The uv of every fabric map. */
  readonly gridUv: BufferAttribute;
  /** vec4: position, and stretched area divided by rest area. */
  readonly position: BufferAttribute;
  /** vec4: unit outward normal, and damage from 0 to 1. */
  readonly normal: BufferAttribute;
  /** vec4: unit tangent along +u, and free-edge curl from 0 to 1. */
  readonly tangent: BufferAttribute;
  /** vec4: strain along u, strain along v, shear angle in radians, 0. */
  readonly strain: BufferAttribute;
  /** One texel per cell, RGBA8, linear filter. R: 1 alive, 0 torn away. G: damage. B, A: 0. */
  readonly cellMap: Texture;
  /** RGBA16F. Premultiplied pigment that is soaked into the fibres; A is the pigment amount, 0 to 1. */
  readonly stainMap: Texture;
  /** RGBA16F. Premultiplied colour of the wet film on top; A is the film thickness in world units. */
  readonly filmMap: Texture;
  /** RG16F. R: moisture in the fibres, 0 to 1. G: gloss of the wet film, 0 to 1. */
  readonly moistureMap: Texture;
}

/** Instanced data. When `drawArgs` is null, draw `count` instances instead. */
export interface InstancedOutputs {
  readonly maxCount: number;
  /** Always valid without drawArgs. With drawArgs it is only an estimate that lags a few frames. */
  readonly count: number;
  /** Five Uint32 for an indexed quad: 6, live instances, 0, 0, 0. */
  readonly drawArgs: IndirectStorageBufferAttribute | null;
}

export interface ParticleOutputs extends InstancedOutputs {
  /** vec4 per instance: centre, radius. Live particles come first. */
  readonly position: BufferAttribute;
  /** vec4 per instance: unit axis, and axis ratio. Above 1 is a rod along the axis, below 1 is a disc across it. */
  readonly axis: BufferAttribute;
  /** vec4 per instance: velocity, and the index into FLUID_IDS as a float. */
  readonly velocity: BufferAttribute;
}

/** Capsules between two points. */
export interface SegmentOutputs extends InstancedOutputs {
  /** vec4 per instance: first end, radius. */
  readonly a: BufferAttribute;
  /** vec4 per instance: second end, and a tag that each use defines below. */
  readonly b: BufferAttribute;
}

export interface ObjectFilmOutputs {
  /** RGBA8 volume. Premultiplied pigment and wetness on the object surface; A is the amount, 0 to 1. */
  readonly map: Data3DTexture | ExternalTexture;
  /** The volume covers this cube: from -halfExtent to +halfExtent on each axis. */
  readonly halfExtent: number;
}

export interface SimOutputs {
  /** Increases whenever any object below is replaced. The renderer then rebinds everything. */
  readonly generation: number;
  readonly tier: TierId;
  readonly fabric: FabricOutputs;
  readonly fluid: ParticleOutputs;
  /** Stretched fluid strings. The tag of `b` is the index into FLUID_IDS. */
  readonly strings: SegmentOutputs;
  /** Loose threads at torn edges. The tag of `b` is the opacity. */
  readonly threads: SegmentOutputs;
  readonly objectFilm: ObjectFilmOutputs;
}

// ---------- events, statistics, readback ----------

export interface PointerHit {
  readonly pointerId: number;
  readonly target: 'fabric' | 'object' | 'none';
  readonly position: Vec3;
  readonly normal: Vec3;
}

export interface SimGpuMs {
  readonly total: number;
  readonly fabric: number;
  readonly fluid: number;
  readonly coupling: number;
  readonly maps: number;
  readonly output: number;
}

export interface SimStats {
  readonly liveParticles: number;
  readonly tornCells: number;
  readonly ticksLastFrame: number;
  /** Milliseconds for one tick, or null when timestamps are not available. */
  readonly gpuMsPerTick: SimGpuMs | null;
}

export type SimErrorCode = 'device-lost' | 'out-of-memory' | 'shader' | 'unstable';
export interface SimError {
  readonly code: SimErrorCode;
  readonly message: string;
  /** True when the app must create the simulation again. */
  readonly fatal: boolean;
}

export interface SimEvents {
  /** Arrives one to three frames after the sample. */
  pointerHit: PointerHit;
  tear: { readonly cells: number; readonly position: Vec3 };
  /** How many tear strokes can be undone, 0 to 8. */
  undoDepth: number;
  /** About four times per second. */
  stats: SimStats;
  outputsChanged: SimOutputs;
  error: SimError;
}

/**
 * All results are tightly packed. For tests and tools, never for a frame. Maps with 8 bits per channel ('fabric.cellMap'
 * and 'objectFilm') come back as 0 to 1, and the 'fluid.*' sources hold the live particles only.
 */
export type ReadbackSource =
  | 'fabric.position' | 'fabric.normal' | 'fabric.strain' | 'fabric.cellMap'
  | 'fabric.stainMap' | 'fabric.filmMap' | 'fabric.moistureMap'
  | 'fluid.position' | 'fluid.axis' | 'fluid.velocity'
  /** vec4 per live particle: fabric side (-1 inside, 0 not near, 1 outside), on fabric, on object, mass share. */
  | 'fluid.contact'
  | 'objectFilm';

// ---------- the simulation ----------

export interface SimCapabilities {
  readonly tools: ReadonlySet<SimTool>;
  readonly tearing: boolean;
  readonly undoTear: boolean;
  readonly strings: boolean;
  readonly looseThreads: boolean;
}

export interface SimulationOptions {
  readonly context: GpuContext;
  readonly object: ObjectMeshData;
  readonly settings: Readonly<Settings>;
  readonly tier: TierId;
  readonly seed: number;
}

export interface Simulation {
  readonly kind: 'gpu' | 'cpu' | 'stub';
  readonly capabilities: SimCapabilities;
  readonly outputs: SimOutputs;
  readonly stats: SimStats;
  /** Position of the pour nozzle, or null when nothing is being poured. */
  readonly nozzle: { readonly position: Vec3; readonly fluid: FluidId } | null;

  /** Call with the full settings and the keys that changed. Cheap, and safe every frame. */
  applySettings(settings: Readonly<Settings>, changed: ReadonlySet<SettingKey>): void;
  setBudget(budget: SimBudget): void;
  dispatch(command: SimCommand): void;
  /** Encodes and submits all simulation work of this frame. Call once per frame, before rendering. */
  step(input: FrameInput): void;
  /** Swaps the object, keeps the tier, clears fluid, stains and tears. */
  loadObject(object: ObjectMeshData): Promise<void>;
  on<K extends keyof SimEvents>(event: K, listener: (payload: SimEvents[K]) => void): () => void;
  readback(source: ReadbackSource): Promise<Float32Array>;
  dispose(): void;
}

export type SimulationFactory = (options: SimulationOptions) => Promise<Simulation>;
```

### Buffer and texture rules

| Rule | Reason |
|---|---|
| The simulation creates and owns everything in `SimOutputs`; the renderer only reads it. | There is one writer for each resource. |
| On WebGPU, per-vertex and per-instance data are three.js `StorageBufferAttribute` or `StorageInstancedBufferAttribute` objects, and maps are `ExternalTexture` objects around a `GPUTexture`. On the stub and the CPU fallback they are ordinary attributes and `DataTexture` objects with `needsUpdate`. | The renderer code is the same for both. |
| The renderer binds attributes with `geometry.setAttribute(name, attribute)` and reads them with TSL `attribute(name, 'vec4')`. It does not use `storage()`. | This works on both backends. |
| Set `frustumCulled = false` on every mesh that uses these buffers. | Three.js cannot see bounds that are written on the GPU. |
| `position`, `normal`, `tangent` and `strain` have four components. Do not call `computeVertexNormals` or `computeBoundingSphere`. | The CPU copies are stale. |
| Textures have their wrap modes and filters set by the simulation: u repeats, and v repeats only when `closedV` is true. | The seam stays invisible. |
| `step` submits its own command buffer before `renderer.render` submits. | Queue order then guarantees that the renderer sees finished data. |

### What each setting reaches

`applySettings` receives every key; an implementation ignores keys whose `consumer` is `'render'` or `'app'`. The app shell turns `world.gravity`, `world.tiltX`, `world.tiltZ` and `world.timeScale` into `FrameInput.gravity` and `FrameInput.timeScale`. The app shell also handles `object.kind` through `loadObject` and `quality.tier` by creating a new simulation.

### Tool behaviour

| Tool | While held |
|---|---|
| `pour` | The simulation finds a nozzle position on the pointer ray from which a vertical drop meets the object at about `pour.height`, and emits `pour.fluid` there. |
| `grab` | `down` picks the front fabric point. The point then follows the pointer on the plane through the picked point that faces `cameraForward`. |
| `poke` | A ball of `tool.radius` pushes in along the pointer ray. |
| `cut` | Breaks every front-layer fabric edge that crosses the surface swept between two samples. |
| `blow` | A cone of air along the ray pushes fluid and fabric. |
| `wipe` | Removes particles, film and moisture under the brush and fades the stain. |

Every `down` of `grab` or `cut` opens one undo step. A step that tore nothing is dropped. Tilt and orbit are not simulation tools; they belong to the app shell.

## Stub simulation

`src/stub/index.ts` exports `createStubSimulation: SimulationFactory`. It runs on the CPU, works on both backends, and is chosen with the URL parameter `?sim=stub`. It exists so that rendering and UI can be finished and tested before the real simulation lands. It has no physics accuracy, but it must fill every field of `SimOutputs` with plausible and deterministic data.

| Area | Stub behaviour |
|---|---|
| Grid and tier | Always uses the `lite` grid and reports `tier: 'lite'`. |
| Fabric | A tube around `centreLine` at `radius + 0.012` for `tube`, and an ellipsoid-like sleeve around the mesh bounds for `sleeve`. |
| `grab` | Displaces vertices near the ray by a Gaussian falloff with a sharp peak toward the pointer, fills `strain`, and springs back on release. |
| `cut`, and `grab` beyond a displacement of 0.6 | Clears cells near the pointer in `cellMap`, sets damage and curl around them, spawns loose threads, and emits `tear` and `undoDepth`. `undoTear` restores the last step. |
| `pour` | Emits up to 4,096 ballistic particles that stick to the first surface point, slide down, and drop off. `axis` follows the velocity with a ratio of up to 3. |
| Strings | Links consecutive falling particles when `stringiness` is above 0.5. |
| Maps | Stamps soft discs into `stainMap`, `filmMap` and `moistureMap` at the hits and lets them dry by `dryingSpeed`. `objectFilm` gets a soft sphere below each hit where the fabric is open. |
| `poke`, `blow`, `wipe` | `poke` dents the fabric, `blow` adds velocity to particles, and `wipe` clears the maps near the hit. |
| Events | Sends every event in `SimEvents`. `error` is sent only when the URL has `simError=<code>`. |
| `gpuMsPerTick` | Null, or a constant from the URL parameter `simMs=<number>`, so that the quality controller can be tested. |
| `readback` | Returns the CPU arrays. |

The same sequence of `step` calls with the same seed gives the same arrays, bit for bit.
