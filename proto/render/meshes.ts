// Static meshes of the preview: the knot object and the thread lines of the net.

import { cellCounts, type FabricGrid } from '../geometry/fabricGrid';
import { add, knotCentreLine, loopFrames, scale, TUBE_RADIUS, type Vec3 } from '../geometry/knot';
import { weaveCells } from '../geometry/weave';

/** Triangle list with interleaved position and normal. */
export function knotMesh(): Float32Array<ArrayBuffer> {
  const rings = 384;
  const sides = 24;
  const { points } = knotCentreLine(rings);
  const frames = loopFrames(points);
  const vertex = (i: number, j: number): number[] => {
    const { normal, binormal } = frames[j % rings]!;
    const angle = (i / sides) * 2 * Math.PI;
    const n: Vec3 = add(scale(normal, Math.cos(angle)), scale(binormal, Math.sin(angle)));
    return [...add(points[j % rings]!, scale(n, TUBE_RADIUS)), ...n];
  };
  const data: number[] = [];
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < sides; i++) {
      data.push(...vertex(i, j), ...vertex(i + 1, j), ...vertex(i + 1, j + 1));
      data.push(...vertex(i, j), ...vertex(i + 1, j + 1), ...vertex(i, j + 1));
    }
  }
  return new Float32Array(data);
}

/** Line list in grid cell units along both diagonals of every repeat of the fishnet tile. */
export function netLines(grid: FabricGrid, netSize: number): Float32Array<ArrayBuffer> {
  const [across, along] = weaveCells(grid.uvWorldSize, netSize);
  const [cellsU, cellsV] = cellCounts(grid);
  const sizeU = cellsU / across;
  const sizeV = cellsV / along;
  // Enough pieces for a thread to follow the curve of the fabric.
  const pieces = Math.max(1, Math.ceil(Math.max(sizeU, sizeV)));
  const data = new Float32Array(across * along * pieces * 8);
  let at = 0;
  for (let b = 0; b < along; b++) {
    for (let a = 0; a < across; a++) {
      for (let k = 0; k < pieces; k++) {
        const from = k / pieces;
        const to = (k + 1) / pieces;
        data.set([(a + from) * sizeU, (b + from) * sizeV, (a + to) * sizeU, (b + to) * sizeV], at);
        data.set([(a + 1 - from) * sizeU, (b + from) * sizeV, (a + 1 - to) * sizeU, (b + to) * sizeV], at + 4);
        at += 8;
      }
    }
  }
  return data;
}
