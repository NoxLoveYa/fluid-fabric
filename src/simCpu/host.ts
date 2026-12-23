// The worker side of the protocol, apart from the worker itself so that the unit tests can run it.

import { TIER_SPECS } from '../contracts/quality';
import { createFluidArrays } from './fluid/output';
import { transferablesOf, type FrameBuffers, type FromWorker, type ToWorker } from './protocol';
import { CpuWorld } from './world';

export function createHost(post: (message: FromWorker, transfer: ArrayBuffer[]) => void): (message: ToWorker) => void {
  let world: CpuWorld | null = null;
  return (message) => {
    try {
      if (message.type === 'load') {
        world = new CpuWorld(message.state, message.settings, message.tier, message.seed);
        const buffers = createBuffers(message.state.grid.cells, TIER_SPECS[message.tier].maxParticles);
        world.write(buffers);
        post({ type: 'loaded', buffers }, transferablesOf(buffers));
      } else if (message.type === 'command') {
        world?.command(message.command);
      } else if (world) {
        if (message.settings) world.applySettings(message.settings);
        const result = world.frame(message.input);
        // The set that came in holds an older frame, so an unchanged one needs no writing: the receiver skips it.
        if (result.changed) world.write(message.buffers);
        post({ type: 'frame', result, buffers: message.buffers }, transferablesOf(message.buffers));
      }
    } catch (error) {
      post({ type: 'failed', message: error instanceof Error ? error.message : String(error) }, []);
    }
  };
}

function createBuffers([cu, cv]: readonly [number, number], particles: number): FrameBuffers {
  const vectors = () => new Float32Array((cu + 1) * (cv + 1) * 4);
  return {
    position: vectors(), normal: vectors(), tangent: vectors(), strain: vectors(), cellMap: new Uint8Array(cu * cv * 4),
    ...createFluidArrays(particles),
  };
}
