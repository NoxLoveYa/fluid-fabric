// The backdrop: a floor that curves up into a wall, like the paper roll of a photo studio. The settings choose what is
// printed on the paper, the environment lights it, and the object darkens it where it stands.

import {
  BackSide, Color, DataTexture, LatheGeometry, LightingModel, Mesh, NodeMaterial, Vector2, Vector3, type LightsNode, type Node,
  type NodeBuilder,
} from 'three/webgpu';
import {
  cameraPosition, dot, float, Fn, fwidth, interleavedGradientNoise, length, max, mix, normalize, positionWorld, screenCoordinate, screenSize, screenUV, smoothstep,
  texture, uniform, vec2, vec3,
} from 'three/tsl';
import type { Settings } from '../../contracts/settings';
import { emptyTexture, imageTexture } from './decal';
import { FLOOR_EXTENT, type Occlusion } from './occlusion';
import { directionOf, type Rig } from './rigs';

const FLOOR_RADIUS = 2.7;
const CURVE_RADIUS = 2.4;
const WALL_TOP = 9;
/** Grid lines per unit of length. Every fourth one is stronger. */
const LINES = 5;

type Shade = (keyLight: Node<'vec3'>, shadow: Node<'float'>) => Node<'vec3'>;
type Sum = { addAssign(value: Node): void };
type Product = { mulAssign(value: Node): void };

/** Hands the key light and its shadow to the colour, which does the rest of the lighting itself. */
class BackdropLighting extends LightingModel {
  constructor(private readonly shade: Shade) {
    super();
  }
  private shadow: Node<'float'> = float(1);
  private light: Node<'vec3'> = vec3(0);

  override start(builder: NodeBuilder): void {
    this.shadow = float(1).toVar('keyShadow');
    this.light = vec3(0).toVar('keyLight');
    super.start(builder);
  }
  /** The colour of the light has the shadow in it already. */
  override direct({ lightNode, lightColor }: Parameters<LightingModel['direct']>[0]): void {
    (this.light as unknown as Sum).addAssign(lightColor);
    const { shadowNode } = lightNode as Node & { shadowNode: Node<'float'> | null };
    if (shadowNode) (this.shadow as unknown as Product).mulAssign(shadowNode);
  }
  override finish(builder: NodeBuilder): void {
    const { outgoingLight } = (builder as NodeBuilder & { context: { outgoingLight: { assign(value: Node): void } } }).context;
    outgoingLight.assign(this.shade(this.light, this.shadow));
  }
  override isRequired(_lights: LightsNode): boolean {
    return true;
  }
}

class BackdropMaterial extends NodeMaterial {
  constructor(private readonly shade: Shade) {
    super();
    this.lights = true;
    // The profile runs outward and up, which makes the inside of the paper the back.
    this.side = BackSide;
    // Three.js updates the uniforms of a material every frame only when one of its own nodes is set.
    this.colorNode = vec3(1);
  }
  override setupLightingModel(): LightingModel {
    return new BackdropLighting(this.shade);
  }
}

const MODES: readonly Settings['background.mode'][] = ['solid', 'gradient', 'grid', 'image'];

export interface Backdrop {
  readonly mesh: Mesh;
  bind(occlusion: Occlusion): void;
  set(settings: Readonly<Settings>, rig: Rig): void;
  setImage(image: ImageBitmap | null): void;
  dispose(): void;
}

