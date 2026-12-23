import { PerspectiveCamera } from 'three/webgpu';
import { expect, it } from 'vitest';
import { chooseTier } from '../../../src/app/createSimulation';
import { gravityOf, PointerQueue } from '../../../src/app/frameInput';
import { defaultSettings } from '../../../src/contracts/settings';
import type { GpuContext } from '../../../src/contracts/simulation';

const camera = new PerspectiveCamera(40, 16 / 9, 0.05, 20);
camera.position.set(0, 0, 3);

it('repeats a held pointer with its own tool once per frame, until it goes up', () => {
  const queue = new PointerQueue();
  const phases = () => queue.take(camera).map(({ phase, tool }) => `${phase} ${tool}`);
  queue.push({ phase: 'move', x: 0.5, y: 0.5 }, 'grab');
  expect(phases()).toEqual([]);
  queue.push({ phase: 'down', x: 0.5, y: 0.5 }, 'grab');
  expect(phases()).toEqual(['down grab']);
  expect(phases()).toEqual(['move grab']);
  queue.push({ phase: 'move', x: 0.6, y: 0.5 }, 'pour');
  queue.push({ phase: 'up', x: 0.6, y: 0.5 }, 'pour');
  expect(phases()).toEqual(['move grab', 'up grab']);
  expect(phases()).toEqual([]);
});

it('keeps tilt and orbit away from the simulation', () => {
  const queue = new PointerQueue();
  for (const tool of ['tilt', 'orbit'] as const) {
    queue.push({ phase: 'down', x: 0.5, y: 0.5 }, tool);
    queue.push({ phase: 'move', x: 0.6, y: 0.5 }, tool);
  }
  expect(queue.take(camera)).toEqual([]);
});

it('casts the ray of a pointer from the camera, with y down on the canvas', () => {
  const queue = new PointerQueue();
  queue.push({ phase: 'hover', x: 0.5, y: 0.5 }, 'pour');
  queue.push({ phase: 'hover', x: 1, y: 0 }, 'pour');
  const [middle, corner] = queue.take(camera);
  expect(middle!.origin).toEqual([0, 0, 3]);
  middle!.direction.forEach((value, k) => expect(value).toBeCloseTo([0, 0, -1][k]!, 6));
  expect(corner!.direction[0]).toBeGreaterThan(0);
  expect(corner!.direction[1]).toBeGreaterThan(0);
});

it('tilts gravity toward the viewer and to the right, and keeps its strength', () => {
  const settings = { ...defaultSettings(), 'world.gravity': 10, 'world.tiltX': 30, 'world.tiltZ': 0 };
  const forward = gravityOf(settings);
  expect(forward[1]).toBeCloseTo(-10 * Math.cos(Math.PI / 6), 6);
  expect(forward[2]).toBeCloseTo(5, 6);
  const right = gravityOf({ ...settings, 'world.tiltX': 0, 'world.tiltZ': 30 });
  expect(right[0]).toBeCloseTo(5, 6);
  expect(Math.hypot(...right)).toBeCloseTo(10, 6);
});

it('chooses the tier from the backend, then the address, then the setting', () => {
  const [gpu, fallback] = [{ backend: 'webgpu' }, { backend: 'webgl2' }] as GpuContext[];
  expect(chooseTier(fallback!, 'high', 'high')).toBe('lite');
  expect(chooseTier(gpu!, 'low', 'high')).toBe('high');
  expect(chooseTier(gpu!, 'low', 'nonsense')).toBe('low');
  expect(chooseTier(gpu!, 'auto', null)).toBe('medium');
});
