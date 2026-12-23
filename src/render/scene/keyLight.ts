// The key light: a directional light whose shadow is sharp at the contact and gets softer with the distance.

import { BackSide, DirectionalLight, FrontSide, Vector3, Vector4, type Node, type NodeBuilder, type Texture } from 'three/webgpu';
import {
  bool, dot, float, Fn, If, int, interleavedGradientNoise, ivec2, Loop, max, min, mix, normalWorldGeometry, positionWorld, screenCoordinate, smoothstep,
  texture, uniform, vec2, vogelDiskSample,
} from 'three/tsl';
import type { GpuContext } from '../../contracts/simulation';
import { createPaperShadow, type PaperShadow } from './paperShadow';
import { directionOf, type Rig } from './rigs';

/** The shadow map covers this distance to each side of the origin, seen from the light. */
const REACH = 1.7;
const DISTANCE = 4;
/** Far enough for the long shadow of a low sun to reach the wall. */
const DEPTH_RANGE = 14;
/** Wide blurs read texels far apart, so a larger map costs more time than its detail is worth. */
const MAP_SIZE = 1024;
const SEARCH_SAMPLES = 10;
const SAMPLES = 16;
/** Only where the shadow of the paper needs samples, on WebGL2. */
const PAPER_SAMPLES = 32;
const CLOTH_SAMPLES = 5;
const DRAWN_SAMPLES = 16;
const TURN = 2 * Math.PI;

export interface KeyLight {
  readonly light: DirectionalLight;
  /** `rotation` is the angle of the environment in degrees, `strength` the setting `light.key`. */
  set(rig: Rig, rotation: number, strength: number): void;
  dispose(): void;
}

export function createKeyLight(backend: GpuContext['backend']): KeyLight {
  const light = new DirectionalLight();
  light.name = 'key';
  light.castShadow = true;
  const { shadow } = light;
  shadow.mapSize.set(MAP_SIZE, MAP_SIZE);
  Object.assign(shadow.camera, { left: -REACH, right: REACH, top: REACH, bottom: -REACH, near: 0, far: DEPTH_RANGE });
  shadow.normalBias = 0.006;
  shadow.bias = -0.0006;
  const softness = uniform(0.1);
  // WebGL2 cannot read the plain depth of a texture that it also compares.
  const paper = backend === 'webgpu' ? createPaperShadow(MAP_SIZE) : null;
  const color = uniform(new Vector3());
  const toward = uniform(new Vector3(0, 1, 0));
  const across = uniform(new Vector3(1, 0, 0));
  const upward = uniform(new Vector3(0, 1, 0));
  /** Half of the opening and half of the distance between two windows, then the panes across and up. No panes, no window. */
  const window = uniform(new Vector4(1, 1, 0, 0));
  // The type declarations of three.js leave this property out.
  Object.assign(light, { colorNode: color.mul(windowLight(across, upward, window)) });
  shadow.filterNode = ({ depthTexture, shadowCoord }) => softShadow(depthTexture, shadowCoord, softness, toward, paper);

  return {
    light,
    set({ key }, rotation, strength) {
      light.position.set(...directionOf(key.azimuth + rotation, key.elevation)).multiplyScalar(DISTANCE);
      toward.value.copy(light.position).normalize();
      color.value.set(...key.color).multiplyScalar(strength);
      softness.value = key.softness;
      across.value.set(0, 1, 0).cross(light.position).normalize();
      upward.value.copy(light.position).cross(across.value).normalize();
      const { opening, distance, panes } = key.windows ?? { opening: 1, distance: 1, panes: [0, 0] };
      window.value.set(opening / 2, distance / 2, ...panes);
    },
    dispose() {
      light.dispose();
      paper?.dispose();
    },
  };
}

/** The light falls through a row of tall windows with bars, so its pattern lies on the object and on the backdrop alike. */
function windowLight(across: Node<'vec3'>, upward: Node<'vec3'>, window: Node<'vec4'>): Node<'float'> {
  const blur = 0.022;
  const bar = 0.032;
  const at = vec2(dot(positionWorld, across), dot(positionWorld, upward));
  const period = window.y.mul(2);
  const x = at.x.div(period).add(0.5).fract().sub(0.5).mul(period);
  const inside = smoothstep(blur, -blur, x.abs().sub(window.x)).mul(smoothstep(blur, -blur, at.y.abs().sub(1.7)));
  const pane = vec2(window.x.mul(2), 3.4).div(window.zw.max(1));
  const toBar = vec2(x, at.y).div(pane).add(window.zw.mul(0.5)).fract().sub(0.5).abs().oneMinus().sub(0.5).mul(pane);
  const open = smoothstep(bar - blur, bar + blur, min(toBar.x, toBar.y));
  return mix(1, inside.mul(open), min(window.z, 1));
}

