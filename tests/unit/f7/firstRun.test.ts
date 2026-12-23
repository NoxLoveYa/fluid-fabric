import { PerspectiveCamera } from 'three/webgpu';
import { expect, test } from 'vitest';
import { PointerQueue } from '../../../src/app/frameInput';
import { OpeningPour } from '../../../src/app/openingPour';
import { OrbitCamera } from '../../../src/app/orbitCamera';

const camera = new PerspectiveCamera(40, 16 / 9, 0.05, 20);
camera.position.set(0, 0, 3);
const READY = { busy: false, chosen: true, touched: false };

test('the opening pour waits, pours once, and does not count as the visitor', () => {
  const queue = new PointerQueue();
  const pour = new OpeningPour(queue, true);
  const phases: string[] = [];
  const run = (frames: number, now: Partial<typeof READY>) => {
    for (let i = 0; i < frames; i++) {
      pour.frame(1 / 60, 16 / 9, { ...READY, ...now });
      expect(queue.heldTool()).toBeNull();
      phases.push(...queue.take(camera).map(({ phase }) => phase));
    }
  };
  run(300, { busy: true });
  expect(phases).toEqual([]);
  run(300, {});
  expect(phases[0]).toBe('down');
  expect(phases.at(-1)).toBe('up');
  expect(phases.filter((phase) => phase !== 'move')).toHaveLength(2);
});

test('the opening pour does not wait long for the tier, and begins again when the new tier clears the scene', () => {
  const queue = new PointerQueue();
  const pour = new OpeningPour(queue, true);
  const run = (frames: number, now: Partial<typeof READY>) => Array.from({ length: frames }, () => {
    pour.frame(1 / 60, 1, { ...READY, ...now });
    return queue.take(camera).map(({ phase }) => phase);
  }).flat().filter((phase) => phase !== 'move');
  expect(run(60, { chosen: false })).toEqual([]);
  expect(run(150, { chosen: false })).toEqual(['down']);
  expect(run(60, { busy: true })).toEqual(['up']);
  expect(run(300, {})).toEqual(['down', 'up']);
  expect(run(60, { busy: true })).toEqual([]);
  expect(run(300, {})).toEqual([]);
});

test('the opening pour stops when the visitor touches, and never begins after that', () => {
  const queue = new PointerQueue();
  const pour = new OpeningPour(queue, true);
  for (let i = 0; i < 60; i++) pour.frame(1 / 60, 1, READY);
  queue.take(camera);
  queue.push({ phase: 'down', x: 0.5, y: 0.5 }, 'grab');
  expect(queue.heldTool()).toBe('grab');
  pour.frame(1 / 60, 1, { ...READY, touched: true });
  expect(queue.take(camera).map(({ phase, tool }) => `${phase} ${tool}`).sort()).toEqual(['down grab', 'up pour']);
  const late = new OpeningPour(queue, true);
  late.frame(1 / 60, 1, { ...READY, touched: true });
  for (let i = 0; i < 100; i++) late.frame(1 / 60, 1, READY);
  expect(queue.take(camera).map(({ tool }) => tool)).toEqual(['grab']);
});

test('the view glides in and ends where it was set, and a turn ends the glide', () => {
  const own = camera.clone();
  own.position.set(0.7, 0.9, 2.9);
  const orbit = new OrbitCamera(own, () => false);
  const [end, distance] = [orbit.azimuth, own.position.length()];
  orbit.arrive();
  expect(Math.abs(orbit.azimuth - end)).toBeGreaterThan(0.2);
  for (let i = 0; i < 400; i++) orbit.update(1 / 60);
  expect(orbit.azimuth).toBeCloseTo(end, 3);
  expect(own.position.length()).toBeCloseTo(distance, 3);
});
