// Uploads are untrusted: a model of many parts must load quickly, and no model may hold up loading for ever.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ObjectMeshData } from '../../../src/contracts/geometry';
import { outerSurface } from '../../../src/geometry/mesh/outer';
import { buildRestState, type RestStateRequest } from '../../../src/geometry/restState';
import { readUpload } from '../../../src/geometry/upload/readUpload';
import { buildUpload } from '../../../src/geometry/upload/upload';
import { box, file, glb, type GlbMesh } from './testFiles';

const upload = (meshes: readonly GlbMesh[]) => buildUpload(file('parts.glb', glb(meshes)));
const triangles = (mesh: ObjectMeshData) => outerSurface(mesh).indices.length / 3;

/** A tetrahedron, away from all others. */
function tetrahedron(n: number): GlbMesh {
  const at: [number, number, number] = [(n % 50) * 2, (Math.floor(n / 50) % 50) * 2, Math.floor(n / 2500) * 2];
  return { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3], translation: at };
}

describe('a model with many parts', () => {
  it('leaves out a part that is inside another, with hard edges too', async () => {
    const mesh = await upload([box(1, 1, 1), { ...box(0.2, 0.2, 0.2), translation: [0.1, 0.2, 0.3] }]);
    expect(mesh.positions.length / 3).toBe(48);
    expect(triangles(mesh)).toBe(12);
  });

  it('looks into its largest parts, however late in the file they are', async () => {
    const small = Array.from({ length: 300 }, (_, n): GlbMesh => ({
      ...box(0.02, 0.02, 0.02), translation: [(n % 10) * 0.1 - 0.45, Math.floor(n / 100) * 0.1, (Math.floor(n / 10) % 10) * 0.1 - 0.45],
    }));
    expect(triangles(await upload([...small, box(1, 1, 1)]))).toBe(12);
  });

  // The segments of the balloon dog meet like this.
  it('keeps closed parts apart where they touch', () => {
    const corners = { indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] };
    const outer = { ...corners, positions: [0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 4] };
    const inner = { ...corners, positions: [0, 0, 0, 1, 0.5, 0.5, 0.5, 1, 0.5, 0.5, 0.5, 1] };
    const positions = Float32Array.from([...outer.positions, ...inner.positions]);
    const indices = Uint32Array.from([...corners.indices, ...corners.indices.map((vertex) => vertex + 4)]);
    expect(outerSurface({ positions, indices }).indices.length / 3).toBe(4);
  });

  // Before the parts were welded once, this took more than a minute.
  it('takes thousands of parts', async () => {
    const mesh = await upload(Array.from({ length: 2000 }, (_, n) => tetrahedron(n)));
    expect(triangles(mesh)).toBe(8000);
  }, 30_000);
});

describe('a worker that never answers', () => {
  const terminate = vi.fn();
  const postMessage = vi.fn();
  class Silent {
    postMessage = postMessage;
    terminate = terminate;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    terminate.mockClear();
    postMessage.mockClear();
  });

  it.each([['before it starts', true], ['while it reads', false]])('is ended at once when the reading is stopped %s', async (_, early) => {
    vi.stubGlobal('Worker', Silent);
    const controller = new AbortController();
    if (early) controller.abort();
    const reading = readUpload(file('a.obj', ''), controller.signal);
    expect([postMessage.mock.calls.length, terminate.mock.calls.length]).toEqual([early ? 0 : 1, 0]);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['preparing', () => buildRestState({} as RestStateRequest)],
    ['reading', () => readUpload(file('a.obj', ''))],
  ])('is ended after 30 s of %s, with a message for the user', async (_, ask) => {
    vi.stubGlobal('Worker', Silent);
    vi.useFakeTimers();
    let outcome = 'pending';
    void ask().then(() => (outcome = 'resolved'), (error: Error) => (outcome = error.message));
    await vi.advanceTimersByTimeAsync(29_000);
    expect([outcome, terminate.mock.calls.length]).toEqual(['pending', 0]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([outcome, terminate.mock.calls.length]).toEqual(['This model is too complex. Simplify it or join its parts.', 1]);
  });
});
