// What leaves and enters the app as text: differences from the defaults, and the looks that are saved in this browser.
// Everything that comes in is treated as foreign, also from the app's own storage.

import { SAVES_KEY, type AssetSlot, type SavedLook } from '../contracts/persistence';
import {
  defaultSettings, SETTINGS_SCHEMA, type SettingDef, type SettingKey, type Settings, type SettingsPatch,
} from '../contracts/settings';

const SCHEMA = Object.entries(SETTINGS_SCHEMA) as [SettingKey, SettingDef][];
const DEFAULTS = defaultSettings();
export const NAME_LENGTH = 40;
export const MAX_SAVES = 60;

/** Only the settings that differ from the defaults. */
export function differences(settings: Readonly<Settings>): SettingsPatch {
  return Object.fromEntries(SCHEMA.map(([key]) => [key, settings[key]]).filter(([key, value]) => value !== DEFAULTS[key as SettingKey]));
}

/** Keeps the known keys. Numbers are clamped, and a value that makes no sense becomes the default. */
export function cleanPatch(input: unknown): SettingsPatch {
  if (typeof input !== 'object' || input === null) return {};
  const patch: Record<string, string | number> = {};
  for (const [key, def] of SCHEMA) if (Object.hasOwn(input, key)) patch[key] = clean(def, (input as Record<string, unknown>)[key]);
  return patch as SettingsPatch;
}

function clean(def: SettingDef, value: unknown): string | number {
  switch (def.kind) {
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? Math.min(def.max, Math.max(def.min, value)) : def.default;
    case 'color': return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : def.default;
    case 'choice': return def.options.find((option) => option === value) ?? def.default;
  }
}

/** Quality belongs to the machine, and the tool and the speed belong to the hand. No look changes them. */
const isLook = (key: SettingKey) => !key.startsWith('quality.') && !key.startsWith('tool.') && key !== 'world.timeScale';

/** The patch that turns any scene into this look. What the look does not name goes back to its default. */
export function lookPatch(patch: SettingsPatch): SettingsPatch {
  return Object.fromEntries(SCHEMA.filter(([key]) => isLook(key)).map(([key]) => [key, patch[key] ?? DEFAULTS[key]]));
}

/** The settings that need a file from the user, with the file and what stands in for it. */
export const FILE_SETTINGS = [
  { key: 'object.kind', needs: 'upload', instead: 'knot', slot: 'objectModel' },
  { key: 'background.mode', needs: 'image', instead: 'gradient', slot: 'backgroundImage' },
  { key: 'decal.object.pattern', needs: 'image', instead: 'none', slot: 'objectDecal' },
  { key: 'decal.fabric.pattern', needs: 'image', instead: 'none', slot: 'fabricDecal' },
] as const satisfies readonly { key: SettingKey; needs: string; instead: string; slot: AssetSlot }[];

/** Replaces what needs a file that is not there, and says whether there was any. */
export function withoutFiles(patch: SettingsPatch, has: (slot: AssetSlot) => boolean): { patch: SettingsPatch; missing: boolean } {
  const absent = FILE_SETTINGS.filter(({ key, needs, slot }) => patch[key] === needs && !has(slot));
  return { patch: { ...patch, ...Object.fromEntries(absent.map(({ key, instead }) => [key, instead])) }, missing: absent.length > 0 };
}

// ---------- saves ----------

/** Control characters go, and so do the marks that turn the direction of the text around them. */
export const cleanName = (name: string) => name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_LENGTH);

function cleanSave(input: unknown): SavedLook | null {
  const { id, name, savedAt, patch } = (input ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || typeof name !== 'string' || typeof patch !== 'object' || patch === null) return null;
  return { id, name: cleanName(name) || 'Untitled', savedAt: typeof savedAt === 'string' ? savedAt : '', patch: cleanPatch(patch) };
}

/** Damaged entries are left out. */
export function parseSaves(text: string | null): SavedLook[] {
  try {
    const list: unknown = JSON.parse(text ?? '[]');
    const saves = Array.isArray(list) ? list.map(cleanSave).filter((save) => save !== null) : [];
    return [...new Map(saves.map((save) => [save.id, save])).values()].slice(0, MAX_SAVES);
  } catch {
    return [];
  }
}

export type SaveProblem = 'full' | 'blocked';

/** Where a list that cannot be read in full is kept, before the next write replaces it. */
export const DAMAGED_KEY = `${SAVES_KEY}.damaged`;

/** True when reading the text loses nothing. */
function isWhole(text: string): boolean {
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) && parseSaves(text).length === list.length;
  } catch {
    return false;
  }
}

/** The saves of this browser. They are read again before every change, because another tab can have changed them. */
export class SavedLooks {
  constructor(private readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStorage) {}

  list(): SavedLook[] {
    try {
      return parseSaves(this.storage().getItem(SAVES_KEY));
    } catch {
      return [];
    }
  }

  /** Newest first. Returns why nothing was written, or null. */
  put(look: SavedLook): SaveProblem | null {
    const saves = this.list();
    const known = saves.some(({ id }) => id === look.id);
    if (!known && saves.length >= MAX_SAVES) return 'full';
    return this.write(known ? saves.map((save) => (save.id === look.id ? look : save)) : [look, ...saves]);
  }

  remove(id: string): SaveProblem | null {
    return this.write(this.list().filter((save) => save.id !== id));
  }

  private write(saves: readonly SavedLook[]): SaveProblem | null {
    try {
      const before = this.storage().getItem(SAVES_KEY);
      // Once: the first copy is the one that holds the most.
      if (before !== null && !isWhole(before) && this.storage().getItem(DAMAGED_KEY) === null) this.storage().setItem(DAMAGED_KEY, before);
      this.storage().setItem(SAVES_KEY, JSON.stringify(saves));
      return null;
    } catch (error) {
      return error instanceof DOMException && error.name === 'QuotaExceededError' ? 'full' : 'blocked';
    }
  }
}
