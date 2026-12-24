// The distance field and the fabric grid of every object. A field takes seconds to build, so each is built once here
// and used by both checks.

import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it } from 'vitest';
import { buildDistanceField, HALF_EXTENT, sampleField, voxelSize, type DistanceField } from '../../../src/geometry/distanceField';
import { buildFabricGrid, CONSTRAINT_OFFSETS, gridTriangles } from '../../../src/geometry/fabricGrid';
import { bounds, inspect, vertexNormals } from '../../../src/geometry/mesh/mesh';
import { outerSurface } from '../../../src/geometry/mesh/outer';
import { meshOf, OBJECTS } from './meshes';
import { surfacePoints } from './surface';

/** Fabric cells and field voxels of the High and Lite tiers. */
const TIERS = {
  high: { tube: [64, 512], sleeve: [256, 128], resolution: 128 },
  lite: { tube: [32, 128], sleeve: [64, 64], resolution: 64 },
} as const;

describe.each(OBJECTS)('rest state of %s', (name) => {
  describe.each(['high', 'lite'] as const)('at the %s tier', (tier) => {
    const sizes = TIERS[tier];
    let built: DistanceField | undefined;
    let fieldMilliseconds = 0;
    const fieldOf = async () => {
      const mesh = await meshOf(name);
      if (!built) {
        const start = performance.now();
        built = buildDistanceField(mesh, sizes.resolution);
        fieldMilliseconds = performance.now() - start;
      }
      return { mesh, field: built };
    };

    it('has a distance field within a voxel on the surface and positive far away', async () => {
      const { mesh, field } = await fieldOf();
      const { resolution } = sizes;
      let worst = 0;
      for (const [x, y, z] of surfacePoints({ ...mesh, ...outerSurface(mesh) }, 1000)) worst = Math.max(worst, Math.abs(sampleField(field, x, y, z)));
      console.log(`SDF ${name} ${resolution}: error ${(worst / voxelSize(resolution)).toFixed(2)} voxel (${worst.toFixed(4)}), ${fieldMilliseconds.toFixed(0)} ms`);
      expect(worst).toBeLessThanOrEqual(voxelSize(resolution));
      const far = HALF_EXTENT - voxelSize(resolution) / 2;
      for (let corner = 0; corner < 8; corner++) {
        expect(sampleField(field, corner & 1 ? far : -far, corner & 2 ? far : -far, corner & 4 ? far : -far)).toBeGreaterThan(0.5);
      }
    }, 60_000);

    it('has a fabric that wraps without cutting in', async () => {
      const { mesh, field } = await fieldOf();
      const cells = sizes[mesh.topology.kind];
      const started = performance.now();
      const grid = buildFabricGrid(mesh, field, cells);
      const milliseconds = performance.now() - started;
      const { positions, rest, rows, closedV } = grid;

      const [cu, cv] = cells;
      expect(rows).toBe(closedV ? cv : cv + 1);
      expect(positions).toHaveLength(cu * rows * 3);

      // Exact distances to the object, negative inside.
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
      geometry.setIndex(new BufferAttribute(outerSurface(mesh).indices.slice(), 1));
      const tree = new MeshBVH(geometry);
      const { closed } = inspect(mesh);
      const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
      const corner = [new Vector3(), new Vector3(), new Vector3()] as const;
      const signed = (point: Vector3) => {
        tree.closestPointToPoint(point, hit);
        const estimate = sampleField(field, point.x, point.y, point.z);
        if (!closed || estimate > voxelSize(sizes.resolution)) return hit.distance;
        if (estimate < -voxelSize(sizes.resolution)) return -hit.distance;
        corner.forEach((c, k) => c.fromArray(mesh.positions, geometry.index!.array[hit.faceIndex * 3 + k]! * 3));
        const normal = corner[1].sub(corner[0]).cross(corner[2].sub(corner[0]));
        return point.clone().sub(hit.point).dot(normal) < 0 ? -hit.distance : hit.distance;
      };

      const point = new Vector3();
      let nearest = Infinity;
      let farthest = 0;
      let spanning = 0;
      for (let v = 0; v < cu * rows; v++) {
        const distance = signed(point.fromArray(positions, v * 3));
        nearest = Math.min(nearest, distance);
        farthest = Math.max(farthest, distance);
        if (distance > 0.2) spanning++;
      }
      // Triangles are flat, so their middles are checked too.
      let middle = Infinity;
      const triangles = gridTriangles(grid);
      const other = new Vector3();
      for (let t = 0; t < triangles.length; t += 3) {
        for (const sample of [[0, 1], [1, 2], [2, 0], [0, 1, 2]]) {
          point.set(0, 0, 0);
          for (const k of sample) point.add(other.fromArray(positions, triangles[t + k]! * 3));
          middle = Math.min(middle, signed(point.divideScalar(sample.length)));
        }
      }

      // Every family of constraints has a positive rest length throughout, with few far from the usual one.
      let outliers = 0;
      let constraints = 0;
      const medians = CONSTRAINT_OFFSETS.map(([, dj], k) => {
        const lengths = [];
        for (let v = 0; v < cu * rows; v++) {
          const to = Math.floor(v / cu) + dj;
          if (closedV || (to >= 0 && to <= cv)) lengths.push(rest[v * 6 + k]!);
          else expect(rest[v * 6 + k]).toBe(0);
        }
        lengths.sort((a, b) => a - b);
        const median = lengths[lengths.length >> 1]!;
        expect(lengths[0]).toBeGreaterThan(0);
        outliers += lengths.filter((length) => length > 4 * median || length < median / 4).length;
        constraints += lengths.length;
        return median;
      });

      console.log(
        `GRID ${name} ${tier} ${cu}x${cv}: distance ${nearest.toFixed(4)} to ${farthest.toFixed(3)}, middles from ${middle.toFixed(4)}, `
        + `over 0.2: ${((100 * spanning) / (cu * rows)).toFixed(1)}%, median rest u ${medians[0]!.toFixed(4)} v ${medians[1]!.toFixed(4)}, `
        + `outliers ${((100 * outliers) / constraints).toFixed(2)}%, uv ${grid.uvWorldSize.map((s) => s.toFixed(2)).join(' x ')}, ${milliseconds.toFixed(0)} ms`,
      );
      expect(nearest).toBeGreaterThanOrEqual(0.005);
      expect(middle).toBeGreaterThan(0);
      // Only a sleeve may stand off, where it spans a gap: between the legs of the dog and of the star, behind the neck of
      // the dragon, beside the tail of the koi, under the lip of the shell, across the mouth of the open bowl and beside
      // the ring of the uploaded column.
      const most: Record<string, number> = { balloonDog: 0.15, dragon: 0.02, koi: 0.03, seashell: 0.02, star: 0.07, obj: 0.25, glb: 0.1 };
      expect(spanning / (cu * rows)).toBeLessThanOrEqual(most[name] ?? 0);
      // Wherever it stands off, it stays within reach of the object and does not fly away.
      const { low, high } = bounds(mesh.positions);
      for (let i = 0; i < positions.length; i++) {
        expect(positions[i]! > low[i % 3]! - 0.2 && positions[i]! < high[i % 3]! + 0.2).toBe(true);
      }
      expect(outliers / constraints).toBeLessThanOrEqual(0.01);
    }, 60_000);
  });
});

