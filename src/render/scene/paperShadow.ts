// The shadow on the paper. Whatever throws it stands in front of the paper, so a map of what is covered, seen from the
// light, holds everything. Its smaller copies are already blurred, so a few samples give a wide shadow without noise.

import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Node, NodeUpdateType, RendererUtils, RenderTarget, RGFormat, type NodeFrame, type Texture } from 'three/webgpu';
import { Fn, If, float, ivec2, log2, max, min, screenCoordinate, select, texture, vec2, vec4 } from 'three/tsl';
import { fullScreen, type Pass } from '../post/pass';

/** Samples of the blur, and of the search for what throws the shadow. */
const [SAMPLES, SEARCH] = [16, 8];
const GOLDEN_ANGLE = 2.399963;
const disc = (count: number) => Array.from({ length: count }, (_, i) => {
  const [away, angle] = [Math.sqrt((i + 0.5) / count), i * GOLDEN_ANGLE];
  return [away * Math.cos(angle), away * Math.sin(angle)] as const;
});

export interface PaperShadow {
  /** How much of the light arrives. `spread` is the width of the blur for one unit of depth, `search` the largest one. */
  lit(depth: Texture, coord: Node<'vec3'>, spread: Node<'float'>, search: Node<'float'>): Node<'float'>;
  dispose(): void;
}

/** `size` is the size of the shadow map. */
export function createPaperShadow(size: number): PaperShadow {
  const covered = new RenderTarget(size, size, { type: HalfFloatType, format: RGFormat, depthBuffer: false, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
  covered.texture.name = 'paper shadow';
  covered.texture.generateMipmaps = true;
  let pass: Pass | null = null;

  /** Runs after the shadow map is drawn, because the object comes before the paper. */
  class Covered extends Node<'float'> {
    constructor(private readonly result: Node<'float'>) {
      super('float');
      this.updateBeforeType = NodeUpdateType.RENDER;
    }
    override updateBefore({ renderer }: NodeFrame): undefined {
      const state = RendererUtils.resetRendererState(renderer!, undefined as never);
      pass!.render(renderer as Parameters<Pass['render']>[0]);
      RendererUtils.restoreRendererState(renderer!, state);
    }
    override setup(): Node<'float'> {
      return this.result;
    }
  }

  return {
    lit(depth, coord, spread, search) {
      // Not the whole pass: the target of the one before may be part of the frame that is being drawn.
      pass?.material.dispose();
      const stored = texture(depth).load(ivec2(screenCoordinate.xy)).r.toVar();
      const there = select(stored.lessThan(1), 1, 0).toVar();
      pass = fullScreen(vec4(stored.mul(there), there, 0, 1), covered);
      const around = (radius: Node<'float'>, count: number) => {
        // Each sample covers about its share of the disc.
        const level = max(log2(radius.mul(size * 2.4 / Math.sqrt(count))), 0);
        return disc(count).map(([x, y]) => texture(covered.texture, coord.xy.add(radius.mul(vec2(x, y)))).level(level).rg as Node<'vec2'>)
          .reduce((a, b) => a.add(b)).div(count);
      };
      const result = Fn(() => {
        const light = float(1).toVar();
        const near = around(search, SEARCH).toVar();
        If(near.y.greaterThan(0.0005), () => {
          const radius = min(max(coord.z.sub(near.x.div(near.y)).mul(spread), 1 / size), search).toVar();
          light.assign(around(radius, SAMPLES).y.oneMinus());
        });
        return light;
      })();
      return new Covered(result);
    },
    dispose() {
      pass?.dispose();
      covered.dispose();
    },
  };
}

