// The list of quarter turns of an imported model: kept short while the user turns it, and checked when it comes from the storage.

import type { ModelPlacement } from '../contracts/geometry';

type Axis = ModelPlacement['turns'][number];
/** Where each side of the model points, as signed numbers of axes: 1 is x, -3 is the far end of z. */
type Pose = readonly [number, number, number];

const AXES = ['x', 'y', 'z'] as const;
export const DIRECTIONS = ['auto', 'y', 'x', 'z'] as const satisfies readonly ModelPlacement['axis'][];
export const AS_IT_CAME: ModelPlacement = { turns: [], axis: 'auto' };
/** A longer list was not written by this app. */
const MOST_STORED = 64;

/** The same turn as in src/geometry/upload/placement.ts: the axis after `axis` goes to the one after that. */
function turn(pose: Pose, axis: Axis): Pose {
  const a = ((AXES.indexOf(axis) + 1) % 3) + 1;
  const b = (a % 3) + 1;
  return pose.map((side) => (Math.abs(side) === a ? Math.sign(side) * b : Math.abs(side) === b ? -Math.sign(side) * a : side)) as unknown as Pose;
}

/** The shortest list for each of the 24 ways in which a model can stand. */
const shortest = new Map<string, readonly Axis[]>();
for (const queue: { pose: Pose; turns: readonly Axis[] }[] = [{ pose: [1, 2, 3], turns: [] }]; queue.length > 0;) {
  const { pose, turns } = queue.shift()!;
  if (shortest.has(pose.join())) continue;
  shortest.set(pose.join(), turns);
  for (const axis of AXES) queue.push({ pose: turn(pose, axis), turns: [...turns, axis] });
}

/** The same result with as few turns as possible, so that the list cannot grow. */
export const simplifyTurns = (turns: readonly Axis[]): readonly Axis[] => shortest.get(turns.reduce(turn, [1, 2, 3]).join())!;

/** What was stored, or undefined when it is not a placement. */
export function cleanPlacement(input: unknown): ModelPlacement | undefined {
  const { turns, axis } = (input ?? {}) as Record<string, unknown>;
  const known = DIRECTIONS.find((direction) => direction === axis);
  if (!known || !Array.isArray(turns) || turns.length > MOST_STORED || !turns.every((one) => AXES.includes(one))) return undefined;
  return { turns: simplifyTurns(turns), axis: known };
}
