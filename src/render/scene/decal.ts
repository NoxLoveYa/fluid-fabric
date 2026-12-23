// Decal patterns. They are drawn on a square from -1 to 1, and whoever uses them decides how the square lies on a surface.

import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace, Texture, Vector2, type Node } from 'three/webgpu';
import { atan, cos, dot, Fn, float, fract, fwidth, If, length, max, round, select, sin, smoothstep, texture, uniform, vec2, vec4 } from 'three/tsl';
import type { SettingsPatch } from '../../contracts/settings';

export type DecalPattern = NonNullable<SettingsPatch['decal.object.pattern']>;
/** The order gives the number that the shader compares with. */
const PATTERNS: readonly DecalPattern[] = ['none', 'stripes', 'dots', 'stars', 'swirl', 'image'];

export interface Decal {
  /** Colour in linear light, and coverage with the opacity already in it. */
  at(point: Node<'vec2'>): Node<'vec4'>;
  /** Turns a point against the angle of the decal and scales it, so that the decal reaches from -1 to 1. */
  place(offset: Node<'vec2'>, halfSize: Node<'float'>): Node<'vec2'>;
  set(pattern: DecalPattern, color: string, degrees: number, opacity: number): void;
  setImage(image: ImageBitmap | null): void;
  dispose(): void;
}

export function createDecal(): Decal {
  const pattern = uniform(0);
  const color = uniform(new Color());
  const turn = uniform(new Vector2(1, 0));
  const opacity = uniform(1);
  /** Half width and half height of the image inside the square. */
  const fit = uniform(new Vector2(1, 1));
  const image = texture(emptyTexture());
  let hasImage = false;
  let chosen: DecalPattern = 'none';
  // Without a file there is nothing to show, so the decal stays away.
  const update = () => void (pattern.value = chosen === 'image' && !hasImage ? 0 : PATTERNS.indexOf(chosen));

  const at = Fn(([point]: [Node<'vec2'>]) => {
    const p = point.toVar();
    const soft = max(length(fwidth(p)).mul(0.6), 1e-4).toVar();
    const inUv = p.div(fit).mul(vec2(0.5, -0.5)).add(0.5).toVar();
    // Sampled outside the branches, because WGSL allows that only in uniform control flow.
    const picture = image.sample(inUv).toVar();
    const out = vec4(color, 0).toVar();
    If(pattern.equal(PATTERNS.indexOf('stripes')), () => {
      out.a.assign(stripes(p, soft));
    }).ElseIf(pattern.equal(PATTERNS.indexOf('dots')), () => {
      out.a.assign(dots(p, soft));
    }).ElseIf(pattern.equal(PATTERNS.indexOf('stars')), () => {
      out.a.assign(stars(p, soft));
    }).ElseIf(pattern.equal(PATTERNS.indexOf('swirl')), () => {
      out.a.assign(swirl(p, soft));
    }).ElseIf(pattern.equal(PATTERNS.indexOf('image')), () => {
      const edge = p.abs().sub(fit);
      out.assign(vec4(picture.rgb, picture.a.mul(covers(max(edge.x, edge.y), soft))));
    });
    out.a.mulAssign(opacity);
    return out;
  });

  return {
    at: (point) => at(point) as unknown as Node<'vec4'>,
    place(offset, halfSize) {
      const turned = vec2(dot(offset, turn), offset.y.mul(turn.x).sub(offset.x.mul(turn.y)));
      return turned.div(halfSize);
    },
    set(next, hex, degrees, share) {
      chosen = next;
      update();
      color.value.set(hex);
      const angle = (degrees * Math.PI) / 180;
      turn.value.set(Math.cos(angle), Math.sin(angle));
      opacity.value = share;
    },
    setImage(bitmap) {
      const old = image.value;
      hasImage = bitmap !== null;
      image.value = bitmap ? imageTexture(bitmap) : emptyTexture();
      if (bitmap) {
        const longest = Math.max(bitmap.width, bitmap.height);
        fit.value.set(bitmap.width / longest, bitmap.height / longest);
      }
      old.dispose();
      update();
    },
    dispose: () => image.value.dispose(),
  };
}

