import { beforeAll, expect, test } from 'vitest';
import { createFrameBatch } from '../../../src/render/frameBatch';

/** A queue that really copies and a "pass" that notes what a buffer holds when the GPU gets to it. */
type Fake = { readonly label: string; readonly bytes: Uint8Array };
type Command = () => void;
let submits = 0;
class Queue {
  submit(commands: Iterable<Command>) {
    submits++;
    for (const command of commands) command();
  }
  writeBuffer(buffer: Fake, offset: number, data: ArrayBuffer | Uint8Array, from = 0, count?: number) {
    const unit = ArrayBuffer.isView(data) ? data.BYTES_PER_ELEMENT : 1;
    const all = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    buffer.bytes.set(all.slice(from * unit, count === undefined ? undefined : (from + count) * unit), offset);
  }
  // Stand-ins for the two writes of a picture: they note the value that the texture holds from now on.
  writeTexture(texture: { value: number }, value: number) {
    texture.value = value;
  }
  copyExternalImageToTexture(texture: { value: number }, value: number) {
    texture.value = value;
  }
}
const createBuffer = ({ label = '', size }: { label?: string; size: number }) => ({ label, bytes: new Uint8Array(size), destroy() {} });
const device = () => ({
  queue: new Queue(),
  createBuffer,
  createCommandEncoder() {
    const list: Command[] = [];
    return {
      copyBufferToBuffer: (from: Fake, at: number, to: Fake, offset: number, size: number) => list.push(() => to.bytes.set(from.bytes.slice(at, at + size), offset)),
      finish: () => () => list.forEach((command) => command()),
    };
  },
});

beforeAll(() => Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8 } }));

test('every pass sees the values that were written before it, and all go in one submit', () => {
  const gpu = device();
  const batch = createFrameBatch(gpu as unknown as GPUDevice);
  const uniforms = createBuffer({ size: 200_000 });
  const seen: number[] = [];
  const queue = gpu.queue as unknown as { submit(c: Command[]): void; writeBuffer(...v: unknown[]): void };
  for (let frame = 0; frame < 2; frame++) {
    [submits, seen.length] = [0, 0];
    batch.run(() => {
      for (let pass = 1; pass <= 5; pass++) {
        const values = new Float32Array(20_000).fill(pass);
        // Large enough that the upload buffer has to grow, and with an offset counted in elements.
        queue.writeBuffer(uniforms, 0, values, 4, 19_000);
        values.fill(-1);
        queue.submit([() => seen.push(new Float32Array(uniforms.bytes.buffer)[18_999]!)]);
      }
    });
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(submits).toBe(1);
  }
});

test.each(['writeTexture', 'copyExternalImageToTexture'] as const)('%s keeps its place between the passes', (write) => {
  const gpu = device();
  const batch = createFrameBatch(gpu as unknown as GPUDevice);
  const [texture, buffer] = [{ value: 0 }, createBuffer({ size: 4 })];
  const seen: number[][] = [];
  const queue = gpu.queue as unknown as Record<typeof write, (to: { value: number }, value: number) => void>
    & { submit(c: Command[]): void; writeBuffer(...v: unknown[]): void };
  const pass = () => queue.submit([() => seen.push([texture.value, buffer.bytes[0]!])]);
  submits = 0;
  batch.run(() => {
    pass();
    queue.writeBuffer(buffer, 0, new Uint8Array([7, 0, 0, 0]));
    queue[write](texture, 1);
    pass();
  });
  // The first pass sees neither the new buffer nor the new picture, and the second one both.
  expect(seen).toEqual([[0, 0], [1, 7]]);
  expect(submits).toBe(2);
});

test('the queue is itself again after a frame, also after one that fails', () => {
  const gpu = device();
  const batch = createFrameBatch(gpu as unknown as GPUDevice);
  expect(() => batch.run(() => {
    throw new Error('stop');
  })).toThrow('stop');
  expect(Object.keys(gpu.queue)).toEqual([]);
});
