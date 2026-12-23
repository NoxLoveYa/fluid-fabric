// The view, the pointer, the saves, the stored files and the title, each on its own.

import { PerspectiveCamera } from 'three/webgpu';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetFiles } from '../../../src/app/assets';
import { PointerQueue } from '../../../src/app/frameInput';
import { OrbitCamera } from '../../../src/app/orbitCamera';
import { DAMAGED_KEY, lookPatch, SavedLooks } from '../../../src/app/persistence';
import { PRESETS } from '../../../src/app/presets';
import { SceneInput } from '../../../src/app/sceneInput';
import { SAVES_KEY, type SavedLook } from '../../../src/contracts/persistence';
import { defaultSettings } from '../../../src/contracts/settings';
import { titleColour } from '../../../src/ui/titleColour';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function orbit(aspect: number) {
  const camera = new PerspectiveCamera(40, aspect, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  const view = new OrbitCamera(camera, () => true);
  view.resize(aspect);
  const distance = () => {
    view.update(1);
    return camera.position.length();
  };
  return { view, distance };
}

it('does not end up inside the object when a zoomed-in phone is rotated', () => {
  const { view, distance } = orbit(390 / 844);
  view.zoom(0.01);
  expect(distance()).toBeCloseTo(1.7);
  view.resize(844 / 390);
  expect(distance()).toBeGreaterThanOrEqual(1.7 - 1e-9);
});

it('ignores covered shares that are no numbers', () => {
  const { view, distance } = orbit(16 / 9);
  const before = distance();
  view.uncover({ bottom: Infinity, right: Number.NaN });
  view.resize(16 / 9);
  expect(distance()).toBeCloseTo(before);
});

it('lets go of a tool whose release was missed, when the mouse moves with no button', () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const scene = {
    clientWidth: 100, clientHeight: 100, setPointerCapture() {},
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  } as unknown as HTMLElement;
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('document', { addEventListener() {} });
  const queue = new PointerQueue();
  new SceneInput(scene, { queue, camera: {} as OrbitCamera, store: {} as never, state: { values: { tool: 'grab' } } as never });
  const event = (buttons: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons, clientX: 50, clientY: 50 });
  handlers.get('pointerdown')!(event(1));
  queue.take(new PerspectiveCamera());
  handlers.get('pointermove')!(event(0));
  expect(queue.take(new PerspectiveCamera()).map(({ phase }) => phase)).toContain('up');
  expect(queue.heldTool()).toBeNull();
});

it('zooms with plus and minus, and leaves them to the shortcuts on a number key after a click', () => {
  const handlers = new Map<string, (event: unknown) => void>();
  let keyboard = false;
  const scene = {
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
    classList: { contains: () => keyboard },
  } as unknown as HTMLElement;
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('document', { addEventListener() {} });
  const zoom = vi.fn();
  new SceneInput(scene, { queue: new PointerQueue(), camera: { zoom } as never, store: {} as never, state: {} as never });
  const press = (key: string, code: string) => handlers.get('keydown')!({ key, code, preventDefault() {} });
  press('+', 'Equal');
  press('-', 'Minus');
  expect(zoom.mock.calls.map(([factor]) => factor > 1)).toEqual([false, true]);
  press('-', 'Digit6');
  expect(zoom).toHaveBeenCalledTimes(2);
  keyboard = true;
  press('-', 'Digit6');
  expect(zoom).toHaveBeenCalledTimes(3);
});

const look: SavedLook = { id: 'a', name: 'Look 1', savedAt: '', patch: {} };
it.each(['{', '{"a":1}', JSON.stringify([look, { id: 7 }])])('keeps a copy of %s before a save replaces it', (damaged) => {
  const storage = new Map([[SAVES_KEY, damaged]]);
  const saves = new SavedLooks(() => ({ getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value) }));
  expect(saves.put(look)).toBeNull();
  expect(saves.put({ ...look, id: 'b' })).toBeNull();
  expect(storage.get(DAMAGED_KEY)).toBe(damaged);
});

it('makes no copy of a list that reads in full', () => {
  const storage = new Map([[SAVES_KEY, JSON.stringify([look])]]);
  const saves = new SavedLooks(() => ({ getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value) }));
  saves.put({ ...look, id: 'b' });
  expect(storage.has(DAMAGED_KEY)).toBe(false);
});

it('starts without the files when the storage never answers', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB', { open: () => ({}) });
  let restored = false;
  void new AssetFiles().restore().then(() => (restored = true));
  await vi.advanceTimersByTimeAsync(2000);
  expect(restored).toBe(true);
});

/** The contrast as WCAG measures it. */
function contrast(first: string, second: string): number {
  const light = (hex: string) => [1, 3, 5].reduce((sum, at, i) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return sum + (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]!;
  }, 0.05);
  const [low, high] = [light(first), light(second)].sort((a, b) => a - b);
  return high! / low!;
}

it.each(PRESETS.map((preset) => [preset.name, preset.patch] as const))('the title can be read on %s', (_name, patch) => {
  const settings = { ...defaultSettings(), ...lookPatch(patch) };
  const behind = settings[settings['background.mode'] === 'gradient' ? 'background.colorB' : 'background.colorA'];
  expect(contrast(titleColour(settings)!, behind)).toBeGreaterThanOrEqual(4.5);
});

it('colours the title by the corner of a gradient, and not over a picture', () => {
  const gradient = { ...defaultSettings(), 'background.mode': 'gradient', 'background.colorA': '#ffffff', 'background.colorB': '#000000' } as const;
  expect(titleColour(gradient)).toBe('#f3f0f4');
  expect(titleColour({ ...gradient, 'background.mode': 'image' })).toBeNull();
});
