import type { BuildObject } from '../contracts/geometry';
import { readUpload } from './upload/readUpload';
import { buildBalloonDog } from './objects/balloonDog';
import { buildKnot } from './objects/knot';
import { buildSphere } from './objects/sphere';
import { buildStatue } from './objects/statue';
import { buildVase } from './objects/vase';

const BUILT_IN = {
  knot: () => buildKnot(),
  sphere: () => buildSphere(),
  vase: () => buildVase(),
  balloonDog: buildBalloonDog,
  statue: () => buildStatue(),
};

export const buildObject: BuildObject = async (source) => {
  if (source.kind === 'upload') return readUpload(source.file);
  return BUILT_IN[source.kind]();
};
