// Copies GPU data back to the CPU, for tests and tools.

export async function readBuffer(device: GPUDevice, source: GPUBuffer, size = source.size): Promise<ArrayBuffer> {
  const staging = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, staging, 0, size);
  device.queue.submit([encoder.finish()]);
  try {
    await staging.mapAsync(GPUMapMode.READ);
    return staging.getMappedRange().slice(0);
  } finally {
    staging.destroy();
  }
}

const TEXELS = {
  rgba8unorm: { channels: 4, bytes: 4 },
  rgba16float: { channels: 4, bytes: 8 },
  rg16float: { channels: 2, bytes: 4 },
} as const;

/** All texels of a texture, tightly packed, as floats. 8 bit channels come back as 0 to 1. */
export async function readTexture(device: GPUDevice, source: GPUTexture): Promise<Float32Array> {
  const texel = TEXELS[source.format as keyof typeof TEXELS];
  if (!texel) throw new Error(`cannot read a ${source.format} texture`);
  const { width, height, depthOrArrayLayers: depth } = source;
  const row = width * texel.bytes;
  const stride = Math.ceil(row / 256) * 256;
  const staging = device.createBuffer({ size: stride * height * depth, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture: source }, { buffer: staging, bytesPerRow: stride, rowsPerImage: height }, [width, height, depth]);
  device.queue.submit([encoder.finish()]);
  try {
    await staging.mapAsync(GPUMapMode.READ);
    const mapped = staging.getMappedRange();
    const result = new Float32Array(width * height * depth * texel.channels);
    const bytes = source.format === 'rgba8unorm';
    for (let line = 0; line < height * depth; line++) {
      const values = bytes ? new Uint8Array(mapped, line * stride, row) : new Float16Array(mapped, line * stride, row / 2);
      const at = line * width * texel.channels;
      if (bytes) for (let i = 0; i < values.length; i++) result[at + i] = values[i]! / 255;
      else result.set(values, at);
    }
    return result;
  } finally {
    staging.destroy();
  }
}
