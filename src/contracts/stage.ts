// file: src/contracts/stage.ts
import type { PerspectiveCamera } from 'three/webgpu';
import type { ObjectMeshData } from './geometry';
import type { AssetSlot } from './persistence';
import type { SettingKey, Settings } from './settings';
import type { PointerHit, Simulation } from './simulation';
import type { WeaveTile } from './weave';

/** The renderer, as the app shell sees it. */
export interface Stage {
  readonly camera: PerspectiveCamera;
  /** Call after creation, after loadObject, and on every 'outputsChanged'. */
  bind(simulation: Simulation, object: ObjectMeshData): void;
  setWeaveTile(tile: WeaveTile): void;
  setAsset(slot: Exclude<AssetSlot, 'objectModel'>, image: ImageBitmap | null): void;
  applySettings(settings: Readonly<Settings>, changed: ReadonlySet<SettingKey>): void;
  /** Cursor ring and autofocus. Null hides the ring and lets go of the focus. A radius of 0 hides only the ring. */
  setPointerHit(hit: PointerHit | null, toolRadius: number): void;
  setResolution(width: number, height: number, pixelRatio: number, fluidScale: number): void;
  render(): void;
  /** GPU time of the render passes, or null without timestamps. */
  measure(): Promise<number | null>;
  dispose(): void;
}
