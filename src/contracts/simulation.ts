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
