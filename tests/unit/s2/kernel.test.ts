import { describe, expect, it, vi } from 'vitest';
import { compileModule } from '../../../src/gpu/kernel';

const deviceThatReports = (type: GPUCompilationMessageType) => ({
  createShaderModule: () => ({
    getCompilationInfo: async () => ({ messages: [{ type, lineNum: 3, linePos: 5, message: 'unused value' }] }),
  }),
}) as unknown as GPUDevice;

describe('compileModule', () => {
  it('takes a module with a warning, and tells it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(compileModule(deviceThatReports('warning'), 'solver', '')).resolves.toBeDefined();
    expect(warn).toHaveBeenCalledWith('solver:3:5 unused value');
    warn.mockRestore();
  });

  it('refuses a module with an error', async () => {
    await expect(compileModule(deviceThatReports('error'), 'solver', '')).rejects.toThrow('solver:3:5 unused value');
  });
});
