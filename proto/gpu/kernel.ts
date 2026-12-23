// A compute pipeline with one bind group, ready to dispatch.

export interface Kernel {
  readonly pipeline: GPUComputePipeline;
  readonly group: GPUBindGroup;
}

export class KernelFactory {
  private readonly pipelines = new Map<string, GPUComputePipeline>();

  constructor(private readonly device: GPUDevice) {}

  /** `bindings` lists exactly the resources that the entry point uses, by binding number. */
  async create(module: GPUShaderModule, entryPoint: string, bindings: Record<number, GPUBindingResource>): Promise<Kernel> {
    const key = `${module.label}/${entryPoint}`;
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      pipeline = await this.device.createComputePipelineAsync({ label: key, layout: 'auto', compute: { module, entryPoint } });
      this.pipelines.set(key, pipeline);
    }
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

export async function compileModule(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const { messages } = await module.getCompilationInfo();
  const failures = messages.filter((message) => message.type !== 'info');
  if (failures.length > 0) {
    throw new Error(failures.map((m) => `${label}:${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
  }
  return module;
}
