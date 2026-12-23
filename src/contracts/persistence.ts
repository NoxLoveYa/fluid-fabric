// file: src/contracts/persistence.ts
import type { SettingsPatch } from './settings';

export const SHARE_VERSION = 1;
export const SAVES_KEY = 'fluid-fabric.saves.v1';

export type AssetSlot = 'objectModel' | 'backgroundImage' | 'objectDecal' | 'fabricDecal';

/** `patch` holds only the differences from the defaults. */
export interface SavedLook {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly patch: SettingsPatch;
}
export interface Preset {
  readonly id: string;
  readonly name: string;
  readonly patch: SettingsPatch;
}
