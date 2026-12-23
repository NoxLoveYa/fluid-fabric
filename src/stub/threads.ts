// Loose threads: short chains that hang from a rim vertex.

import { Vector3 } from 'three/webgpu';
import { LOOSE_THREAD_SEGMENTS } from '../contracts/quality';
import type { SegmentOutputs } from '../contracts/simulation';
import type { StubFabric } from './fabric';
import { instanced } from './particles';

// The lite tier has none, but the renderer needs some to draw.
const MAX_THREADS = 64;
const SEGMENT_LENGTH = 0.014;
const THREAD_RADIUS = 0.0022;

interface Thread {
  /** The tear that made it, so that undo can remove it. */
  readonly tear: object;
  readonly vertex: number;
  readonly points: Vector3[];
  readonly previous: Vector3[];
}

export class StubThreads {
  readonly outputs: SegmentOutputs & { count: number };
  private list: Thread[] = [];

  constructor(private readonly fabric: StubFabric, private readonly random: () => number) {
    const maxCount = MAX_THREADS * LOOSE_THREAD_SEGMENTS;
    this.outputs = { maxCount, count: 0, drawArgs: null, a: instanced(maxCount), b: instanced(maxCount) };
  }

  spawn(cells: readonly number[], tear: object): void {
    const [cu] = this.fabric.grid.cells;
    for (const cell of cells) {
      if (this.random() > 0.4) continue;
      const vertex = this.fabric.grid.at((cell % cu) + Math.round(this.random()), Math.floor(cell / cu) + Math.round(this.random()));
      const start = new Vector3().fromBufferAttribute(this.fabric.position, vertex);
      const out = new Vector3().fromBufferAttribute(this.fabric.normal, vertex);
      const points = Array.from({ length: LOOSE_THREAD_SEGMENTS + 1 }, (_, k) => {
        const side = new Vector3(this.random() - 0.5, this.random() - 0.5, this.random() - 0.5);
        return start.clone().addScaledVector(out, k * SEGMENT_LENGTH).addScaledVector(side, k * SEGMENT_LENGTH * 0.4);
      });
      this.list.push({ tear, vertex, points, previous: points.map((p) => p.clone()) });
    }
    this.list = this.list.slice(-MAX_THREADS);
  }

  /** Removes the threads of one tear, or all of them. */
  remove(tear?: object): void {
    this.list = tear ? this.list.filter((thread) => thread.tear !== tear) : [];
  }

  tick(dt: number, gravity: Vector3): void {
    for (const { vertex, points, previous } of this.list) {
      points.forEach((point, k) => {
        const next = point.clone().lerp(previous[k]!, -0.97).addScaledVector(gravity, dt * dt);
        previous[k]!.copy(point);
        point.copy(next);
      });
      for (let pass = 0; pass < 4; pass++) {
        points[0]!.fromBufferAttribute(this.fabric.position, vertex);
        for (let k = 1; k < points.length; k++) {
          const [a, b] = [points[k - 1]!, points[k]!];
          const span = b.clone().sub(a);
          const excess = 1 - SEGMENT_LENGTH / Math.max(1e-6, span.length());
          b.addScaledVector(span, -excess * (k === 1 ? 1 : 0.5));
          if (k > 1) a.addScaledVector(span, excess * 0.5);
        }
      }
    }
  }

  write(): void {
    const { a, b } = this.outputs;
    let count = 0;
    for (const { points } of this.list) {
      for (let k = 0; k < LOOSE_THREAD_SEGMENTS; k++) {
        a.setXYZW(count, points[k]!.x, points[k]!.y, points[k]!.z, THREAD_RADIUS);
        b.setXYZW(count, points[k + 1]!.x, points[k + 1]!.y, points[k + 1]!.z, 1 - 0.1 * k);
        count++;
      }
    }
    this.outputs.count = count;
    a.needsUpdate = b.needsUpdate = true;
  }
}
