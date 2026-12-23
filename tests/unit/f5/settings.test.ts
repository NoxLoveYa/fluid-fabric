import { expect, it } from 'vitest';
import { choicePatch, defaultOf, SettingsStore, snap } from '../../../src/app/settingsStore';
import { defaultSettings, FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type NumberDef, type SettingKey } from '../../../src/contracts/settings';
import { labelOf, sections } from '../../../src/ui/panel/layout';

it('collects changes until the next frame takes them, once', () => {
  const store = new SettingsStore();
  expect(store.takeChanged()).toBeNull();
  store.patch({ 'pour.speed': 2 });
  store.patch({ 'pour.speed': 2.5, 'pour.radius': store.values['pour.radius'] });
  store.patch({ 'fabric.color': '#112233' });
  expect([...store.takeChanged()!]).toEqual(['pour.speed', 'fabric.color']);
  expect(store.takeChanged()).toBeNull();
});

it('tells listeners what really changed', () => {
  const store = new SettingsStore();
  const seen: SettingKey[][] = [];
  const stop = store.subscribe((changed) => seen.push([...changed]));
  store.patch({ 'world.gravity': store.values['world.gravity'] });
  store.patch({ 'world.gravity': 1, 'world.tiltX': 5 });
  stop();
  store.patch({ 'world.gravity': 2 });
  expect(seen).toEqual([['world.gravity', 'world.tiltX']]);
});

it('gives a fabric its own look, and takes that look as the default', () => {
  const store = new SettingsStore();
  store.patch(choicePatch('fabric.type', 'latex'));
  expect(store.values).toMatchObject({ ...FABRIC_TYPE_PATCH.latex, 'fabric.type': 'latex' });
  for (const [key, value] of Object.entries(FABRIC_TYPE_PATCH.latex)) expect(defaultOf(key as SettingKey, store.values)).toBe(value);
  expect(defaultOf('fabric.type', store.values)).toBe(defaultSettings()['fabric.type']);
});

it('puts every number on a step inside its range', () => {
  for (const [key, def] of Object.entries(SETTINGS_SCHEMA)) {
    if (def.kind !== 'number') continue;
    expect(snap(def, def.default), key).toBeCloseTo(def.default, 6);
    expect(snap(def, -1e9), key).toBe(def.min);
    expect(snap(def, 1e9), key).toBeLessThanOrEqual(def.max);
  }
  expect(snap({ min: 0, max: 1, step: 0.1 } as NumberDef, 0.34)).toBe(0.3);
});

it('has one place in the panel for every setting, also for one that the layout does not know', () => {
  const placed = sections().flatMap(({ blocks }) => blocks.flatMap(({ keys }) => keys));
  expect([...placed].sort()).toEqual(Object.keys(SETTINGS_SCHEMA).sort());
  expect(placed.filter((key) => !/\S/.test(labelOf(key)))).toEqual([]);
  const more = sections({ 'light.haze': { group: 'light' } });
  expect(more.find(({ group }) => group === 'light')!.blocks.at(-1)!.keys).toEqual(['light.haze']);
});
