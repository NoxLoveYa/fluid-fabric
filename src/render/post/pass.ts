// Full-screen passes, and the targets that they draw into.

import { HalfFloatType, LinearFilter, NodeMaterial, QuadMesh, RenderTarget, RGBAFormat, type Node, type PixelFormat, type WebGPURenderer } from 'three/webgpu';

export interface Pass {
  readonly target: RenderTarget;
  readonly material: NodeMaterial;
  render(renderer: WebGPURenderer): void;
  dispose(): void;
}

/** Linear light in half floats. `count` is the number of pictures that one pass draws at the same time. */
export function pictureTarget(name: string, format: PixelFormat = RGBAFormat, count = 1): RenderTarget {
  const target = new RenderTarget(1, 1, { type: HalfFloatType, format, count, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  for (const texture of target.textures) {
    texture.name = name;
    texture.generateMipmaps = false;
  }
  return target;
}

/** `before` sets what differs when several passes share one material. */
export function fullScreen(node: Node, target: RenderTarget): Pass {
  const material = new NodeMaterial();
  material.name = target.texture.name;
  material.depthTest = material.depthWrite = false;
  material.fragmentNode = node as Node<'vec4'>;
  const quad = new QuadMesh(material);
  return {
    target, material,
    render(renderer) {
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.setRenderTarget(null);
    },
    dispose() {
      material.dispose();
      target.dispose();
    },
  };
}
