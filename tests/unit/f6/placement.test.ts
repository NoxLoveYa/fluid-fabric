import { expect, it } from 'vitest';
import { cleanPlacement, simplifyTurns } from '../../../src/app/placement';
import type { ModelPlacement, ObjectMeshData } from '../../../src/contracts/geometry';
import { placeModel } from '../../../src/geometry/upload/placement';
import { sleeveRings } from '../../../src/ui/importer/rings';
import { box } from '../s1/testFiles';

type Turns = ModelPlacement['turns'];
const corner = { positions: Float32Array.of(1, 2, 3), normals: Float32Array.of(0, 0, 1), indices: new Uint32Array(), topology: { kind: 'sleeve', axis: 'y' } } as const;
const placed = (turns: Turns) => [...placeModel(corner, { turns, axis: 'y' }).positions].map((value) => value + 0);

it('keeps the list of turns short, and the model stands as it did', () => {
  const lists = [[]] as Turns[];
  // Every list of up to five turns, which is every way in which a model can stand many times over.
  for (let i = 0; i < lists.length && lists[i]!.length < 5; i++) for (const axis of ['x', 'y', 'z'] as const) lists.push([...lists[i]!, axis]);
  expect(lists).toHaveLength(364);
  for (const list of lists) expect(placed(simplifyTurns(list)), list.join()).toEqual(placed(list));
  const short = new Set(lists.map((list) => simplifyTurns(list).join()));
  expect(short.size).toBe(24);
  expect(Math.max(...[...short].map((list) => list.length))).toBeLessThan(12);
  expect(simplifyTurns(['x', 'x', 'x', 'x'])).toEqual([]);
});

it('takes a stored placement only when it is one', () => {
  expect(cleanPlacement({ turns: ['x', 'y'], axis: 'z' })).toEqual({ turns: ['x', 'y'], axis: 'z' });
  expect(cleanPlacement({ turns: ['z', 'z', 'z', 'z', 'x'], axis: 'auto', more: 1 })).toEqual({ turns: ['x'], axis: 'auto' });
  for (const wrong of [undefined, null, 'x', {}, { turns: ['x'] }, { turns: 'x', axis: 'y' }, { turns: ['w'], axis: 'y' }, { turns: [], axis: 'w' }, { turns: Array(65).fill('x'), axis: 'y' }]) {
    expect(cleanPlacement(wrong)).toBeUndefined();
  }
});

it('lays the rings around the model, across the way the sleeve runs', () => {
  const { positions, indices } = box(1, 2, 0.6);
  for (const axis of ['x', 'y', 'z'] as const) {
    const rings = sleeveRings({ positions: Float32Array.from(positions), normals: new Float32Array(positions.length), indices: Uint32Array.from(indices!), topology: { kind: 'sleeve', axis } } as ObjectMeshData);
    expect(rings.length, axis).toBeGreaterThan(8);
    const at = 'xyz'.indexOf(axis);
    const half = [1, 2, 0.6];
    for (const { centre, positions: points } of rings) {
      expect(Math.abs(centre[at]!)).toBeLessThan(half[at]!);
      // No point of the band is inside the box, and none is far from it.
      for (let i = 0; i < points.length; i += 3) {
        const beyond = Math.max(...[0, 1, 2].filter((k) => k !== at).map((k) => Math.abs(centre[k]! + points[i + k]!) - half[k]!));
        expect(beyond).toBeGreaterThan(0);
        expect(beyond).toBeLessThan(0.05);
      }
    }
  }
});
