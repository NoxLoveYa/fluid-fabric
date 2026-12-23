// Real mouse, pen and touch events on the scene. The six simulation tools go to the PointerQueue; orbit, tilt and zoom
// end here.

import type { SettingsPatch } from '../contracts/settings';
import type { PointerPhase } from '../contracts/simulation';
import type { ScreenPointer, UiTool } from '../contracts/testHook';
import type { AppState } from './appState';
import type { PointerQueue } from './frameInput';
import type { OrbitCamera } from './orbitCamera';
import type { SettingsStore } from './settingsStore';

/** Radians for a drag across the full height of the scene. */
const TURN = Math.PI;
/** Degrees for a drag across the full height of the scene. */
const TILT = 120;
const KEY_STEP = 0.06;
const RIGHT_BUTTON = 2;
const LINE_PIXELS = 16;
/** The pointer that Enter holds down in the middle of the scene. */
const KEY_POINTER = 9002;
const ZOOM_STEP = 1.15;

interface Point {
  readonly x: number;
  readonly y: number;
}
type Drag = Point & { readonly tool: 'tilt' | 'orbit' };

interface Parts {
  readonly queue: PointerQueue;
  readonly camera: OrbitCamera;
  readonly store: SettingsStore;
  readonly state: AppState;
}

export class SceneInput {
  /** Pointers that orbit or tilt, by id, with their last position in scene heights. */
  private readonly drags = new Map<number, Drag>();
  /** Fingers on the scene, in pixels. */
  private readonly fingers = new Map<number, Point>();
  /** From the second finger until the last one is lifted, no finger is a tool. */
  private pinching = false;
  /** Tilt between whole degrees, which the settings round away. */
  private tilt: { x: number; z: number } | null = null;
  private keyHeld = false;

  constructor(private readonly scene: HTMLElement, private readonly parts: Parts) {
    scene.addEventListener('pointerdown', (event) => this.down(event));
    scene.addEventListener('pointermove', (event) => this.move(event));
    scene.addEventListener('pointerup', (event) => this.end(event, 'up'));
    scene.addEventListener('pointercancel', (event) => this.end(event, 'cancel'));
    scene.addEventListener('contextmenu', (event) => event.preventDefault());
    scene.addEventListener('wheel', (event) => this.wheel(event), { passive: false });
    scene.addEventListener('keydown', (event) => this.key(event));
    scene.addEventListener('keyup', (event) => event.key === 'Enter' && this.holdKey(false));
    scene.addEventListener('blur', () => this.holdKey(false));
    addEventListener('blur', () => this.cancelAll());
    document.addEventListener('visibilitychange', () => document.hidden && this.cancelAll());
  }

  /** The way in for every pointer, also for those of the test hook. */
  push(pointer: ScreenPointer, tool: UiTool, pressure = 1): void {
    const id = pointer.pointerId ?? 1;
    const { queue } = this.parts;
    const at = { x: pointer.x * (this.scene.clientWidth / this.scene.clientHeight), y: pointer.y };
    if (pointer.phase === 'down' && (tool === 'tilt' || tool === 'orbit')) {
      this.drags.set(id, { ...at, tool });
      if (tool === 'tilt') this.parts.state.update({ tilting: true });
      return;
    }
    const drag = this.drags.get(id);
    if (!drag) {
      queue.push(pointer, tool, pressure);
      return;
    }
    if (pointer.phase === 'move') {
      this.drags.set(id, { ...at, tool: drag.tool });
      if (drag.tool === 'orbit') this.turn(at.x - drag.x, at.y - drag.y);
      else this.tiltBy((at.x - drag.x) * TILT, (at.y - drag.y) * TILT);
      return;
    }
    this.drags.delete(id);
    this.tilt = null;
    if (![...this.drags.values()].some(({ tool: held }) => held === 'tilt')) this.parts.state.update({ tilting: false });
  }

  /** Lets go of everything, because the events that would end it no longer arrive. */
  cancelAll(): void {
    this.parts.queue.cancelHeld();
    this.drags.clear();
    this.tilt = null;
    this.parts.state.update({ tilting: false });
    this.fingers.clear();
    this.pinching = false;
    this.keyHeld = false;
  }

