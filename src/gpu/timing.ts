// GPU time of the compute passes of a frame, from timestamp queries. Reading never stalls a frame: a frame that finds
// every staging buffer still in flight is not timed.

export interface FrameTime {
  /** From the start of the first pass to the end of the last one, in ms. */
  readonly total: number;
  /** Sum of the pass times of each label, in ms. */
  readonly parts: Readonly<Record<string, number>>;
}

const MAX_PASSES = 128;
const IN_FLIGHT = 4;

export class PassTimer {
  private readonly queries: GPUQuerySet | null = null;
  private readonly resolved: GPUBuffer | null = null;
  private readonly free: GPUBuffer[] = [];
  private readonly staging: GPUBuffer[] = [];
  private current: { readonly staging: GPUBuffer; readonly labels: string[] } | null = null;

  constructor(device: GPUDevice) {
    if (!device.features.has('timestamp-query')) return;
    this.queries = device.createQuerySet({ type: 'timestamp', count: MAX_PASSES * 2 });
    const size = MAX_PASSES * 16;
    this.resolved = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    for (let i = 0; i < IN_FLIGHT; i++) {
      this.staging.push(device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    }
    this.free.push(...this.staging);
  }

  get available(): boolean {
    return this.queries !== null;
  }

  /** Begins a compute pass whose time counts for `label`. */
  pass(encoder: GPUCommandEncoder, label: string): GPUComputePassEncoder {
    const timestampWrites = this.stamps(label);
    return encoder.beginComputePass({ label, ...(timestampWrites && { timestampWrites }) });
  }

  /** The same for a render pass. */
  renderPass(encoder: GPUCommandEncoder, label: string, descriptor: GPURenderPassDescriptor): GPURenderPassEncoder {
    const timestampWrites = this.stamps(label);
    return encoder.beginRenderPass({ ...descriptor, label, ...(timestampWrites && { timestampWrites }) });
  }

  private stamps(label: string) {
    if (!this.current) {
      const staging = this.free.pop();
      if (staging) this.current = { staging, labels: [] };
    }
    const frame = this.current;
    if (!frame || !this.queries || frame.labels.length === MAX_PASSES) return null;
    const index = frame.labels.push(label) - 1;
    return { querySet: this.queries, beginningOfPassWriteIndex: index * 2, endOfPassWriteIndex: index * 2 + 1 };
  }

  /** Ends the frame in `encoder`. Call the result after the submit; it resolves to null for an untimed frame. */
  finish(encoder: GPUCommandEncoder): () => Promise<FrameTime | null> {
    const frame = this.current;
    this.current = null;
    if (!frame || !this.queries || !this.resolved) return async () => null;
    const { staging, labels } = frame;
    encoder.resolveQuerySet(this.queries, 0, labels.length * 2, this.resolved, 0);
    encoder.copyBufferToBuffer(this.resolved, 0, staging, 0, labels.length * 16);
    return async () => {
      let mapped: ArrayBuffer;
      try {
        await staging.mapAsync(GPUMapMode.READ);
        mapped = staging.getMappedRange(); // fails too when the buffer goes just after the map
      } catch {
        return null; // destroyed, or the device is lost
      }
      const stamps = new BigUint64Array(mapped).slice(0, labels.length * 2);
      staging.unmap();
      this.free.push(staging);
      return sumPasses(labels, stamps);
    };
  }

  destroy(): void {
    this.queries?.destroy();
    this.resolved?.destroy();
    for (const buffer of this.staging) buffer.destroy();
  }
}

/** `stamps` holds the begin and end of each pass in nanoseconds. */
export function sumPasses(labels: readonly string[], stamps: BigUint64Array): FrameTime {
  const parts: Record<string, number> = {};
  let first = stamps[0]!;
  let last = stamps[1]!;
  labels.forEach((label, i) => {
    const from = stamps[i * 2]!;
    const to = stamps[i * 2 + 1]!;
    if (from < first) first = from;
    if (to > last) last = to;
    parts[label] = (parts[label] ?? 0) + Number(to - from) / 1e6;
  });
  return { total: Number(last - first) / 1e6, parts };
}