/** `paper` is the shadow for the backdrop. Without it nothing can measure depths, and the width of the blur is fixed. */
function softShadow(
  depth: Texture, coord: Node<'vec3'>, softness: Node<'float'>, toward: Node<'vec3'>, paper: PaperShadow | null,
): Node<'float'> {
  return Fn((builder: NodeBuilder) => {
    const side = builder.material?.side;
    // Its threads are too thin to show how soft a shadow is, and its holes cost as much as they do.
    const cloth = builder.material?.userData.cloth === true;
    /** Penumbra in map units for one unit of depth. */
    const spread = softness.mul(DEPTH_RANGE / (2 * REACH));
    /** Nothing farther away than this can be found, so the blur ends there as well. */
    const widest = max(spread.mul(2 / DEPTH_RANGE), 4 / MAP_SIZE);
    if (builder.material?.userData.drawn === true) {
      // A drawing has one hard edge. The samples round off the steps of the map, and whoever reads this cuts it at a half.
      const radius = (side === BackSide ? 5 : 3.4) / MAP_SIZE;
      const taps = Array.from({ length: DRAWN_SAMPLES }, (_, i) => {
        const [away, angle] = [Math.sqrt((i + 0.5) / DRAWN_SAMPLES) * radius, i * 2.399963];
        return texture(depth, coord.xy.add(vec2(Math.cos(angle) * away, Math.sin(angle) * away))).compare(coord.z.sub(0.0004)).r as Node<'float'>;
      });
      return taps.reduce((a, b) => a.add(b)).div(DRAWN_SAMPLES);
    }
    // The inside of the cloth is a back side too, but lifted cloth is in the map itself and would shade itself.
    if (paper && side === BackSide && !cloth) return paper.lit(depth, coord, spread, widest);
    // A closed surface that faces away gets no light anyway.
    const lightable = side === FrontSide && !cloth ? dot(normalWorldGeometry, toward).greaterThan(0) : bool(true);
    // The widest blurs lie on the plain paper, where every bit of noise shows.
    const samples = cloth ? CLOTH_SAMPLES : side === BackSide ? PAPER_SAMPLES : SAMPLES;
    const lit = float(1).toVar();
    If(lightable, () => {
      const angle = interleavedGradientNoise(screenCoordinate.xy).mul(TURN);
      const blur = spread.mul(0.35 / DEPTH_RANGE).toVar();
      const search = float(0.12).toVar();
      const blocked = float(1).toVar();
      if (paper && !cloth) {
        search.assign(widest);
        const total = float(0).toVar();
        const found = float(0).toVar();
        Loop(SEARCH_SAMPLES, ({ i }) => {
          const at = coord.xy.add(vogelDiskSample(int(i), int(SEARCH_SAMPLES), angle).mul(search)).clamp(0, 1);
          const other = texture(depth).load(ivec2(at.mul(MAP_SIZE - 1))).r;
          If(other.lessThan(coord.z.sub(search.mul(0.04))), () => {
            total.addAssign(other);
            found.addAssign(1);
          });
        });
        blocked.assign(found);
        blur.assign(coord.z.sub(total.div(max(found, 1))).mul(spread));
      }
      // Blocked everywhere is the full shadow, and only the edges need the fine samples.
      If(blocked.greaterThanEqual(SEARCH_SAMPLES), () => {
        lit.assign(0);
      }).ElseIf(blocked.greaterThan(0), () => {
        const radius = min(max(blur, 1.5 / MAP_SIZE), search).toVar();
        const sum = float(0).toVar();
        Loop(samples, ({ i }) => {
          const at = coord.xy.add(vogelDiskSample(int(i), int(samples), angle).mul(radius));
          // A wide blur on a slope would shade itself, so the needed gap grows with the radius.
          sum.addAssign(texture(depth, at).compare(coord.z.sub(radius.mul(0.05))).r);
        });
        // Fades into the full shadow, which would show a seam otherwise.
        lit.assign(sum.div(samples).mul(blocked.sub(SEARCH_SAMPLES).negate().div(4).min(1)));
      });
    });
    return lit;
  })() as unknown as Node<'float'>;
}
