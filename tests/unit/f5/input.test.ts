import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { expect, it } from 'vitest';
import { PointerQueue } from '../../../src/app/frameInput';
import { OrbitCamera } from '../../../src/app/orbitCamera';
import { parseHex, toHex, toHsv } from '../../../src/ui/panel/colourMath';

function orbit(aspect = 16 / 9) {
  const camera = new PerspectiveCamera(40, aspect, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  const view = new OrbitCamera(camera, () => true);
  view.resize(aspect);
  const centre = () => {
    view.update(1);
    camera.updateMatrixWorld();
    return new Vector3(0, 0, 0).project(camera);
  };
  return { camera, view, centre };
}

it('sends one move per frame, however many events arrive', () => {
  const queue = new PointerQueue();
  const camera = new PerspectiveCamera();
  queue.push({ phase: 'down', x: 0.5, y: 0.5 }, 'grab');
  for (let i = 0; i < 9; i++) queue.push({ phase: 'move', x: 0.5 + i / 100, y: 0.5 }, 'grab');
  expect(queue.take(camera).map(({ phase }) => phase)).toEqual(['down', 'move']);
});

it('cancels each held pointer once', () => {
  const queue = new PointerQueue();
  const camera = new PerspectiveCamera();
  queue.push({ pointerId: 1, phase: 'down', x: 0.2, y: 0.5 }, 'grab');
  queue.push({ pointerId: 2, phase: 'down', x: 0.8, y: 0.5 }, 'blow');
  queue.take(camera);
  queue.cancelHeld();
  queue.cancelHeld();
  expect(queue.take(camera).map(({ pointerId, phase, tool }) => [pointerId, phase, tool]))
    .toEqual([[1, 'cancel', 'grab'], [2, 'cancel', 'blow']]);
  expect(queue.heldTool()).toBeNull();
});

it('keeps the first view on a wide screen, and stands further back on a narrow one', () => {
  expect(orbit().camera.position.toArray().map((value) => Number(value.toFixed(6)))).toEqual([0.7, 0.9, 2.9]);
  expect(orbit(390 / 844).camera.position.length()).toBeGreaterThan(orbit().camera.position.length() * 1.5);
});

it('moves the object into the free part of the screen, and back', () => {
  const { camera, view, centre } = orbit(1280 / 900);
  const distance = camera.position.length();
  view.uncover({ bottom: 0, right: 0.25 });
  expect(centre().x).toBeLessThan(-0.1);
  view.uncover({ bottom: 0.56, right: 0 });
  // The middle of the upper 44%.
  expect(centre().y).toBeCloseTo(0.56, 2);
  view.uncover({ bottom: 0, right: 0 });
  expect(centre().length()).toBeLessThan(1);
  expect(centre().x).toBeCloseTo(0, 6);
  expect(camera.position.length()).toBeCloseTo(distance, 6);
});

it('leaves the object alone when the panel is beside it', () => {
  const { view, centre } = orbit(1920 / 1080);
  view.uncover({ bottom: 0, right: 0.17 });
  expect(centre().x).toBeCloseTo(0, 6);
});

it('stops before the poles and at both ends of the zoom', () => {
  const { camera, view } = orbit();
  view.turn(0, -99);
  view.zoom(1e6);
  view.update(1);
  expect(camera.position.length()).toBeCloseTo(9, 5);
  expect(Math.hypot(camera.position.x, camera.position.z)).toBeGreaterThan(0.1);
  view.zoom(1e-6);
  view.update(1);
  expect(camera.position.length()).toBeCloseTo(1.7, 5);
});

it('converts colours there and back, and reads what people type', () => {
  for (const colour of ['#000000', '#ffffff', '#5a1fd1', '#ff7a3d', '#0a0b0c', '#00ff80'] as const) expect(toHex(toHsv(colour))).toBe(colour);
  expect(['#ABC', ' 5a1fd1 ', 'red', '#12345', ''].map(parseHex)).toEqual(['#aabbcc', '#5a1fd1', null, null, null]);
});
