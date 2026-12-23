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

/** Collects pointer events between frames, and repeats a held pointer once in every frame without an event. */
export class PointerQueue {
  private queued: { pointer: ScreenPointer; tool: SimTool }[] = [];
  private readonly held = new Map<number, { pointer: ScreenPointer; tool: SimTool }>();

  /** 'tilt' and 'orbit' never reach the simulation. A held pointer keeps the tool that it went down with. */
  push(pointer: ScreenPointer, tool: UiTool): void {
    const id = pointer.pointerId ?? 1;
    const held = this.held.get(id);
    if (pointer.phase === 'down' || pointer.phase === 'hover') {
      if (tool === 'tilt' || tool === 'orbit') return;
      const entry = { pointer, tool };
      if (pointer.phase === 'down') this.held.set(id, entry);
      this.queued.push(entry);
      return;
    }
    if (!held) return;
    this.queued.push({ pointer, tool: held.tool });
    if (pointer.phase === 'move') this.held.set(id, { pointer, tool: held.tool });
    else this.held.delete(id);
  }

  /** The samples of this frame in time order. */
  take(camera: PerspectiveCamera): PointerSample[] {
    const entries = this.queued.splice(0);
    const seen = new Set(entries.map(({ pointer }) => pointer.pointerId ?? 1));
    for (const [id, { pointer, tool }] of this.held) {
      if (!seen.has(id)) entries.push({ pointer: { ...pointer, phase: 'move' }, tool });
    }
    camera.updateMatrixWorld();
    return entries.map(({ pointer, tool }) => {
      const origin = camera.getWorldPosition(new Vector3());
      const direction = new Vector3(pointer.x * 2 - 1, 1 - pointer.y * 2, 0.5).unproject(camera).sub(origin).normalize();
      return {
        pointerId: pointer.pointerId ?? 1, tool, phase: pointer.phase,
        origin: origin.toArray(), direction: direction.toArray(), pressure: 1,
      };
    });
  }
}
