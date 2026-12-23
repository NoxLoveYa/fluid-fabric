// A picture that the user chose, as a texture and as the colour that a shader reads from it.

import { DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, SRGBColorSpace, Texture, type Node } from 'three/webgpu';
import { colorSpaceToWorking, max, select, texture, uniform, vec4 } from 'three/tsl';

export interface Picture {
  /** Colour in linear light, not premultiplied, and alpha. The first row of the picture is at v = 0. */
  at(point: Node<'vec2'>): Node<'vec4'>;
  /** `image` has premultiplied alpha. `null` takes the picture away. */
  set(image: ImageBitmap | null): void;
  dispose(): void;
}

export function createPicture(): Picture {
  const texels = texture(emptyTexture());
  /** 1 when the texels are premultiplied and still in sRGB, so that the shader has to do the rest. */
  const encoded = uniform(0);
  return {
    at(point) {
      const seen = texels.sample(point).toVar();
      const straight = (colorSpaceToWorking(seen.rgb.div(max(seen.a, 1e-4)), SRGBColorSpace) as unknown as Node<'vec4'>).rgb;
      return vec4(select(encoded.greaterThan(0.5), straight, seen.rgb), seen.a);
    },
    set(image) {
      const old = texels.value;
      const opaque = image === null || isOpaque(image);
      encoded.value = opaque ? 0 : 1;
      texels.value = image ? imageTexture(image, opaque) : emptyTexture();
      old.dispose();
    },
    dispose: () => texels.value.dispose(),
  };
}

function isOpaque(image: ImageBitmap): boolean {
  const { width, height } = image;
  const pen = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  pen.drawImage(image, 0, 0);
  const { data } = pen.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 255) return false;
  return true;
}

/**
 * An opaque picture is decoded by the sampler, so that it is filtered in linear light. A transparent one is filtered
 * premultiplied, which only works on the values as they are.
 */
function imageTexture(image: ImageBitmap, opaque: boolean): Texture {
  const result = new Texture(image);
  result.colorSpace = opaque ? SRGBColorSpace : NoColorSpace;
  result.premultiplyAlpha = !opaque;
  // Neither backend flips an ImageBitmap in the same way, so the shaders count from the top instead.
  result.flipY = false;
  result.magFilter = LinearFilter;
  result.minFilter = LinearMipmapLinearFilter;
  result.generateMipmaps = true;
  result.anisotropy = 8;
  result.needsUpdate = true;
  return result;
}

/**
 * One texel stands in until there is an image. It has the same kind of format, so the shader stays valid, and the same
 * filters, because three.js builds a WebGPU shader without filtering when the first texture has none.
 */
function emptyTexture(): Texture {
  const result = new DataTexture(new Uint8Array(4), 1, 1);
  result.colorSpace = SRGBColorSpace;
  result.magFilter = LinearFilter;
  result.minFilter = LinearMipmapLinearFilter;
  result.needsUpdate = true;
  return result;
}
