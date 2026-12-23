// The worker side of the protocol, apart from the worker itself so that the unit tests can run it.

import { TIER_SPECS, type TierSpec } from '../contracts/quality';
import type { Settings } from '../contracts/settings';
import { FILM_SIZE } from './coupling/objectFilm';
import { createFluidArrays } from './fluid/output';
import { ParticleCap } from './particleCap';
import { transferablesOf, type FrameBuffers, type FromWorker, type ToWorker } from './protocol';
import { CpuWorld } from './world';

export function createHost(
  post: (message: FromWorker, transfer: ArrayBuffer[]) => void, now: () => number = () => performance.now(),
): (message: ToWorker) => void {
  let world: CpuWorld | null = null;
  let settings: Settings;
  let tier: TierSpec;
  // How fast this machine is stays true when the object changes.
  const cap = new ParticleCap();
  return (message) => {
    try {
      if (message.type === 'load') {
        settings = message.settings;
        tier = TIER_SPECS[message.tier];
        world = new CpuWorld(message.state, settings, message.tier, message.seed);
        const buffers = createBuffers(message.state.grid.cells, tier);
        world.write(buffers);
        post({ type: 'loaded', buffers }, transferablesOf(buffers));
      } else if (message.type === 'command') {
        world?.command(message.command);
      } else if (world) {
        if (message.settings) world.applySettings(settings = message.settings);
        const { input } = message;
        const asked = input.maxParticles ?? tier.maxParticles;
        // A quality that the user has fixed is not scaled.
        const auto = settings['quality.tier'] === 'auto';
        const start = now();
        const result = world.frame(auto ? { ...input, keep: cap.limit(asked) } : input);
        // The set that came in holds an older frame, so an unchanged one needs no writing: the receiver skips it.
        const written = result.changed ? world.write(message.buffers) : 0;
        if (auto) cap.measure(now() - start, input.ticks, input.seconds, result.liveParticles, asked);
        post({ type: 'frame', result, written, buffers: message.buffers }, transferablesOf(message.buffers));
      }
    } catch (error) {
      post({ type: 'failed', message: error instanceof Error ? error.message : String(error), during: message.type }, []);
    }
  };
}

function createBuffers([cu, cv]: readonly [number, number], { maxParticles, texelsPerCell }: TierSpec): FrameBuffers {
  const vectors = () => new Float32Array((cu + 1) * (cv + 1) * 4);
  const texels = cu * cv * texelsPerCell ** 2;
  return {
    position: vectors(), normal: vectors(), tangent: vectors(), strain: vectors(), cellMap: new Uint8Array(cu * cv * 4),
    stainMap: new Uint16Array(texels * 4), filmMap: new Uint16Array(texels * 4),
    moistureMap: new Uint16Array(texels * 2), objectFilm: new Uint8Array(FILM_SIZE ** 3 * 4),
    ...createFluidArrays(maxParticles),
  };
}
