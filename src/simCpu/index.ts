import type { SimulationFactory } from '../contracts/simulation';

/** The CPU simulation for WebGL2. Part S7 replaces this. */
export const createCpuSimulation: SimulationFactory = async () => {
  throw new Error('The CPU simulation is not built yet');
};
