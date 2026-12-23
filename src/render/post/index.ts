// From the finished scene to the screen: depth of field, bloom, exposure, tone mapping, vignette and grain, then the
// cursor ring.
//
// An effect at zero is not part of the shader, and its passes do not run. Every combination of effects has a pipeline of
// its own, which is kept, so that switching back and forth makes nothing new.

import {
  ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping, RenderPipeline, SRGBColorSpace, Vector3, type RenderTarget, type Texture, type ToneMapping,
  type WebGPURenderer,
} from 'three/webgpu';
import { ivec2, min, screenCoordinate, screenUV, select, texture, toneMapping, uniform, vec4, workingToColorSpace } from 'three/tsl';
import type { Settings } from '../../contracts/settings';
import type { GpuContext, PointerHit } from '../../contracts/simulation';
import type { FluidLayer } from '../fluid';
import { distanceAt } from '../fluid/shapes';
import { createBloom } from './bloom';
import { createDepthOfField } from './depthOfField';
import { createGrain, vignetted } from './film';
import { createRing } from './ring';

/** `none` clips. */
const TONE_MAPPING: Readonly<Record<Settings['post.toneMapping'], ToneMapping | null>> = {
  neutral: NeutralToneMapping, agx: AgXToneMapping, aces: ACESFilmicToneMapping, none: null,
};
/** Light of the glow for the setting at 1, where 1 is what the highlights have above the threshold. */
const GLOW = 14;
/** Without a hit, the plane in focus lies this far in front of the middle of the object. */
const REST = 0.4;
/** Seconds in which the focus covers about two thirds of its way. */
const FOCUS_TIME = 0.14;
/** Limits for the time between two pictures, in seconds. Checks draw much faster than a screen. */
const STEP = [1 / 240, 1 / 15] as const;
/** The grain changes after this many ticks of 1/120 s, like film at 24 pictures per second. */
const GRAIN_TICKS = 5;

export interface PostInput {
  /** The whole scene in linear light. */
  readonly scene: Texture;
  readonly base: RenderTarget;
  readonly cloth: RenderTarget;
  readonly fluid: FluidLayer;
}

export interface Post {
  set(settings: Readonly<Settings>): void;
  setPointerHit(hit: PointerHit | null, toolRadius: number): void;
  resize(width: number, height: number): void;
  /** Draws to the screen. `ticks` is how many ticks the simulation has made for this picture; the grain rests at 0. */
  render(ticks: number): void;
  dispose(): void;
}

export function createPost(renderer: WebGPURenderer, backend: GpuContext['backend'], { scene, base, cloth, fluid }: PostInput): Post {
  const { look } = fluid;
  const wet = uniform(0);
  /** The nearest of object, fabric and fluid. Through the openings of the net, that is what lies behind it. */
  const distance = (pixel: Parameters<typeof distanceAt>[1]) => {
    const solid = min(distanceAt(base.depthTexture!, pixel, look.planes), distanceAt(cloth.depthTexture!, pixel, look.planes));
    const surface = texture(fluid.surface).load(ivec2(screenUV.mul(look.size)));
    return select(wet.greaterThan(0).and(surface.z.greaterThan(0.5)), min(solid, surface.w.add(look.middle)), solid);
  };

  const source = texture(scene);
  const focused = backend === 'webgpu' ? createDepthOfField(scene, distance) : null;
  const bloom = createBloom(source);
  const grain = createGrain(randomNumbers());
  const ring = createRing(look);
  const exposure = uniform(1);
  const glow = uniform(0);
  const vignette = uniform(0);

  let settings: Readonly<Settings> | null = null;
  let hit: PointerHit | null = null;
  let toolRadius = 0;
  let height = 1;
  /** Distance of the plane in focus. Null before the first picture. */
  let focus: number | null = null;
  let last = 0;
  let ticksShown = 0;
  const target = new Vector3();
  const pipelines = new Map<string, RenderPipeline>();

  function pipelineFor(chosen: Readonly<Settings>): RenderPipeline {
    const on = { bloom: chosen['post.bloom'] > 0, vignette: chosen['post.vignette'] > 0, grain: chosen['post.grain'] > 0 };
    // Neutral is there to keep the chosen colours. In a drawing they are finished as they are, and white is white.
    const mode = chosen['style.mode'] === 'toon' && chosen['post.toneMapping'] === 'neutral' ? 'none' : chosen['post.toneMapping'];
    const key = JSON.stringify([on, mode]);
    const known = pipelines.get(key);
    if (known) return known;

    const sharp = source.sample(screenUV).rgb;
    const light = on.bloom ? sharp.add(texture(bloom.texture, screenUV).rgb.mul(glow)) : sharp;
    const mapping = TONE_MAPPING[mode];
    const mapped = mapping === null ? light.mul(exposure) : toneMapping(mapping, exposure, vec4(light, 1)).rgb;
    const lit = on.vignette ? vignetted(mapped, vignette) : mapped;
    const shown = workingToColorSpace(vec4(lit, 1), SRGBColorSpace).rgb;
    const film = grain.on(shown, on.grain);
    const made = new RenderPipeline(renderer, vec4(ring.over(film, () => distance(ivec2(screenCoordinate.xy))), 1));
    // The colours are ready for the screen already.
    made.outputColorTransform = false;
    pipelines.set(key, made);
    return made;
  }

  /** Follows the hit in ratios of distance, so that near and far feel alike. */
  function moveFocus(): number {
    if (hit) target.set(...hit.position).applyMatrix4(look.cameraView.value);
    const wanted = Math.max(0.1, hit ? -target.z : look.middle.value - REST);
    const now = performance.now() / 1000;
    const seconds = Math.min(STEP[1], Math.max(STEP[0], now - last));
    last = now;
    focus = focus === null ? wanted : focus * (wanted / focus) ** (1 - Math.exp(-seconds / FOCUS_TIME));
    return focus;
  }

  return {
    set(next) {
      settings = next;
      exposure.value = 2 ** next['post.exposure'];
      glow.value = next['post.bloom'] * GLOW;
      vignette.value = next['post.vignette'];
      grain.set(next['post.grain'], height);
    },

    setPointerHit(next, radius) {
      hit = next;
      toolRadius = radius;
    },

    resize(width, down) {
      height = down;
      focused?.resize(width, down);
      bloom.resize(width, down);
      if (settings) grain.set(settings['post.grain'], height);
    },

    render(ticks) {
      if (!settings) return;
      wet.value = fluid.present ? 1 : 0;
      ring.set(hit, toolRadius, height);
      ticksShown += ticks;
      grain.shake(settings['post.grain'] > 0 ? Math.floor(ticksShown / GRAIN_TICKS) : 0);
      const at = moveFocus();
      const blur = focused && settings['post.depthOfField'] > 0;
      if (blur) {
        focused.set(settings['post.depthOfField'], at, look.tangent.value.y);
        focused.render(renderer);
      }
      source.value = blur ? focused.texture : scene;
      if (settings['post.bloom'] > 0) bloom.render(renderer);
      pipelineFor(settings).render();
    },

    dispose() {
      focused?.dispose();
      bloom.dispose();
      grain.dispose();
      for (const pipeline of pipelines.values()) pipeline.dispose();
    },
  };
}

/** The same numbers every time, so that two pictures of the same scene are equal. Mulberry32. */
function randomNumbers(): () => number {
  let state = 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
