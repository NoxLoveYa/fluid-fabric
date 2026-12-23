// file: src/contracts/testHook.ts
import type { PointerPhase, Simulation } from './simulation';
import type { Settings, SettingsPatch } from './settings';

export interface ScreenPointer {
  readonly pointerId?: number;
  readonly phase: PointerPhase;
  /** Fraction of the canvas, from the top left corner: 0 to 1. */
  readonly x: number;
  readonly y: number;
}

/** 'tilt' and 'orbit' are handled by the app shell and never reach the simulation. */
export type UiTool = 'pour' | 'grab' | 'poke' | 'cut' | 'blow' | 'wipe' | 'tilt' | 'orbit';

export interface TestHook {
  /** Resolves after the first complete frame. */
  readonly ready: Promise<void>;
  readonly backend: 'webgpu' | 'webgl2';
  readonly adapter: { readonly vendor: string; readonly architecture: string; readonly isFallback: boolean };
  readonly simulation: Simulation;
  /** Console errors, uncaptured GPU errors and unhandled rejections since the page loaded. */
  readonly errors: readonly string[];
  getSettings(): Readonly<Settings>;
  patchSettings(patch: SettingsPatch): void;
  setTool(tool: UiTool): void;
  pointer(sample: ScreenPointer): void;
  setCamera(position: readonly [number, number, number], target: readonly [number, number, number]): void;
  /** Runs this many frames of 1/60 s, renders each one, and resolves when the GPU has finished. */
  advance(frames: number): Promise<void>;
  /** Mean GPU time of the render passes over the last 60 frames, in milliseconds. Null without timestamps. */
  renderGpuMs(): Promise<number | null>;
  /** The canvas without the interface, as a PNG data URL. */
  capture(): Promise<string>;
}

declare global {
  interface Window {
    __fluidFabric?: TestHook;
  }
}
