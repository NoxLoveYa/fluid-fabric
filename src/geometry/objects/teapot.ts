// Stands in until the teapot is modelled.

import type { ObjectMeshData } from '../../contracts/geometry';
import { buildSphere } from './sphere';

export const buildTeapot = (): ObjectMeshData => buildSphere();
