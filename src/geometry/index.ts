import type { BuildObject } from '../contracts/geometry';
import { placeModel } from './upload/placement';
import { readUpload } from './upload/readUpload';
import { buildBalloonDog } from './objects/balloonDog';
import { buildKnot } from './objects/knot';
import { buildSphere } from './objects/sphere';
import { buildStatue } from './objects/statue';
import { buildVase } from './objects/vase';
import { buildDragon } from './objects/dragon';
import { buildKoi } from './objects/koi';
import { buildCrystals } from './objects/crystals';
import { buildSeashell } from './objects/seashell';
import { buildTeapot } from './objects/teapot';
import { buildStar } from './objects/star';

const BUILT_IN = {
  knot: () => buildKnot(),
  sphere: () => buildSphere(),
  vase: () => buildVase(),
  balloonDog: buildBalloonDog,
  statue: () => buildStatue(),
  dragon: () => buildDragon(),
  koi: () => buildKoi(),
  crystals: () => buildCrystals(),
  seashell: () => buildSeashell(),
  teapot: () => buildTeapot(),
  star: () => buildStar(),
};

export const buildObject: BuildObject = async (source, signal) => {
  if (source.kind === 'upload') return placeModel(await readUpload(source.file, signal), source.placement);
  return BUILT_IN[source.kind]();
};
