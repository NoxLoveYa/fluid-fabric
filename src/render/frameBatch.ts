// Hands all passes of a frame to the GPU in one go.
//
// Three.js submits every pass on its own. Between two submits the GPU waits for the next one, and with twenty passes on a
// busy processor that takes longer than the drawing. So the finished passes are held back until the frame is complete.
// The queue would run a buffer write before all of them, so each write becomes a copy at its place in the order.

const FIRST_SIZE = 1 << 16;

export interface FrameBatch {
  /** Runs `draw`, then submits what it has drawn. */
  run(draw: () => void): void;
  dispose(): void;
}

/** Without a device, on WebGL2, there is nothing to hold back. */
export function createFrameBatch(device: GPUDevice | null): FrameBatch {
  if (!device) return { run: (draw) => draw(), dispose() {} };
  const { queue } = device;
  const real = {
    submit: queue.submit.bind(queue), writeBuffer: queue.writeBuffer.bind(queue), writeTexture: queue.writeTexture.bind(queue),
    copyExternalImageToTexture: queue.copyExternalImageToTexture.bind(queue),
  };
  let passes: GPUCommandBuffer[] = [];
  /** Copies that wait for the next pass. */
  let copies: GPUCommandEncoder | null = null;
  let bytes = new Uint8Array(FIRST_SIZE);
  let used = 0;
  let upload: GPUBuffer | null = null;
  /** Buffers that became too small. Copies of this frame still read them. */
  let outgrown: { readonly buffer: GPUBuffer; readonly bytes: Uint8Array<ArrayBuffer>; readonly used: number }[] = [];

  const uploadBuffer = () => (upload ??= device.createBuffer({ label: 'frame uploads', size: bytes.length, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }));

  function store(data: Uint8Array): number {
    if (used + data.length > bytes.length) {
      outgrown.push({ buffer: uploadBuffer(), bytes, used });
      bytes = new Uint8Array(Math.max(bytes.length * 2, data.length));
      [used, upload] = [0, null];
    }
    const at = used;
    bytes.set(data, at);
    used += data.length;
    return at;
  }

  function finishCopies(): void {
    if (copies) passes.push(copies.finish());
    copies = null;
  }

  function flush(): void {
    finishCopies();
    if (passes.length === 0) return;
    for (const old of outgrown) real.writeBuffer(old.buffer, 0, old.bytes, 0, old.used);
    if (used > 0) real.writeBuffer(uploadBuffer(), 0, bytes, 0, used);
    real.submit(passes);
    for (const { buffer } of outgrown) buffer.destroy();
    [passes, outgrown, used] = [[], [], 0];
  }

  /** What replaces the methods of the queue during a frame. */
  const held = {
    submit(commands: Iterable<GPUCommandBuffer>) {
      finishCopies();
      passes.push(...commands);
    },
    writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBuffer | ArrayBufferView<ArrayBuffer>, from = 0, count?: number) {
      // Nothing is held back yet, so the write is in its place already.
      if (passes.length === 0 && !copies) return real.writeBuffer(buffer, offset, data, from, count);
      // Counted in elements for a typed array, and in bytes for anything else.
      const unit = ArrayBuffer.isView(data) ? ((data as Uint8Array).BYTES_PER_ELEMENT ?? 1) : 1;
      const start = from * unit;
      const size = count === undefined ? data.byteLength - start : count * unit;
      const source = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset + start, size) : new Uint8Array(data, start, size);
      const at = store(source);
      copies ??= device.createCommandEncoder({ label: 'frame uploads' });
      copies.copyBufferToBuffer(uploadBuffer(), at, buffer, offset, size);
    },
    writeTexture(...values: Parameters<GPUQueue['writeTexture']>) {
      flush();
      real.writeTexture(...values);
    },
    copyExternalImageToTexture(...values: Parameters<GPUQueue['copyExternalImageToTexture']>) {
      flush();
      real.copyExternalImageToTexture(...values);
    },
  };

  return {
    run(draw) {
      Object.assign(queue, held);
      try {
        draw();
      } finally {
        for (const name of Object.keys(held)) delete (queue as unknown as Record<string, unknown>)[name];
        flush();
      }
    },
    dispose() {
      upload?.destroy();
      upload = null;
    },
  };
}
