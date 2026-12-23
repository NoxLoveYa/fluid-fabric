// Random points on a mesh, spread evenly over its area. The sequence is the same on every run.

import type { ObjectMeshData } from '../../../src/contracts/geometry';

export function surfacePoints({ positions, indices }: ObjectMeshData, count: number): [number, number, number][] {
  let state = 12345;
  const random = () => (state = (Math.imul(state, 48271) >>> 0) % 2147483647) / 2147483647;
  const areas: number[] = [];
  let total = 0;
  const corner = (t: number, k: number, axis: number) => positions[indices[t * 3 + k]! * 3 + axis]!;
  for (let t = 0; t < indices.length / 3; t++) {
    const [e, f] = [1, 2].map((k) => [0, 1, 2].map((axis) => corner(t, k, axis) - corner(t, 0, axis))) as [number[], number[]];
    total += Math.hypot(e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!) / 2;
    areas.push(total);
  }
  return Array.from({ length: count }, () => {
    const target = random() * total;
    let t = areas.findIndex((sum) => sum >= target);
    if (t < 0) t = areas.length - 1;
    let [a, b] = [random(), random()];
    if (a + b > 1) [a, b] = [1 - a, 1 - b];
    return [0, 1, 2].map((axis) => corner(t, 0, axis) * (1 - a - b) + corner(t, 1, axis) * a + corner(t, 2, axis) * b) as [number, number, number];
  });
}
