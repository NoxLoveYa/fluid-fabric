// GPU resources with a count of the live buffers, and compute pipelines with their bind groups.

const STORAGE = 0x80 | 0x4 | 0x8; // GPUBufferUsage.STORAGE | COPY_SRC | COPY_DST, without the global for unit tests

/** Everything that one owner has to destroy. Scopes share the buffer count of the pool that they came from. */
export class GpuPool {
  private disposals: (() => void)[] = [];

  constructor(
    readonly device: GPUDevice, private readonly counter = { buffers: 0 }, private readonly release = () => {},
  ) {}

  get liveBuffers(): number {
    return this.counter.buffers;
  }

  /** A part of this pool that can be destroyed on its own; what is left of it goes with this pool. */
  scope(): GpuPool {
    const destroy = (): void => child.destroy();
    const child = new GpuPool(this.device, this.counter, () => {
      const at = this.disposals.indexOf(destroy);
      if (at >= 0) this.disposals.splice(at, 1);
    });
    this.own(destroy);
    return child;
  }

  /** `content` is a size in bytes, or the data that the buffer starts with. */
  buffer(label: string, content: number | ArrayBufferView<ArrayBuffer>, usage: GPUBufferUsageFlags = STORAGE): GPUBuffer {
    const size = typeof content === 'number' ? content : content.byteLength;
    const buffer = this.device.createBuffer({ label, size, usage });
    if (typeof content !== 'number') this.device.queue.writeBuffer(buffer, 0, content);
    this.ownBuffer(() => buffer.destroy());
    return buffer;
  }

  /** Counts a buffer that something else made, and runs `destroy` with the others. */
  ownBuffer(destroy: () => void): void {
    this.counter.buffers++;
    this.own(() => {
      destroy();
      this.counter.buffers--;
    });
  }

  own(destroy: () => void): void {
    this.disposals.push(destroy);
  }

  destroy(): void {
    this.release();
    for (const dispose of this.disposals.splice(0)) dispose();
  }
}

export interface Kernel {
  readonly pipeline: GPUComputePipeline;
  readonly group: GPUBindGroup;
}

export async function compileModule(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const { messages } = await module.getCompilationInfo();
  const place = (m: GPUCompilationMessage) => `${label}:${m.lineNum}:${m.linePos} ${m.message}`;
  const failures = messages.filter((message) => message.type === 'error');
  if (failures.length > 0) throw new Error(failures.map(place).join('\n'));
  for (const warning of messages.filter((message) => message.type === 'warning')) console.warn(place(warning));
  return module;
}

/** Every pipeline is compiled once; a new object only needs new bind groups. */
export class KernelFactory {
  private readonly pipelines = new Map<string, Promise<GPUComputePipeline>>();

  constructor(private readonly device: GPUDevice) {}

  /** `bindings` lists exactly the resources that the entry point uses, by binding number. */
  async create(module: GPUShaderModule, entryPoint: string, bindings: Record<number, GPUBindingResource>): Promise<Kernel> {
    const key = `${module.label}/${entryPoint}`;
    let compiling = this.pipelines.get(key);
    if (!compiling) {
      compiling = this.device.createComputePipelineAsync({ label: key, layout: 'auto', compute: { module, entryPoint } });
      this.pipelines.set(key, compiling);
    }
    const pipeline = await compiling;
    const group = this.device.createBindGroup({
      label: key,
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(bindings).map(([binding, resource]) => ({ binding: Number(binding), resource })),
    });
    return { pipeline, group };
  }
}

export function dispatch(pass: GPUComputePassEncoder, kernel: Kernel, workgroups: number): void {
  if (workgroups === 0) return;
  pass.setPipeline(kernel.pipeline);
  pass.setBindGroup(0, kernel.group);
  pass.dispatchWorkgroups(workgroups);
}