type Box = readonly [centre: readonly [number, number, number], size: readonly [number, number, number]];

/** Sharp-edged boxes as one mesh, with each side split along one diagonal or the other. */
function boxes(parts: readonly Box[], otherDiagonal = false) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const [centre, size] of parts) {
    const first = positions.length / 3;
    for (let i = 0; i < 8; i++) positions.push(...centre.map((at, k) => at + (i & (1 << k) ? 0.5 : -0.5) * size[k]!));
    for (const [a, b, c, d] of [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]] as const) {
      for (const i of otherDiagonal ? [a, b, d, b, c, d] : [a, b, c, a, c, d]) indices.push(first + i);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

describe('overlapping parts', () => {
  it('keep no surface inside the object', () => {
    // Two boxes of side 1 that share the space between x = -0.2 and 0.2.
    const field = buildDistanceField(boxes([[[-0.3, 0, 0], [1, 1, 1]], [[0.3, 0, 0], [1, 1, 1]]]), 64);
    // Without the hidden faces, the middle is half a box from the surface and not 0.2.
    expect(sampleField(field, 0, 0, 0)).toBeLessThan(-0.4);
  });
});

describe('a slab with a post through it', () => {
  // The post stands on the middle of one of the two large triangles of the top, when the top is split that way.
  const parts: readonly Box[] = [[[0, 0, 0], [1.32, 0.16, 0.66]], [[0.22, 0.33, 0.11], [0.16, 0.8, 0.16]]];
  const [cu, cv] = TIERS.high.sleeve;
  const wrap = (otherDiagonal: boolean) => {
    const slab = boxes(parts, otherDiagonal);
    const mesh = { ...slab, normals: vertexNormals(slab), topology: { kind: 'sleeve', axis: 'y' } } as const;
    return buildFabricGrid(mesh, buildDistanceField(mesh, TIERS.high.resolution), [cu, cv]);
  };

  it('is wrapped the same however its sides are split into triangles', () => {
    const grids = [wrap(false), wrap(true)];
    let apart = 0;
    for (let i = 0; i < grids[0]!.positions.length; i++) apart = Math.max(apart, Math.abs(grids[0]!.positions[i]! - grids[1]!.positions[i]!));
    expect(apart).toBeLessThan(0.005);

    const inside = (point: Vector3) => parts.some(([centre, size]) =>
      centre.every((at, k) => Math.abs(point.getComponent(k) - at) < size[k]! / 2));
    for (const grid of grids) {
      const triangles = gridTriangles(grid);
      const normals: Vector3[] = [];
      let cut = 0;
      for (let t = 0; t < triangles.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(grid.positions, triangles[t + k]! * 3)) as [Vector3, Vector3, Vector3];
        if (inside(a) || inside(a.clone().add(b).add(c).divideScalar(3))) cut++;
        normals.push(b.sub(a).cross(c.sub(a)).normalize());
      }
      // A cell is folded when it turns its back on the next one around or along.
      let folded = 0;
      for (let j = 0; j < cv; j++) {
        for (let i = 0; i < cu; i++) {
          const normal = normals[(j * cu + i) * 2]!;
          const next = [normals[(j * cu + ((i + 1) % cu)) * 2]!, normals[(Math.min(cv - 1, j + 1) * cu + i) * 2]!];
          if (next.some((other) => normal.dot(other) < -0.3)) folded++;
        }
      }
      expect([cut, folded]).toEqual([0, 0]);
    }
  }, 60_000);
});

describe('sign', () => {
  it('is negative inside a solid and positive inside the mouth of the vase', async () => {
    const vase = buildDistanceField(await meshOf('vase'), 64);
    const sphere = buildDistanceField(await meshOf('sphere'), 64);
    expect(sampleField(sphere, 0, 0, 0)).toBeCloseTo(-0.82, 1);
    // The vessel is open at the top, so its cavity is outside.
    expect(sampleField(vase, 0, -0.2, 0)).toBeGreaterThan(0.3);
  });

  it('turns an open surface into a thin shell', async () => {
    const bowl = buildDistanceField(await meshOf('obj'), 64);
    const { positions } = await meshOf('obj');
    const lowest = Math.min(...positions.filter((_, i) => i % 3 === 1));
    expect(sampleField(bowl, positions[0]!, positions[1]!, positions[2]!)).toBeLessThan(0);
    expect(sampleField(bowl, 0, lowest + 0.3, 0)).toBeGreaterThan(0.2);
  });
});
