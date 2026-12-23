// Fabric as a drawing: threads in one flat colour, stains and film with a clean edge, and hard highlights on latex.

import { BackSide, DoubleSide, FrontSide, type Node, type NodeMaterial } from 'three/webgpu';
import { dot, float, max, mix, output, positionWorld, smoothstep, vec3, vec4 } from 'three/tsl';
import type { FabricType } from '../../contracts/settings';
import type { FabricLook } from '../fabric/look';
import { fabricSurface, type FabricMaps } from '../fabric/surface';
import { KeyLitMaterial } from '../scene/keyLit';
import type { Openness } from '../scene/object';
import { isClosed } from './hull';
import { arrives, crisp, glint, highlight, lifted, stepsDown, toned, turnedTo, type ToonLook } from './look';

type Float = Node<'float'>;
/** Pigment per thread where the stain ends. */
const STAINED = 0.3;

export function drawnClothMaterial(look: FabricLook, toon: ToonLook, type: FabricType, maps: FabricMaps, openness: Openness, front: boolean): NodeMaterial {
  const surface = fabricSurface(look, type, maps, front);
  const film = crisp(surface.film.a.mul(surface.closes), 0.0011).mul(surface.kept).toVar();
  const slant = dot(surface.outward, surface.view).abs().toVar();
  let threads: Float = surface.threads;
  // Nylon in flat steps: clearer in the middle, denser towards the outline.
  if (type === 'nylon') {
    const dense = surface.threads.toVar();
    threads = mix(mix(dense.mul(0.82), dense.mul(0.6).add(0.3), crisp(slant, 0.62).oneMinus()), dense.mul(0.35).add(0.62), crisp(slant, 0.34).oneMinus()).mul(surface.kept);
  }
  // A clean cut: the drawn thread ends before the real one falls apart into its fibres.
  const cutAt = type === 'latex' ? 0.5 : 0.8;
  threads = type === 'latex' ? crisp(surface.cut, cutAt) : threads.mul(crisp(surface.cut, cutAt));
  // Far away, half covered pixels would mix the fabric with what is below it to a muddy tone.
  if (type === 'knit') threads = smoothstep(0, 0.7, threads);
  if (type === 'lace') threads = smoothstep(0.1, 0.62, threads);
  const cover = max(threads, film.mul(0.96)).toVar();

  const material = new KeyLitMaterial((keyLight) => {
    const normal = surface.facing;
    const open = openness.diffuse(positionWorld, normal).toVar();
    const turned = turnedTo(toon, normal).sub(open.oneMinus().mul(0.12));
    const relief = type === 'knit' ? crisp(surface.relief, 0.5).oneMinus().mul(surface.far.oneMinus()).mul(0.8) : float(0);
    const down = stepsDown(toon, turned, arrives(toon, keyLight)).add(relief).add(front ? 0 : 0.7).toVar();
    const stained = crisp(surface.amount, STAINED).toVar();
    // Pigment that dried at the rim: a thin darker line just inside of the edge.
    const rim = stained.mul(crisp(surface.amount, STAINED + 0.1).oneMinus()).mul(0.7);
    const dry = mix(surface.dye, surface.dye.mul(surface.dye.mul(0.4).add(0.45)), crisp(surface.moist, 0.4));
    const soaked = toned(toon, mix(dry, surface.pigment, stained), down.add(rim));
    const eye = surface.view;
    let color = soaked;
    if (type === 'latex') {
      const lip = crisp(slant.oneMinus().mul(smoothstep(0.35, -0.15, dot(normal, toon.toLight)).mul(0.45).add(0.55)), 0.72);
      color = mix(color, lifted(surface.dye, 0.4).mul(toon.rim), lip.mul(0.8));
      const shine = highlight(toon, normal, eye, float(look.sheen).mul(0.8)).mul(crisp(down, 0.2).oneMinus()).toVar();
      color = mix(color, glint(shine), shine);
    }
    if (type === 'nylon') color = mix(color, lifted(surface.dye, 0.42), crisp(dot(normal, toon.toLight.add(eye).normalize()), 0.965).mul(look.sheen).mul(0.7));
    color = mix(color, toned(toon, surface.filmColor, down.mul(0.7)), film);
    color = mix(color, vec3(1), film.mul(highlight(toon, normal, eye, float(0.3))).mul(0.9));
    // The end of a closed sheet gets a line, like every other edge.
    if (isClosed(type)) color = mix(color, toon.ink as unknown as Node<'vec3'>, crisp(surface.cut.sub(cutAt).div(max(surface.cut.fwidth(), 0.004)), toon.line).oneMinus());
    return color as Node<'vec3'>;
  }, front ? FrontSide : BackSide);
  material.name = `fabric-${type}-${front ? 'front' : 'back'}-drawn`;
  material.transparent = true;
  material.premultipliedAlpha = true;
  material.userData.drawn = true;
  material.maskNode = cover.greaterThan(0.012);
  material.outputNode = vec4(output.rgb.mul(cover), cover);
  return material;
}

/** A loose thread is one stroke in the colour of the fabric. `cover` and `position` come from the realistic one. */
export function drawnThreadMaterial(look: FabricLook, toon: ToonLook, shape: { readonly position: Node<'vec3'>; readonly cover: Float }): NodeMaterial {
  const material = new KeyLitMaterial((keyLight) => toned(toon, look.color as unknown as Node<'vec3'>, arrives(toon, keyLight).oneMinus()), DoubleSide);
  Object.assign(material, { transparent: true, premultipliedAlpha: true, forceSinglePass: true });
  material.name = 'loose-thread-drawn';
  material.userData.drawn = true;
  material.positionNode = shape.position;
  const cover = smoothstep(0, 0.35, shape.cover);
  material.outputNode = vec4(output.rgb.mul(cover), cover);
  return material;
}
