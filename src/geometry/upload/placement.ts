// Turns an imported model the way the user wants it, and says how its sleeve runs.

import type { ModelPlacement, ObjectMeshData } from '../../contracts/geometry';
import { bounds } from '../mesh/mesh';

/** Along the longest side of the box, and upright when no side is clearly longer. */
export function longestAxis(extent: readonly number[]): 'x' | 'y' | 'z' {
  const longest = Math.max(...extent);
  return extent[1]! >= longest * 0.95 ? 'y' : extent[0] === longest ? 'x' : 'z';
}

/** A quarter turn keeps the box centred and the size, so nothing has to be fitted again. */
export function placeModel(mesh: ObjectMeshData, placement?: ModelPlacement): ObjectMeshData {
  if (!placement) return mesh;
  const turned = (source: Float32Array) => {
    const result = source.slice();
    for (const turn of placement.turns) {
      const a = ('xyz'.indexOf(turn) + 1) % 3;
      const b = (a + 1) % 3;
      for (let i = 0; i < result.length; i += 3) [result[i + a], result[i + b]] = [-result[i + b]!, result[i + a]!];
    }
    return result;
  };
  const positions = turned(mesh.positions);
  const { low, high } = bounds(positions);
  const axis = placement.axis === 'auto' ? longestAxis(high.map((value, k) => value - low[k]!)) : placement.axis;
  return { positions, normals: turned(mesh.normals), indices: mesh.indices, topology: { kind: 'sleeve', axis } };
}
