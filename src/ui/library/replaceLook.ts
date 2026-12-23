// One key or one click replaces every look setting, so each of them offers the way back.

import { differences, lookPatch } from '../../app/persistence';
import type { SettingsStore } from '../../app/settingsStore';
import type { SettingKey, SettingsPatch } from '../../contracts/settings';
import { notify } from '../screens';

interface Said {
  /** What the notice says beside "Undo". */
  readonly message: string;
  /** The message must be read, also when the look stays as it is. */
  readonly problem?: boolean;
  readonly stays?: boolean;
}

export function replaceLook(store: SettingsStore, patch: SettingsPatch, { message, problem = false, stays = false }: Said): void {
  const before = lookPatch(differences(store.values));
  const changes = Object.entries(patch).some(([key, value]) => store.values[key as SettingKey] !== value);
  store.patch(patch);
  if (changes) notify(message, { stays, action: { label: 'Undo', run: () => store.patch(before) } });
  else if (problem) notify(message, { stays });
}
