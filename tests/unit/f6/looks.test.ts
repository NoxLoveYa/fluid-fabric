import { expect, it } from 'vitest';
import { cleanPatch, differences, lookPatch, NAME_LENGTH, parseSaves, SavedLooks, withoutFiles } from '../../../src/app/persistence';
import { PRESETS } from '../../../src/app/presets';
import { contrast, createRandom, createRandomiser, MIN_CONTRAST } from '../../../src/app/randomise';
import { decodeLink, encodeLink } from '../../../src/app/share';
import {
  defaultSettings, FABRIC_TYPES, FLUID_IDS, RANDOMISE_GROUPS, SETTINGS_SCHEMA, type SettingDef, type SettingKey, type Settings,
} from '../../../src/contracts/settings';

const SCHEMA = Object.entries(SETTINGS_SCHEMA) as [SettingKey, SettingDef][];

/** Any settings that the panel could hold. About half of the keys stay at their default. */
function anySettings(random: () => number): Settings {
  const out: Record<string, string | number> = { ...defaultSettings() };
  for (const [key, def] of SCHEMA) {
    if (random() < 0.5) continue;
    if (def.kind === 'number') out[key] = def.min + random() * (def.max - def.min);
    else if (def.kind === 'choice') out[key] = def.options[Math.floor(random() * def.options.length)]!;
    else out[key] = `#${Math.floor(random() * 2 ** 24).toString(16).padStart(6, '0')}`;
  }
  return out as unknown as Settings;
}
const link = async (json: string) => {
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return `#s=1.${Buffer.from(await new Response(stream).arrayBuffer()).toString('base64url')}`;
};

// ---------- link ----------

