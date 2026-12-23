import type { BuildObject } from '../contracts/geometry';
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
  // The loaders of uploads are large, so they load only when a file is opened.
  if (source.kind === 'upload') return (await import('./upload/upload')).buildUpload(source.file);
  return BUILT_IN[source.kind]();
};
