import { COVERAGE_STEPS, WEAVE_TILE_SIZE, type BuildWeaveTile } from '../contracts/weave';
import type { FabricType } from '../contracts/settings';
import { fishnet } from './weave/fishnet';
import { knit } from './weave/knit';
import { lace } from './weave/lace';
import { latex } from './weave/latex';
import { nylon } from './weave/nylon';

const PATTERNS: Record<FabricType, () => Uint8Array> = { nylon, fishnet, lace, knit, latex };

export const buildWeaveTile: BuildWeaveTile = (type) => {
  const data = PATTERNS[type]();
  return { type, size: WEAVE_TILE_SIZE, data, coverage: coverageOf(data) };
};

function coverageOf(data: Uint8Array): Float32Array {
  const histogram = new Float64Array(256);
  for (let i = 0; i < data.length; i += 4) histogram[data[i]!]!++;
  return Float32Array.from({ length: COVERAGE_STEPS }, (_, i) => {
    const limit = (i / (COVERAGE_STEPS - 1)) * 255;
    let below = 0;
    for (let value = 0; value < limit; value++) below += histogram[value]!;
    return below / (data.length / 4);
  });
}