it('brings 1,000 random settings through a link unchanged', { timeout: 60_000 }, async () => {
  const random = createRandom(7);
  // Side by side: one after another, the waits for the compressor add up past the limit on a busy or small machine.
  await Promise.all(Array.from({ length: 1000 }, () => anySettings(random)).map(async (settings) => {
    const hash = await encodeLink(settings);
    expect(hash).toMatch(/^#s=1\.[\w-]*$/);
    expect({ ...defaultSettings(), ...(await decodeLink(hash) as object) }).toEqual(settings);
  }));
});

it('takes a damaged link for damaged, and no link for none', async () => {
  const good = await encodeLink({ ...defaultSettings(), 'fabric.color': '#123456', 'pour.speed': 2 });
  for (const hash of [
    good.slice(0, -4), `${good.slice(0, 12)}!!${good.slice(14)}`, good.replace('#s=1.', '#s=2.'), '#s=1.', '#s=',
    await link('[1,2]'), await link('null'), await link('"text"'), await link('{'), `#s=1.${'A'.repeat(20_000)}`,
    // Small as a link, 5 MB when it is unpacked.
    await link(`{"x":"${'0'.repeat(5_000_000)}"}`),
  ]) expect(await decodeLink(hash), hash.slice(0, 40)).toBe('damaged');
  expect(await decodeLink('')).toBeNull();
  expect(await decodeLink('#top')).toBeNull();
});

it('clamps numbers, drops unknown keys, and replaces what makes no sense', async () => {
  const patch = await decodeLink(await link(JSON.stringify({
    'pour.speed': 1e9, 'world.tiltX': -999, 'post.bloom': null, 'tool.radius': '0.1', 'fabric.type': 'chainmail',
    'fabric.color': 'url(https://example.com)', 'object.color': '#ABCDEF', 'light.haze': 1, constructor: 1,
  }).replace('{', '{"__proto__":{"pour.height":1},')));
  const { default: bloom } = SETTINGS_SCHEMA['post.bloom'];
  expect(patch).toEqual({
    'pour.speed': 3, 'world.tiltX': -180, 'post.bloom': bloom, 'tool.radius': SETTINGS_SCHEMA['tool.radius'].default,
    'fabric.type': 'fishnet', 'fabric.color': SETTINGS_SCHEMA['fabric.color'].default, 'object.color': '#abcdef',
  });
  expect(Object.getPrototypeOf(patch)).toBe(Object.prototype);
});

it('puts a stand-in where a file is missing', () => {
  const look = { 'object.kind': 'upload', 'background.mode': 'image', 'decal.object.pattern': 'image', 'pour.speed': 1 } as const;
  expect(withoutFiles(look, () => false)).toEqual({
    patch: { 'object.kind': 'knot', 'background.mode': 'gradient', 'decal.object.pattern': 'none', 'pour.speed': 1 }, missing: true,
  });
  expect(withoutFiles(look, () => true)).toEqual({ patch: look, missing: false });
});

// ---------- looks and saves ----------

it('turns any scene into the look, and leaves quality, tool and speed alone', () => {
  const patch = lookPatch({ 'pour.speed': 2, 'quality.tier': 'high', 'tool.radius': 0.3 });
  expect(patch['pour.speed']).toBe(2);
  expect(patch['post.bloom']).toBe(SETTINGS_SCHEMA['post.bloom'].default);
  for (const key of ['quality.tier', 'tool.radius', 'tool.strength', 'world.timeScale'] as const) expect(patch).not.toHaveProperty([key]);
});

const look = (id: string, name = 'One') => ({ id, name, savedAt: '2026-01-01T00:00:00Z', patch: { 'pour.speed': 2 } });
function memory(limit = Infinity) {
  let text: string | null = null;
  return {
    getItem: () => text,
    setItem(_key: string, value: string) {
      if (value.length > limit) throw new DOMException('full', 'QuotaExceededError');
      text = value;
    },
  };
}

it('keeps saves, newest first, and replaces one with the same id', () => {
  const store = memory();
  const saves = new SavedLooks(() => store);
  expect([saves.put(look('a')), saves.put(look('b')), saves.put(look('a', 'Two'))]).toEqual([null, null, null]);
  expect(saves.list().map(({ id, name }) => [id, name])).toEqual([['b', 'One'], ['a', 'Two']]);
  expect(saves.remove('b')).toBeNull();
  expect(new SavedLooks(() => store).list()).toEqual([look('a', 'Two')]);
});

it('says why a save failed, and keeps the ones before it', () => {
  const store = memory(200);
  const saves = new SavedLooks(() => store);
  expect(saves.put(look('a'))).toBeNull();
  expect(saves.put(look('b', 'x'.repeat(200)))).toBe('full');
  expect(saves.list()).toHaveLength(1);
  const blocked = new SavedLooks(() => {
    throw new DOMException('no', 'SecurityError');
  });
  expect([blocked.list(), blocked.put(look('a'))]).toEqual([[], 'blocked']);
});

it('reads what it can from damaged storage', () => {
  for (const text of ['', '{', '{}', '7', 'null']) expect(parseSaves(text)).toEqual([]);
  const saves = parseSaves(JSON.stringify([
    null, 5, { id: 'a' }, { ...look('b'), patch: { 'pour.speed': 99, evil: 1 } }, look('b', 'twin'), look('', 'no id'),
    look('c', `  <img onerror=x>\u202e\n${'y'.repeat(99)}`),
  ]));
  expect(saves.map(({ id }) => id)).toEqual(['b', 'c']);
  expect(saves[1]!.name).toMatch(/^<img onerror=x> y+$/);
  expect(saves[1]!.name).toHaveLength(NAME_LENGTH);
});

// ---------- presets ----------

it('has eleven valid presets that use every fluid, fabric and object', () => {
  expect(PRESETS).toHaveLength(11);
  const used = (key: SettingKey) => [...new Set(PRESETS.map(({ patch }) => patch[key]))].sort();
  expect(used('pour.fluid')).toEqual([...FLUID_IDS].sort());
  expect(used('fabric.type')).toEqual([...FABRIC_TYPES].sort());
  expect(used('object.kind')).toEqual(['balloonDog', 'knot', 'sphere', 'statue', 'vase']);
  for (const { id, patch } of PRESETS) {
    expect(cleanPatch(patch), id).toEqual(patch);
    expect(contrast(patch['fabric.color']!, patch['object.color']!), id).toBeGreaterThan(1.15);
  }
  for (const list of [PRESETS.map(({ id }) => id), PRESETS.map(({ name }) => name), PRESETS.map(({ patch }) => patch['background.colorA'])]) {
    expect(new Set(list).size).toBe(11);
  }
});

it('draws three presets in the toon style, and leaves it with every other one', () => {
  const styles = PRESETS.map(({ patch }) => lookPatch(patch)['style.mode']);
  expect(styles).toEqual([...Array(8).fill('realistic'), ...Array(3).fill('toon')]);
});

// ---------- randomise ----------

it('gives readable looks inside its groups, and never the same idea twice in a row', { timeout: 60_000 }, () => {
  const keys = SCHEMA.filter(([, { group }]) => RANDOMISE_GROUPS.includes(group)).map(([key]) => key).sort();
  for (let seed = 1; seed <= 40; seed++) {
    const next = createRandomiser(createRandom(seed));
    let last = next();
    for (let i = 0; i < 50; i++) {
      const look = next();
      expect(Object.keys(look).sort()).toEqual(keys);
      expect(cleanPatch(look)).toEqual(look);
      expect([look['object.kind'], look['background.mode'], look['decal.object.pattern'], look['decal.fabric.pattern']]).not.toContain('image');
      expect(look['object.kind']).not.toBe('upload');
      for (const key of ['background.colorA', 'background.colorB', 'object.color'] as const) {
        expect(contrast(look['fabric.color']!, look[key]!), `seed ${seed}, look ${i}, ${key}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
      }
      expect(look['object.kind']).not.toBe(last['object.kind']);
      expect(look['fabric.type']).not.toBe(last['fabric.type']);
      last = look;
    }
  }
});

it('gives the same looks for the same seed', () => {
  const [a, b, c] = [5, 5, 6].map((seed) => createRandomiser(createRandom(seed))());
  expect(a).toEqual(b);
  expect(a).not.toEqual(c);
  expect(differences({ ...defaultSettings(), ...a })).not.toEqual({});
});

it('keeps objects away from the colours of skin', { timeout: 60_000 }, () => {
  const next = createRandomiser(createRandom(21));
  const looks = [...PRESETS.map(({ patch }) => patch), ...Array.from({ length: 1000 }, next)];
  for (const { 'object.color': colour } of looks) {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour!.slice(at, at + 2), 16)) as [number, number, number];
    const hue = r > g && g >= b ? (60 * (g - b)) / (r - b) : null;
    const saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b);
    expect(hue !== null && hue > 8 && hue < 38 && saturation > 0.22 && saturation < 0.75 && r > 70, colour).toBe(false);
  }
});
