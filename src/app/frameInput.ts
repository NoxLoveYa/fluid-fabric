// Turns pointers on the canvas and the world settings into what the simulation expects each frame.

import { Vector3, type PerspectiveCamera } from 'three/webgpu';
import type { Settings } from '../contracts/settings';
import type { PointerSample, SimTool, Vec3 } from '../contracts/simulation';
import type { ScreenPointer, UiTool } from '../contracts/testHook';

const DEGREES = Math.PI / 180;

/** Gravity as the tilted scene feels it. Tilting forward pulls toward the viewer, tilting sideways to the right. */
export function gravityOf(settings: Readonly<Settings>): Vec3 {
  const { x, y, z } = new Vector3(0, -settings['world.gravity'], 0)
    .applyAxisAngle(new Vector3(1, 0, 0), -settings['world.tiltX'] * DEGREES)
    .applyAxisAngle(new Vector3(0, 0, 1), settings['world.tiltZ'] * DEGREES);
  return [x, y, z];
}

interface Entry {
  readonly pointer: ScreenPointer;
  readonly tool: SimTool;
  readonly pressure: number;
}
/** The pointer of the pour that the app does by itself. See openingPour.ts. */
export const OPENING_POINTER = 9001;
const idOf = (pointer: ScreenPointer) => pointer.pointerId ?? 1;

/** Collects pointer events between frames. A held pointer gives exactly one 'move' in every frame after its 'down'. */
export class PointerQueue {
  private queued: Entry[] = [];
  private readonly held = new Map<number, Entry>();

  /** Ends every held pointer where it was last seen. */
  cancelHeld(): void {
    for (const { pointer, tool } of [...this.held.values()]) this.push({ ...pointer, phase: 'cancel' }, tool);
  }

  holds(pointerId: number): boolean {
    return this.held.has(pointerId);
  }

  /** The tool of a pointer that the visitor holds down, or null. */
  heldTool(): SimTool | null {
    return [...this.held].find(([id]) => id !== OPENING_POINTER)?.[1].tool ?? null;
  }

  /** 'tilt' and 'orbit' never reach the simulation. A held pointer keeps the tool that it went down with. */
  push(pointer: ScreenPointer, tool: UiTool, pressure = 1): void {
    const id = idOf(pointer);
    const held = this.held.get(id);
    if (pointer.phase === 'down' || pointer.phase === 'hover') {
      if (tool === 'tilt' || tool === 'orbit') return;
      const entry = { pointer, tool, pressure };
      if (pointer.phase === 'down') this.held.set(id, entry);
      this.enqueue(entry);
      return;
    }
    if (!held) return;
    const entry = { pointer, tool: held.tool, pressure };
    this.enqueue(entry);
    if (pointer.phase === 'move') this.held.set(id, entry);
    else this.held.delete(id);
  }

  /** The samples of this frame in time order. */
  take(camera: PerspectiveCamera): PointerSample[] {
    const entries = this.queued.splice(0);
    const seen = new Set(entries.map(({ pointer }) => idOf(pointer)));
    for (const [id, entry] of this.held) {
      if (!seen.has(id)) entries.push({ ...entry, pointer: { ...entry.pointer, phase: 'move' } });
    }
    camera.updateMatrixWorld();
    return entries.map(({ pointer, tool, pressure }) => {
      const origin = camera.getWorldPosition(new Vector3());
      const direction = new Vector3(pointer.x * 2 - 1, 1 - pointer.y * 2, 0.5).unproject(camera).sub(origin).normalize();
      return {
        pointerId: idOf(pointer), tool, phase: pointer.phase,
        origin: origin.toArray(), direction: direction.toArray(), pressure,
      };
    });
  }

  /** A mouse can report faster than the screen draws, so a newer move replaces the waiting one. */
  private enqueue(entry: Entry): void {
    const last = this.queued.findLastIndex(({ pointer }) => idOf(pointer) === idOf(entry.pointer));
    if (entry.pointer.phase === 'move' && this.queued[last]?.pointer.phase === 'move') this.queued[last] = entry;
    else this.queued.push(entry);
  }
}
