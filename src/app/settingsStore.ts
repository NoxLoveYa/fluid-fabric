// The one copy of the settings. The interface writes to it at any time, and the frame loop reads the changes once per frame.

import {
  defaultSettings, FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type FabricType, type NumberDef, type SettingKey, type Settings,
  type SettingsPatch,
} from '../contracts/settings';

export type SettingsListener = (changed: ReadonlySet<SettingKey>, before: Readonly<Settings>) => void;

export class SettingsStore {
  /** Always the same object, so it can be passed around. Write through `patch` only. */
  readonly values: Readonly<Settings> = defaultSettings();
  private pending = new Set<SettingKey>();
  private readonly listeners = new Set<SettingsListener>();

  /** Tells the listeners at once, and keeps the keys that really changed for the next frame. */
  patch(patch: SettingsPatch): void {
    const before = { ...this.values };
    Object.assign(this.values, patch);
    const changed = new Set((Object.keys(patch) as SettingKey[]).filter((key) => this.values[key] !== before[key]));
    if (changed.size === 0) return;
    for (const key of changed) this.pending.add(key);
    for (const listener of this.listeners) listener(changed, before);
  }

  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The keys that changed since the last call, or null when there are none. */
  takeChanged(): ReadonlySet<SettingKey> | null {
    if (this.pending.size === 0) return null;
    const changed = this.pending;
    this.pending = new Set();
    return changed;
  }
}

/** What "back to the default" means: a fabric value goes back to the look of the chosen fabric. */
export function defaultOf<K extends SettingKey>(key: K, settings: Readonly<Settings>): Settings[K] {
  const ofFabric = key === 'fabric.type' ? undefined : FABRIC_TYPE_PATCH[settings['fabric.type']][key];
  return (ofFabric ?? SETTINGS_SCHEMA[key].default) as Settings[K];
}

/** The patch for a choice that a user makes. A fabric brings its own look with it. */
export function choicePatch(key: SettingKey, value: string): SettingsPatch {
  const look = key === 'fabric.type' ? FABRIC_TYPE_PATCH[value as FabricType] : {};
  return { ...look, [key]: value };
}

/** Puts a number on the nearest step inside its range. */
export function snap({ min, max, step }: NumberDef, value: number): number {
  const steps = Math.round((Math.min(max, Math.max(min, value)) - min) / step);
  return Number(Math.min(max, min + steps * step).toFixed(6));
}
