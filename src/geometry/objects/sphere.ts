import type { ObjectMeshData } from '../../contracts/geometry';
import { revolve, sleeveObject } from './revolve';

export function buildSphere(rings = 96, sides = 128): ObjectMeshData {
  const profile = Array.from({ length: rings + 1 }, (_, j) => {
    const latitude = (j / rings - 0.5) * Math.PI;
    return { r: j === 0 || j === rings ? 0 : Math.cos(latitude), y: Math.sin(latitude) };
  });
  return sleeveObject(revolve(profile, sides), 'y', 0.82);
}
