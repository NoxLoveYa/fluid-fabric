// GPU time of the compute passes of one frame, from timestamp queries.

export interface FrameTime {
  /** From the start of the first pass to the end of the last one, in ms. */
  readonly total: number;
  /** Sum of the pass times of each label, in ms. */
  readonly parts: Record<string, number>;
}

const MAX_PASSES = 128;

export class PassTimer {
  private readonly queries: GPUQuerySet;
  private readonly resolved: GPUBuffer;
  private readonly staging: GPUBuffer;
  private labels: string[] = [];
  enabled = false;

  constructor(device: GPUDevice) {
    this.queries = device.createQuerySet({ type: 'timestamp', count: MAX_PASSES * 2 });
    const size = MAX_PASSES * 16;
    this.resolved = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.staging = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }

  begin(encoder: GPUCommandEncoder, label: string): GPUComputePassEncoder {
    if (!this.enabled) return encoder.beginComputePass({ label });
    const index = this.labels.push(label) - 1;
    if (index >= MAX_PASSES) throw new Error('too many passes to time');
    return encoder.beginComputePass({
      label,
      timestampWrites: { querySet: this.queries, beginningOfPassWriteIndex: index * 2, endOfPassWriteIndex: index * 2 + 1 },
    });
  }

  resolve(encoder: GPUCommandEncoder): void {
    if (!this.enabled || this.labels.length === 0) return;
    encoder.resolveQuerySet(this.queries, 0, this.labels.length * 2, this.resolved, 0);
    encoder.copyBufferToBuffer(this.resolved, 0, this.staging, 0, this.labels.length * 16);
  }

  /** Call after the submit of the frame. */
  async read(): Promise<FrameTime> {
    const labels = this.labels;
    this.labels = [];
    await this.staging.mapAsync(GPUMapMode.READ);
    const stamps = new BigUint64Array(this.staging.getMappedRange()).slice(0, labels.length * 2);
    this.staging.unmap();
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

  destroy(): void {
    this.queries.destroy();
    this.resolved.destroy();
    this.staging.destroy();
  }
}
