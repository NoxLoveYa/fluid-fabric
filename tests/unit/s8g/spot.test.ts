// Part S8g: a particle marks the object a little off the point below it, so that the trace does not end on a straight
// line. The spot stays near the surface and near its particle.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildDistanceField } from '../../../src/geometry/distanceField';
import { unevenSpot } from '../../../src/simCpu/coupling/objectFilm';
import { readField } from '../../../src/simCpu/coupling/object';
import { meshOf } from '../s1/meshes';

const RESOLUTION = 64;

describe('spot of the object trace', () => {
  it('lies beside the surface point, within the largest shift, and near the surface', async () => {
    const mesh = await meshOf('knot');
    const field = buildDistanceField(mesh, RESOLUTION);
    const found = new Float64Array(4);
    const spot = new Float64Array(4);
    let [sum, most, off, count] = [0, 0, 0, 0];
    for (let i = 0; i < mesh.positions.length; i += 3 * 97) {
      const [x, y, z] = [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!];
      readField(field, x, y, z, found);
      unevenSpot(x, y, z, found[0]!, found[1]!, found[2]!, spot);
      const away = Math.hypot(spot[0]! - x, spot[1]! - y, spot[2]! - z);
      readField(field, spot[0]!, spot[1]!, spot[2]!, found);
      off = Math.max(off, Math.abs(found[3]!));
      most = Math.max(most, away);
      sum += away;
      count++;
    }
    expect(count).toBeGreaterThan(200);
    expect(sum / count, 'the typical shift shows').toBeGreaterThan(0.04);
    expect(most).toBeLessThan(0.151);
    // A step along the tangent of a thin tube leaves it by no more than a voxel of the CPU volume (48 a side).
    expect(off, 'farthest from the surface').toBeLessThan(3.2 / 48);
  });

  it('has the same patches on the GPU and the CPU', () => {
    const code = (path: string) => readFileSync(new URL(`../../../src/${path}`, import.meta.url), 'utf8');
    const numbers = (text: string) => [
      ...['PATCH', 'GRAIN', 'FARTHEST'].map((name) => {
        const found = new RegExp(`const ${name} = (?:vec2f\\(|\\[)?([\\d., ]+)`).exec(text)![1]!;
        return found.split(',').map(Number);
      }),
      // The salts of the two sizes.
      [...text.matchAll(/(?:PATCH(?:\.x|\[0\]).*?|GRAIN(?:\.x|\[0\]).*?), (\d+)u?[,)]/g)].map((found) => Number(found[1])),
    ];
    const gpu = numbers(code('sim/coupling/objectFilm.wgsl'));
    expect(gpu[3]).toEqual([71, 73]);
    expect(numbers(code('simCpu/coupling/objectFilm.ts'))).toEqual(gpu);
  });
});
