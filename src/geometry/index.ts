import type { BuildObject } from '../contracts/geometry';
import { buildKnot } from './knot';

export const buildObject: BuildObject = async (source) => {
  if (source.kind === 'knot') return buildKnot();
  throw new Error(`The object "${source.kind}" is not built yet (part S1)`);
};
