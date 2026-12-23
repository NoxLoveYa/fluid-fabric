import { BoxGeometry, SphereGeometry } from 'three/webgpu';
import { expect, test } from 'vitest';
import { closeSeams } from '../../../src/render/toon/hull';

test('corners at one place get one direction for the outline, and a hard edge is noticed', () => {
  const box = new BoxGeometry(1, 1, 1);
  expect(closeSeams(box)).toBe(true);
  const [position, outward] = [box.getAttribute('position'), box.getAttribute('outward')];
  for (let i = 0; i < position.count; i++) {
    // The corners of a box point away from its middle.
    expect(outward.getX(i)).toBeCloseTo((position.getX(i) * 2) / Math.sqrt(3));
    expect(outward.getY(i)).toBeCloseTo((position.getY(i) * 2) / Math.sqrt(3));
    expect(outward.getZ(i)).toBeCloseTo((position.getZ(i) * 2) / Math.sqrt(3));
  }
  // The second call answers from the geometry.
  expect(closeSeams(box)).toBe(true);
});

test('a round object has no hard edge', () => {
  expect(closeSeams(new SphereGeometry(1, 48, 32))).toBe(false);
});
