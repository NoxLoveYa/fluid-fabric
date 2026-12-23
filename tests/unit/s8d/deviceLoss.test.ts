import { describe, expect, it, vi } from 'vitest';
import { watchLoss } from '../../../src/sim/deviceLoss';

describe('watching for a lost device', () => {
  const device = () => {
    let lose!: (info: { reason: string; message: string }) => void;
    const lost = new Promise<GPUDeviceLostInfo>((resolve) => (lose = resolve as typeof lose));
    const then = vi.spyOn(lost, 'then');
    return { lost, then, lose };
  };

  it('hooks a device once, and tells only those that still watch', async () => {
    const fake = device();
    const [gone, kept] = [vi.fn(), vi.fn()];
    watchLoss(fake, gone)();
    watchLoss(fake, kept);
    expect(fake.then).toHaveBeenCalledTimes(1);
    fake.lose({ reason: 'unknown', message: 'reset' });
    await fake.lost;
    expect(kept).toHaveBeenCalledWith('reset');
    expect(gone).not.toHaveBeenCalled();
  });

  it('says nothing about a device that was destroyed on purpose', async () => {
    const fake = device();
    const listener = vi.fn();
    watchLoss(fake, listener);
    fake.lose({ reason: 'destroyed', message: '' });
    await fake.lost;
    expect(listener).not.toHaveBeenCalled();
  });
});
