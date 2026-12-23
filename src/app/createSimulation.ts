import type { Settings, TierId } from '../contracts/settings';
import type { GpuContext, Simulation, SimulationOptions } from '../contracts/simulation';

/** Picks the simulation for the backend, or the stub with `sim=stub`. Each one is loaded only when it is used. */
export async function createSimulation(options: SimulationOptions, useStub: boolean): Promise<Simulation> {
  if (useStub) return (await import('../stub')).createStubSimulation(options);
  if (options.context.backend === 'webgl2') return (await import('../simCpu')).createCpuSimulation(options);
  return (await import('../sim')).createSimulation(options);
}

const TIER_OVERRIDES: readonly string[] = ['low', 'medium', 'high'] satisfies TierId[];

/** `override` is the URL parameter `tier`. 'auto' starts on Medium, and the quality controller moves it from there. */
export function chooseTier(context: GpuContext, setting: Settings['quality.tier'], override: string | null): TierId {
  if (context.backend === 'webgl2') return 'lite';
  if (override !== null && TIER_OVERRIDES.includes(override)) return override as TierId;
  return setting === 'auto' ? 'medium' : setting;
}
