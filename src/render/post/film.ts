// Vignette and film grain, the last two effects.

import { DataTexture, LinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType, Vector4, type Node } from 'three/webgpu';
import { float, mix, screenCoordinate, screenSize, screenUV, texture, uniform, vec2, vec3 } from 'three/tsl';

/** Texels on one side of the tile of grain. */
const TILE = 256;
/** Standard deviation of the grain in the middle tones at full strength, where 1 is the way from black to white. */
const GRAIN = 0.085;
/** Share of the grain that is different in red, green and blue. */
const COLORED = 0.3;
/** How the corners lose light at full strength. */
const DARKENING = 0.9;

/** Darkens towards the corners, in a circle and without any edge. The middle stays as it is. */
export function vignetted(color: Node<'vec3'>, amount: Node<'float'>): Node<'vec3'> {
  const wide = vec2(screenSize.x.div(screenSize.y), 1);
  const from = screenUV.sub(0.5).mul(wide).toVar();
  /** 0 in the middle, 1 in the corners. */
  const away = from.dot(from).div(wide.dot(wide).mul(0.25));
  const passes = away.mul(amount).mul(DARKENING).add(1);
  return color.div(passes.mul(passes));
}

/** Standard deviation of the noise that hides the steps of 8 bits in a smooth gradient, in such steps. */
const DITHER = 0.5;

export interface Grain {
  /**
   * On a picture as the screen shows it, after the conversion to its colour space. Without film there is only as much
   * noise as smooth gradients need.
   */
  on(color: Node<'vec3'>, film: boolean): Node<'vec3'>;
  set(amount: number, height: number): void;
  /** Another pattern for each number. */
  shake(number: number): void;
  dispose(): void;
}

export function createGrain(random: () => number): Grain {
  const noise = noiseTile(random);
  /** Offset of the tile, and texels per pixel. */
  const place = uniform(new Vector4(0, 0, 1, 0));
  const strength = uniform(0);
  return {
    on(color, film) {
      const speck = texture(noise, screenCoordinate.xy.mul(place.z).div(TILE).add(place.xy)).level(float(0)).sub(0.5).toVar();
      const dither = (DITHER * 8) / 255;
      if (!film) return color.add(speck.rgb.mul(dither));
      const light = color.dot(vec3(0.299, 0.587, 0.114)).clamp(0, 1).toVar();
      // Film is grainy where it is neither clear nor black. A little is left everywhere, against steps in smooth gradients.
      const middle = light.mul(light.oneMinus()).mul(4).mul(0.8).add(0.2);
      return color.add(mix(vec3(speck.a), speck.rgb, COLORED).mul(middle.mul(strength).add(dither)));
    },
    set(amount, height) {
      // 0.5 is about four standard deviations of the tile.
      strength.value = amount * GRAIN * 8;
      // Film has grains of a fixed size on the picture, but none can be smaller than a pixel.
      place.value.z = Math.min(1, 1080 / height);
    },
    shake(number) {
      place.value.x = (number * 0.754877) % 1;
      place.value.y = (number * 0.569840) % 1;
    },
    dispose: () => noise.dispose(),
  };
}

/** Fine noise without slow waves, which would show how the tile repeats. */
function noiseTile(random: () => number): DataTexture {
  const count = TILE * TILE;
  const data = new Uint8Array(count * 4);
  const wrap = (x: number, y: number) => ((y + TILE) % TILE) * TILE + ((x + TILE) % TILE);
  for (let channel = 0; channel < 4; channel++) {
    const plain = Float32Array.from({ length: count }, () => random() + random() + random() - 1.5);
    const fine = new Float32Array(count);
    let square = 0;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      let around = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) around += plain[wrap(x + dx, y + dy)]!;
      const value = plain[y * TILE + x]! - (around / 9) * 0.8;
      fine[y * TILE + x] = value;
      square += value * value;
    }
    const scale = 0.125 / Math.sqrt(square / count);
    for (let i = 0; i < count; i++) data[i * 4 + channel] = Math.round(Math.min(1, Math.max(0, 0.5 + fine[i]! * scale)) * 255);
  }
  const tile = new DataTexture(data, TILE, TILE, RGBAFormat, UnsignedByteType);
  tile.name = 'grain';
  tile.wrapS = tile.wrapT = RepeatWrapping;
  tile.minFilter = tile.magFilter = LinearFilter;
  tile.needsUpdate = true;
  return tile;
}