  private down(event: PointerEvent): void {
    // The browser itself moves the focus here on a click. A call to focus() would show the frame meant for the keyboard.
    this.capture(event.pointerId);
    if (event.pointerType === 'touch') {
      // A drag moves no focus, and the on-screen keyboard of a text field would stay.
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      this.fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.fingers.size > 1) {
        if (!this.pinching) for (const id of this.fingers.keys()) this.send(event, 'cancel', id);
        this.pinching = true;
        return;
      }
    }
    if (event.button === RIGHT_BUTTON) this.send(event, 'down', event.pointerId, 'orbit');
    else if (event.button === 0) this.send(event, 'down', event.pointerId);
  }

  private move(event: PointerEvent): void {
    if (this.pinching && event.pointerType === 'touch') {
      this.pinch(event);
      return;
    }
    // With no button down the release was missed, and the tool must not stay on.
    const held = this.drags.has(event.pointerId) || this.parts.queue.holds(event.pointerId);
    if (event.buttons === 0 && held) this.end(event, 'up');
    // A mouse or pen with no button down only looks. A finger that is not down sends nothing.
    this.send(event, event.buttons === 0 ? 'hover' : 'move');
  }

  private end(event: PointerEvent, phase: 'up' | 'cancel'): void {
    this.send(event, phase);
    this.fingers.delete(event.pointerId);
    if (this.fingers.size === 0) this.pinching = false;
  }

  /** Two fingers turn the view with their middle and zoom with their distance. A third one is ignored. */
  private pinch(event: PointerEvent): void {
    const pair = () => [...this.fingers.values()].slice(0, 2);
    const before = pair();
    if (!this.fingers.has(event.pointerId)) return;
    this.fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const after = pair();
    if (before.length < 2) return;
    const middle = ([a, b]: Point[]) => ({ x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 });
    const gap = ([a, b]: Point[]) => Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y));
    const height = this.scene.clientHeight;
    this.turn((middle(after).x - middle(before).x) / height, (middle(after).y - middle(before).y) / height);
    this.parts.camera.zoom(gap(before) / gap(after));
  }

  private wheel(event: WheelEvent): void {
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : LINE_PIXELS);
    // A pinch on a trackpad arrives as a wheel with ctrlKey and much smaller steps.
    this.parts.camera.zoom(Math.exp(Math.max(-200, Math.min(200, pixels)) * (event.ctrlKey ? 0.01 : 0.0012)));
  }

  /**
   * With the focus on the scene, the arrow keys do what a drag with orbit or tilt does, Enter holds the tool down in the
   * middle, and plus and minus zoom.
   */
  private key(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      // A repeat can be left over from the button that Enter pressed before the focus came here.
      if (!event.repeat) this.holdKey(true);
      return;
    }
    const zoom = { '+': -1, '=': -1, '-': 1, _: 1 }[event.key];
    if (zoom) {
      // Some layouts have these on a number or bracket key. It stays that shortcut, unless the keyboard brought the focus here.
      if (/^(Digit|Bracket)/.test(event.code) && !this.scene.classList.contains('keyboard')) return;
      event.preventDefault();
      this.parts.camera.zoom(ZOOM_STEP ** zoom);
      return;
    }
    const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? [0, 0];
    if (x === 0 && y === 0) return;
    event.preventDefault();
    if (this.parts.state.values.tool === 'tilt') this.tiltBy(x! * 5, y! * 5);
    else this.turn(x! * KEY_STEP, y! * KEY_STEP);
    this.tilt = null;
  }

  private holdKey(down: boolean): void {
    if (down === this.keyHeld) return;
    this.keyHeld = down;
    this.push({ pointerId: KEY_POINTER, phase: down ? 'down' : 'up', x: 0.5, y: 0.5 }, this.parts.state.values.tool);
  }

  private turn(x: number, y: number): void {
    this.parts.camera.turn(-x * TURN, -y * TURN);
  }

  /** Gravity follows the drag as the viewer sees it: to the side, and downward toward the viewer. */
  private tiltBy(right: number, toward: number): void {
    const { store, camera } = this.parts;
    this.tilt ??= { x: store.values['world.tiltX'], z: store.values['world.tiltZ'] };
    const [sin, cos] = [Math.sin(camera.azimuth), Math.cos(camera.azimuth)];
    const inRange = (degrees: number) => Math.max(-180, Math.min(180, degrees));
    this.tilt = {
      x: inRange(this.tilt.x - right * sin + toward * cos),
      z: inRange(this.tilt.z + right * cos + toward * sin),
    };
    const patch: SettingsPatch = { 'world.tiltX': Math.round(this.tilt.x), 'world.tiltZ': Math.round(this.tilt.z) };
    store.patch(patch);
  }

  private send(event: PointerEvent, phase: PointerPhase, pointerId = event.pointerId, tool = this.parts.state.values.tool) {
    if (phase === 'hover' && event.pointerType === 'touch') return;
    const { left, top, width, height } = this.scene.getBoundingClientRect();
    const pressure = event.pointerType === 'pen' ? event.pressure : 1;
    this.push({ pointerId, phase, x: (event.clientX - left) / width, y: (event.clientY - top) / height }, tool, pressure);
  }

  /** Keeps the pointer when it leaves the scene. It can be gone already, and then there is nothing to keep. */
  private capture(pointerId: number): void {
    try {
      this.scene.setPointerCapture(pointerId);
    } catch {
      // The pointer went up before this event was handled.
    }
  }
}
