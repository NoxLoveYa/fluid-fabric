// What the interface shows but no setting stores: the tool in hand, pause, and what can be undone.

import type { UiTool } from '../contracts/testHook';

export interface AppValues {
  readonly tool: UiTool;
  readonly paused: boolean;
  /** Tear strokes that can be undone. */
  readonly undoDepth: number;
  readonly interfaceHidden: boolean;
  /** True while a pointer turns gravity. */
  readonly tilting: boolean;
}

export class AppState {
  private current: AppValues = { tool: 'pour', paused: false, undoDepth: 0, interfaceHidden: false, tilting: false };
  private readonly listeners = new Set<(values: AppValues, before: AppValues) => void>();

  get values(): AppValues {
    return this.current;
  }

  update(patch: Partial<AppValues>): void {
    const before = this.current;
    if ((Object.keys(patch) as (keyof AppValues)[]).every((key) => patch[key] === before[key])) return;
    this.current = { ...before, ...patch };
    for (const listener of this.listeners) listener(this.current, before);
  }

  /** Calls the listener now and after every change. */
  watch(listener: (values: AppValues, before: AppValues) => void): void {
    this.listeners.add(listener);
    listener(this.current, this.current);
  }
}