export function createBackdrop(): Backdrop {
  const colorA = uniform(new Color());
  const colorB = uniform(new Color());
  const mode = uniform(0);
  const image = texture(emptyTexture());
  const imageAspect = uniform(1);
  const emptyFloor = new DataTexture(new Uint8Array(4), 1, 1);
  const contact = texture(emptyFloor);

  const fill = uniform(new Vector3());
  const pool = uniform(new Vector3());
  const glows = [0, 1].map(() => ({ toward: uniform(new Vector3(0, 0, -1)), sharp: uniform(1), color: uniform(new Vector3()) }));
  const keyToward = uniform(new Vector3(0, 1, 0));
  let hasImage = false;
  let chosen: Settings['background.mode'] = 'gradient';
  // A link can ask for an image that did not come with it. The gradient stands in for it.
  const update = () => void (mode.value = MODES.indexOf(chosen === 'image' && !hasImage ? 'gradient' : chosen));

  const shade = Fn(([keyLight, shadow]: [Node<'vec3'>, Node<'float'>]) => {
    const aspect = screenSize.x.div(screenSize.y);
    const onScreen = screenUV.sub(0.5).mul(vec2(aspect, 1));
    const flat = positionWorld.xz;
    const away = length(flat).toVar();
    // The profile of the paper is known, so its normal needs no attribute: up on the floor, inward on the wall.
    const bent = away.sub(FLOOR_RADIUS).div(CURVE_RADIUS).clamp(0, 1);
    const normal = normalize(vec3(flat.div(max(away, 1e-4)).mul(bent.negate()), bent.pow(2).oneMinus().sqrt()).xzy);

    // The paper itself.
    const fromMiddle = length(onScreen.sub(vec2(0.02, -0.04)));
    const gradient = mix(colorA, colorB, smoothstep(0.12, 0.92, fromMiddle));
    const line = (scale: number, width: number) => {
      const at = flat.mul(scale);
      const near = at.sub(0.5).fract().sub(0.5).abs();
      const size = fwidth(at);
      const cover = smoothstep(size.mul(width).add(size), size.mul(width), near);
      // Lines closer than a few pixels turn into an even tone.
      return max(cover.x, cover.y).mul(smoothstep(0.35, 0.12, max(size.x, size.y)));
    };
    const fade = smoothstep(FLOOR_RADIUS + CURVE_RADIUS * 0.75, FLOOR_RADIUS * 0.45, away);
    const lines = max(line(LINES, 0.1).mul(0.42), line(LINES / 4, 0.35).mul(0.95)).mul(fade);
    const grid = mix(colorA, colorB, lines);
    const printed = mode.equal(0).select(colorA, mode.equal(2).select(grid, gradient));
    const paper = (printed as unknown as Node<'vec3'>).toVar();

    // Its light: everywhere, in a pool behind the object, and in the two glows of the environment.
    const view = normalize(positionWorld.sub(cameraPosition));
    const light = fill.add(pool.mul(fromMiddle.mul(1.5).pow(2).negate().exp())).toVar();
    for (const { toward, sharp, color } of glows) light.addAssign(color.mul(dot(view, toward).sub(1).mul(sharp).exp()));

    const inMap = flat.div(2 * FLOOR_EXTENT).add(0.5);
    const inside = smoothstep(FLOOR_EXTENT, FLOOR_EXTENT * 0.7, max(flat.x.abs(), flat.y.abs()));
    const hidden = contact.sample(inMap).r.mul(inside).mul(bent.oneMinus()).toVar();
    light.mulAssign(hidden.oneMinus().pow(1.35));
    // Paper scatters, so the light ends softly where the wall turns away from it.
    const slant = dot(normal, keyToward).add(0.6).max(0).div(1.6).pow(1.7).div(Math.PI);
    light.addAssign(keyLight.mul(slant).mul(hidden.mul(0.45).oneMinus()));

    // A picture keeps its own light. Only the shadows fall on it.
    const covering = vec2(aspect.div(imageAspect).min(1), imageAspect.div(aspect).min(1));
    const picture = image.sample(screenUV.sub(0.5).mul(covering).add(0.5)).rgb;
    const onFloor = bent.oneMinus();
    const dark = hidden.mul(0.85).oneMinus().mul(mix(1, shadow.mul(0.45).add(0.55), onFloor));
    // Long dark gradients would show steps of 8 bits.
    const grain = interleavedGradientNoise(screenCoordinate.xy).sub(0.5).mul(0.02).add(1);
    return mode.equal(3).select(picture.mul(dark), paper.mul(light).mul(grain));
  });

  const material = new BackdropMaterial((keyLight, shadow) => shade(keyLight, shadow) as unknown as Node<'vec3'>);
  const mesh = new Mesh(sweepGeometry(), material);
  mesh.name = 'backdrop';
  mesh.receiveShadow = true;
  // After everything opaque, so that hidden parts of it cost nothing.
  mesh.renderOrder = 1;

  return {
    mesh,
    bind({ floor, floorY }) {
      contact.value = floor;
      mesh.position.y = floorY;
    },
    set(settings, { backdrop, key }) {
      colorA.value.set(settings['background.colorA']);
      colorB.value.set(settings['background.colorB']);
      chosen = settings['background.mode'];
      update();
      const strength = settings['light.intensity'];
      const rotation = settings['light.rotation'];
      fill.value.set(...backdrop.fill).multiplyScalar(strength);
      pool.value.set(...backdrop.pool).multiplyScalar(strength);
      backdrop.glows.forEach((glow, i) => {
        const { toward, sharp, color } = glows[i]!;
        toward.value.set(...directionOf(glow.azimuth + rotation, glow.elevation));
        sharp.value = 1 / (1 - Math.cos((glow.spread * Math.PI) / 180));
        color.value.set(...glow.color).multiplyScalar(strength);
      });
      keyToward.value.set(...directionOf(key.azimuth + rotation, key.elevation));
    },
    setImage(bitmap) {
      const old = image.value;
      hasImage = bitmap !== null;
      image.value = bitmap ? imageTexture(bitmap) : emptyTexture();
      if (bitmap) imageAspect.value = bitmap.width / bitmap.height;
      old.dispose();
      update();
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
      image.value.dispose();
      emptyFloor.dispose();
    },
  };
}

/** Floor, quarter circle and wall, turned around the vertical axis. It faces inward, so from outside it is not drawn. */
function sweepGeometry(): LatheGeometry {
  const steps = 32;
  const profile = [new Vector2(0, 0), new Vector2(FLOOR_RADIUS, 0)];
  for (let i = 1; i <= steps; i++) {
    const angle = (i / steps) * (Math.PI / 2);
    profile.push(new Vector2(FLOOR_RADIUS + CURVE_RADIUS * Math.sin(angle), CURVE_RADIUS * (1 - Math.cos(angle))));
  }
  profile.push(new Vector2(FLOOR_RADIUS + CURVE_RADIUS, WALL_TOP));
  return new LatheGeometry(profile, 96);
}