/** The first row of the picture is at v = 0. */
export function imageTexture(image: ImageBitmap): Texture {
  const result = new Texture(image);
  result.colorSpace = SRGBColorSpace;
  // Neither backend flips an ImageBitmap in the same way, so the shaders count from the top instead.
  result.flipY = false;
  result.magFilter = LinearFilter;
  result.minFilter = LinearMipmapLinearFilter;
  result.generateMipmaps = true;
  result.anisotropy = 8;
  result.needsUpdate = true;
  return result;
}

/** One texel stands in until there is an image. It has the same kind of format, so the shader stays valid. */
export function emptyTexture(): Texture {
  const result = new DataTexture(new Uint8Array(4), 1, 1);
  result.colorSpace = SRGBColorSpace;
  result.needsUpdate = true;
  return result;
}

type Shape = (p: Node<'vec2'>, soft: Node<'float'>) => Node<'float'>;

/** Coverage from a signed distance that is negative inside. */
function covers(distance: Node<'float'>, soft: Node<'float'>): Node<'float'> {
  return smoothstep(soft.negate(), soft, distance).oneMinus();
}

/** A round badge of bars that get thinner toward the top. */
const stripes: Shape = (p, soft) => {
  const count = 4.5;
  const width = p.y.mul(-0.16).add(0.27);
  const bar = fract(p.y.mul(count)).sub(0.5).abs().sub(width).div(count);
  return covers(max(bar, length(p).sub(1)), soft);
};

/** A halftone of dots on a turned grid that shrink toward the rim. */
const dots: Shape = (p, soft) => {
  const count = 6.5;
  const turned = vec2(p.x.add(p.y), p.y.sub(p.x)).mul(Math.SQRT1_2 * count);
  const cell = round(turned);
  const fromMiddle = length(cell).div(count);
  const radius = fromMiddle.pow(2).mul(-0.42).add(0.47);
  const dot = length(turned.sub(cell)).sub(radius).div(count);
  return covers(dot, soft).mul(select(fromMiddle.lessThan(0.98), float(1), float(0)));
};

/** A large star in a ring of ten small ones. */
const stars: Shape = (p, soft) => {
  const sector = (2 * Math.PI) / 10;
  const angle = round(atan(p.y, p.x).div(sector)).mul(sector);
  const [c, s] = [cos(angle), sin(angle)];
  // Its own turned copy of the small star, with the tip pointing outward.
  const small = vec2(p.y.mul(c).sub(p.x.mul(s)), p.x.mul(c).add(p.y.mul(s)).sub(0.86));
  return covers(starDistance(p, 0.62).min(starDistance(small, 0.13)), soft);
};

/** Signed distance to a star with five points, the first one up. */
function starDistance(point: Node<'vec2'>, size: number): Node<'float'> {
  const depth = 0.45;
  const [k1x, k1y] = [Math.cos(Math.PI / 5), -Math.sin(Math.PI / 5)];
  const k1 = vec2(k1x, k1y);
  const k2 = vec2(-k1x, k1y);
  let p: Node<'vec2'> = vec2(point.x.abs(), point.y);
  p = p.sub(k1.mul(max(dot(k1, p), 0).mul(2)));
  p = p.sub(k2.mul(max(dot(k2, p), 0).mul(2)));
  p = vec2(p.x.abs(), p.y.sub(size));
  const side = vec2(-k1y, k1x).mul(depth).sub(vec2(0, 1));
  const along = dot(p, side).div(dot(side, side)).clamp(0, size);
  const distance = length(p.sub(side.mul(along)));
  return distance.mul(p.y.mul(side.x).sub(p.x.mul(side.y)).sign());
}

/** Six arms that wind up toward the middle. */
const swirl: Shape = (p, soft) => {
  const arms = 6;
  const wind = 5.2;
  const radius = max(length(p), 0.02);
  const phase = atan(p.y, p.x).mul(arms).add(radius.mul(wind));
  const slope = length(vec2(wind, radius.reciprocal().mul(arms)));
  return covers(max(sin(phase).div(slope), radius.sub(1)), soft);
};
