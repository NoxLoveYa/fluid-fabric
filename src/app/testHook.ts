import type { SettingsPatch, Settings } from '../contracts/settings';
import type { GpuContext, Simulation } from '../contracts/simulation';
import type { Stage } from '../contracts/stage';
import type { AppState } from './appState';
import { describeAdapter, gpuFinished } from './gpuContext';
import type { OrbitCamera } from './orbitCamera';
import type { SceneInput } from './sceneInput';

/** Collects console errors, uncaught exceptions and unhandled rejections. Three.js logs uncaptured GPU errors there too. */
export function collectErrors(): readonly string[] {
  const errors: string[] = [];
  const log = console.error;
  console.error = (...values: unknown[]) => {
    errors.push(values.map(String).join(' '));
    log(...values);
  };
  addEventListener('error', (event) => errors.push(event.message));
  addEventListener('unhandledrejection', (event) => errors.push(`Unhandled rejection: ${event.reason}`));
  return errors;
}

/** What the hook needs from the running app. */
export interface Shell {
  readonly context: GpuContext;
  readonly canvas: HTMLCanvasElement;
  readonly stage: Stage;
  readonly simulation: Simulation;
  readonly settings: Readonly<Settings>;
  readonly state: AppState;
  readonly input: SceneInput;
  readonly camera: OrbitCamera;
  patchSettings(patch: SettingsPatch): void;
  /** Resolves when no change of object, weave or tier is still loading. */
  settled(): Promise<void>;
  /** Advances the simulation by real seconds and renders. */
  frame(deltaSeconds: number): void;
}

const FRAME_SECONDS = 1 / 60;
/** The CPU waits for the GPU after this many frames, so that a long run cannot fill the queue. */
const FRAMES_IN_FLIGHT = 4;

/** The CPU simulation answers from a worker, and a test waits for the frames that it asked for. */
const answered = (simulation: Simulation) => (simulation as Simulation & { idle?(): Promise<void> }).idle?.();

export function installTestHook(shell: Shell, errors: readonly string[]): void {
  const first = async () => {
    await shell.settled();
    await answered(shell.simulation);
    shell.frame(0);
    await answered(shell.simulation);
    await gpuFinished(shell.context);
  };
  window.__fluidFabric = {
    ready: first(),
    backend: shell.context.backend,
    adapter: describeAdapter(shell.context),
    // A new tier replaces the simulation, so this must not be a copy.
    get simulation() {
      return shell.simulation;
    },
    errors,
    getSettings: () => shell.settings,
    patchSettings: (patch) => shell.patchSettings(patch),
    setTool: (tool) => shell.state.update({ tool }),
    pointer: (sample) => shell.input.push(sample, shell.state.values.tool),
    setCamera: (position, target) => shell.camera.set(position, target),
    async advance(frames) {
      for (let i = 1; i <= frames; i++) {
        await shell.settled();
        shell.frame(FRAME_SECONDS);
        await answered(shell.simulation);
        if (i % FRAMES_IN_FLIGHT === 0) await gpuFinished(shell.context);
      }
      await gpuFinished(shell.context);
    },
    renderGpuMs: () => shell.stage.measure(),
    async capture() {
      await shell.settled();
      // The canvas can be read only in the task that drew it.
      shell.stage.render();
      return shell.canvas.toDataURL('image/png');
    },
  };
}
