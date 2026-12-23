export interface Gpu {
  readonly device: GPUDevice;
  readonly adapterName: string;
  readonly isFallback: boolean;
  /** Uncaptured errors and device loss. */
  readonly errors: string[];
}

export async function requestGpu(): Promise<Gpu> {
  // No powerPreference: Chromium on Windows ignores it and logs a warning, which the checks count as an error.
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('WebGPU is not available');
  const { info } = adapter;
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push((event as GPUUncapturedErrorEvent).error.message));
  void device.lost.then((loss) => {
    if (loss.reason !== 'destroyed') errors.push(`device lost: ${loss.message}`);
  });
  return {
    device,
    adapterName: info.description || `${info.vendor} ${info.architecture}`,
    isFallback: info.isFallbackAdapter,
    errors,
  };
}
