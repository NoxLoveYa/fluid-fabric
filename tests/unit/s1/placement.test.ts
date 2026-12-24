// Turning an imported model: every orientation, and how its sleeve then runs.

import { describe, expect, it } from 'vitest';
import type { ModelPlacement, ObjectMeshData } from '../../../src/contracts/geometry';
import { inspect } from '../../../src/geometry/mesh/mesh';
import { placeModel } from '../../../src/geometry/upload/placement';
import { box } from './testFiles';

/** A box of 1 by 2 by 3 with a normal at each corner that points out of it. */
function model(): ObjectMeshData {
  const { positions, indices } = box(0.5, 1, 1.5);
  const normals = positions.map((value) => Math.sign(value) / Math.sqrt(3));
  return {
    positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices),
    topology: { kind: 'sleeve', axis: 'z' },
  };
}

/** Every orientation of a box, as quarter turns. */
function orientations(): ModelPlacement['turns'][] {
  const found = new Map<string, ModelPlacement['turns']>();
  const queue: ModelPlacement['turns'][] = [[]];
  for (const turns of queue) {
    const key = placeModel(model(), { turns, axis: 'auto' }).positions.join();
    if (found.has(key)) continue;
    found.set(key, turns);
    queue.push(...(['x', 'y', 'z'] as const).map((turn) => [...turns, turn]));
  }
  return [...found.values()];
}

describe('placeModel', () => {
  it('reaches 24 orientations, none of them mirrored, with unit normals that point outward', () => {
    const all = orientations();
    expect(all).toHaveLength(24);
    for (const turns of all) {
      const { positions, normals, indices } = placeModel(model(), { turns, axis: 'y' });
      expect(inspect({ positions, indices }).volume).toBeCloseTo(6, 5);
      for (let i = 0; i < positions.length; i += 3) {
        expect(Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!)).toBeCloseTo(1, 5);
        expect(positions[i]! * normals[i]! + positions[i + 1]! * normals[i + 1]! + positions[i + 2]! * normals[i + 2]!).toBeGreaterThan(0);
      }
    }
  });

  it.each([[[], 'z'], [['x'], 'y'], [['y'], 'x'], [['z'], 'z']] as const)(
    "lays the sleeve along the longest side of the turned model for 'auto': turns %j give %s", (turns, axis) => {
      expect(placeModel(model(), { turns, axis: 'auto' }).topology).toEqual({ kind: 'sleeve', axis });
    },
  );

  it('keeps what the reader said about the file', () => {
    expect(placeModel({ ...model(), simplifiedFrom: 600_000 }, { turns: ['x'], axis: 'auto' }).simplifiedFrom).toBe(600_000);
  });

  it('takes the chosen axis, and leaves the input as it was', () => {
    const mesh = model();
    const before = model();
    expect(placeModel(mesh, { turns: ['x', 'z'], axis: 'x' }).topology).toEqual({ kind: 'sleeve', axis: 'x' });
    expect(mesh).toEqual(before);
    expect(placeModel(mesh)).toBe(mesh);
  });
});
