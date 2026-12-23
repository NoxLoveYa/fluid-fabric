// Moves the camera around the object: turning, zooming, and keeping the object in the part of the screen that is free.

import { Spherical, Vector3, type PerspectiveCamera } from 'three/webgpu';

const NEAREST = 1.7;
const FARTHEST = 9;
/** Stops just before the poles, where "up" would flip. */
const POLE_GAP = 0.12;
/** Seconds after which about two thirds of a movement are done. */
const GLIDE = 0.055;
const SETTLED = 1e-5;
/** At the start the view comes from this much to the side, from this much farther away, and glides more slowly. */
const ARRIVAL = { turn: 0.55, away: 1.16, glide: 0.5 } as const;

/** What the interface covers, as shares of the screen height from the bottom and of its width from the right. */
export interface Covered {
  readonly bottom: number;
  readonly right: number;
}

export class OrbitCamera {
  private readonly goal = new Spherical();
  private readonly now = new Spherical();
  private readonly target = new Vector3();
  /** How far the object is moved up and to the left on the screen, in screen heights. */
  private shift = { up: 0, left: 0 };
  private shiftGoal = { up: 0, left: 0 };
  private covered: Covered = { bottom: 0, right: 0 };
  /** The factor that `fit` has put on the distance. */
  private fitted = 1;
  private aspect = 1;
  private arriving = false;

  constructor(private camera: PerspectiveCamera, private readonly still: () => boolean) {
    this.adopt([0, 0, 0]);
  }

  /** Angle around the vertical axis. 0 looks along -z. */
  get azimuth(): number {
    return this.now.theta;
  }

  /** The first look at the scene: the view swings to its place. */
  arrive(): void {
    if (this.still()) return;
    this.arriving = true;
    this.now.theta = this.goal.theta - ARRIVAL.turn;
    this.now.radius = this.goal.radius * ARRIVAL.away;
    this.place();
  }

  /** After a restart the stage has a new camera, which takes over the view. */
  replaceCamera(camera: PerspectiveCamera): void {
    this.camera = camera;
    this.place();
  }

  set(position: readonly [number, number, number], target: readonly [number, number, number]): void {
    this.camera.position.set(...position);
    this.camera.lookAt(...target);
    this.adopt(target);
  }

  /** In radians. */
  turn(around: number, over: number): void {
    this.arriving = false;
    this.goal.theta += around;
    this.goal.phi = Math.min(Math.PI - POLE_GAP, Math.max(POLE_GAP, this.goal.phi + over));
  }

  /** A factor above 1 moves away. */
  zoom(factor: number): void {
    this.arriving = false;
    this.goal.radius = Math.min(FARTHEST, Math.max(NEAREST, this.goal.radius * factor));
  }

  /** The object always fits the free part of the screen, so on a narrow one the camera stands further back. */
  resize(aspect: number): void {
    this.aspect = aspect;
    this.fit();
    if (!this.arriving) this.now.radius = this.goal.radius;
    this.place();
  }

  /** The object glides out from under the interface, and no further than it has to. */
  uncover(covered: Covered): void {
    // A window of no size gives shares that are no numbers, and the view would stay broken.
    if (!Number.isFinite(covered.bottom + covered.right)) return;
    this.covered = covered;
    this.fit();
  }

  private fit(): void {
    const half = Math.tan((this.camera.fov * Math.PI) / 360);
    const width = this.aspect * (1 - this.covered.right);
    // The object needs a square.
    const free = Math.min(1, width, 1 - this.covered.bottom);
    this.shiftGoal = { up: this.covered.bottom / 2, left: Math.max(0, this.aspect / 2 + free / 2 - width) };
    const wanted = Math.sin(Math.atan(half)) / Math.sin(Math.atan(half * free));
    // A rotated phone must not end up inside the object, or beyond what the camera draws.
    this.goal.radius = Math.min(FARTHEST, Math.max(NEAREST, (this.goal.radius * wanted) / this.fitted));
    this.fitted = wanted;
  }

  update(seconds: number): void {
    const { goal, now, shift, shiftGoal } = this;
    const rest = Math.max(
      Math.abs(goal.theta - now.theta), Math.abs(goal.phi - now.phi), Math.abs(goal.radius - now.radius),
      Math.abs(shiftGoal.up - shift.up), Math.abs(shiftGoal.left - shift.left),
    );
    if (rest === 0) {
      this.arriving = false;
      return;
    }
    const share = rest < SETTLED || this.still() ? 1 : 1 - Math.exp(-seconds / (this.arriving ? ARRIVAL.glide : GLIDE));
    const toward = (from: number, to: number) => (share === 1 ? to : from + (to - from) * share);
    now.set(toward(now.radius, goal.radius), toward(now.phi, goal.phi), toward(now.theta, goal.theta));
    this.shift = { up: toward(shift.up, shiftGoal.up), left: toward(shift.left, shiftGoal.left) };
    this.place();
  }

  private adopt(target: readonly [number, number, number]): void {
    this.target.set(...target);
    this.goal.setFromVector3(this.camera.position.clone().sub(this.target));
    this.now.copy(this.goal);
  }

  private place(): void {
    this.camera.position.setFromSpherical(this.now).add(this.target);
    this.camera.lookAt(this.target);
    const height = 2 * this.now.radius * Math.tan((this.camera.fov * Math.PI) / 360);
    this.camera.translateX(this.shift.left * height).translateY(-this.shift.up * height);
  }
}
