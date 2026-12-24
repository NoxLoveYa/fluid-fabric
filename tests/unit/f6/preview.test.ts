// The preview of the import window: a set-up that fails must give back its WebGL context.

import { expect, it, vi } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import { createPreview } from '../../../src/ui/importer/preview';

const dispose = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('three/webgpu', async (original) => ({
  ...(await original<typeof import('three/webgpu')>()),
  WebGPURenderer: class {
    readonly domElement = { setAttribute() {} };
    readonly shadowMap = {};
    async init() {}
    setClearColor() {}
    dispose = dispose;
  },
}));
vi.mock('../../../src/render/scene/environment', () => ({
  createEnvironment: () => {
    throw new Error('no room');
  },
}));

it('frees its renderer when a step of the set-up fails', async () => {
  await expect(createPreview({} as HTMLElement, {} as never, defaultSettings(), () => true)).rejects.toThrow('no room');
  expect(dispose).toHaveBeenCalledOnce();
});
