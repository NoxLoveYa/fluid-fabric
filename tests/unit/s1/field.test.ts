import { describe, expect, it } from 'vitest';
import { buildDistanceField, HALF_EXTENT, sampleField, voxelSize } from '../../../src/geometry/distanceField';
import { meshOf, OBJECTS } from './meshes';
import { surfacePoints } from './surface';

/** The resolutions of the High and Lite tiers. */
const RESOLUTIONS = [128, 64];

describe.each(OBJECTS)('distance field of %s', (name) => {
  it.each(RESOLUTIONS)('at %i voxels is within a voxel on the surface and positive far away', async (resolution) => {
    const mesh = await meshOf(name);
    const start = performance.now();
    const field = buildDistanceField(mesh, resolution);
    const milliseconds = performance.now() - start;
    let worst = 0;
    for (const [x, y, z] of surfacePoints(mesh, 1000)) worst = Math.max(worst, Math.abs(sampleField(field, x, y, z)));
    console.log(`SDF ${name} ${resolution}: error ${(worst / voxelSize(resolution)).toFixed(2)} voxel (${worst.toFixed(4)}), ${milliseconds.toFixed(0)} ms`);
    expect(worst).toBeLessThanOrEqual(voxelSize(resolution));
    const far = HALF_EXTENT - voxelSize(resolution) / 2;
    for (let corner = 0; corner < 8; corner++) {
      expect(sampleField(field, corner & 1 ? far : -far, corner & 2 ? far : -far, corner & 4 ? far : -far)).toBeGreaterThan(0.5);
    }
  });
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
