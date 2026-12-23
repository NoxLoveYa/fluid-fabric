import type { SimulationFactory } from '../contracts/simulation';

/** The WebGPU simulation. Part S2 replaces this. */
export const createSimulation: SimulationFactory = async () => {
  throw new Error('The WebGPU simulation is not built yet');
};
