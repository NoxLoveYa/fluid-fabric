// A material that gets the key light with its shadow and does the rest of the lighting itself.

import { LightingModel, NodeMaterial, type LightsNode, type Node, type NodeBuilder, type Side } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';

/** The colour of the light has the shadow in it already. */
export type Shade = (keyLight: Node<'vec3'>, shadow: Node<'float'>) => Node<'vec3'>;
type Sum = { addAssign(value: Node): void };
type Product = { mulAssign(value: Node): void };

class KeyLighting extends LightingModel {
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

export class KeyLitMaterial extends NodeMaterial {
  constructor(private readonly shade: Shade, side: Side) {
    super();
    this.lights = true;
    this.side = side;
    // Three.js updates the uniforms of a material every frame only when one of its own nodes is set.
    this.colorNode = vec3(1);
  }
  override setupLightingModel(): LightingModel {
    return new KeyLighting(this.shade);
  }
}
