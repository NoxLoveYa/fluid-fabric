// The fabric layer: back faces, front faces and loose threads, plus the fine shadow that belongs on the object.

import { BufferAttribute, BufferGeometry, Color, Group, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial, type Material, type Vector4 } from 'three/webgpu';
import { FLUID_IDS, type FabricType, type Settings } from '../../contracts/settings';
import type { FabricOutputs, SegmentOutputs } from '../../contracts/simulation';
import { FINENESS, weaveCells, type WeaveTile } from '../../contracts/weave';
import { createDecal } from '../scene/decal';
import type { Openness } from '../scene/object';
import { createFabricLook, NOISE_CELLS, TEXTILES } from './look';
import type { ToonLook } from '../toon/look';
import { clothMaterial, contactMaterial, drawnMaterials, threadMaterial } from './materials';
import { weaveTextures, type WeaveTextures } from './weave';

export interface FabricLayer {
  /** Premultiplied colour and depth, back faces first. */
  readonly group: Group;
  /** Black with an alpha. Draw it right after the object and before anything that lies on it. */
  readonly contact: Group;
  bind(fabric: FabricOutputs, threads: SegmentOutputs): void;
  setWeave(tile: WeaveTile): void;
  setDecalImage(image: ImageBitmap | null): void;
  /** `toLight` is the unit direction to the key light, `keyShare` its part of the light on the object. */
  set(settings: Readonly<Settings>, toLight: readonly [number, number, number], keyShare: number): void;
  /** Before every frame. */
  update(): void;
  /** Lets go of the buffers of the simulation. */
  release(): void;
  dispose(): void;
}

const fluidColor = new Color();

export function createFabricLayer(openness: Openness, toon: ToonLook): FabricLayer {
  const look = createFabricLook();
  const decal = createDecal();
  const group = new Group();
  const contact = new Group();
  let weave: WeaveTextures | null = null;
  let type: FabricType = 'fishnet';
  let printed = false;
  let drawn = false;
  /** The materials of the style that is not shown, so that switching back builds nothing. */
  let spare: Record<'back' | 'front' | 'contact' | 'loose', Material> | null = null;
  let bound: { readonly fabric: FabricOutputs; readonly threads: SegmentOutputs } | null = null;
  let parts: { readonly back: Mesh; readonly front: Mesh; readonly contact: Mesh; readonly loose: Mesh<InstancedBufferGeometry> } | null = null;

  /** New shaders are needed only for another type, other buffers, or a decal that comes or goes. */
  function dress(): void {
    if (!parts || !bound) return;
    if (spare) for (const material of Object.values(spare)) material.dispose();
    spare = null;
    const maps = { fabric: bound.fabric, decal: printed ? decal : null };
    const materials: Record<keyof typeof parts, Material> = drawn ? drawnMaterials(look, toon, type, maps, openness) : {
      back: clothMaterial(look, type, maps, openness, false),
      front: clothMaterial(look, type, maps, openness, true),
      contact: contactMaterial(look, type, bound.fabric, openness),
      loose: threadMaterial(look, type, openness),
    };
    for (const name of Object.keys(parts) as (keyof typeof parts)[]) {
      (parts[name].material as Material).dispose();
      parts[name].material = materials[name];
    }
  }

  function show(): void {
    if (!parts) return;
    // In the drawn style this mesh is the line around lifted cloth, which belongs to the other layer.
    parts.contact.visible = drawn || type !== 'latex';
    if (drawn) group.add(parts.contact);
    else contact.add(parts.contact);
    parts.contact.layers.mask = (drawn ? parts.front : contact).layers.mask;
  }

  function restyle(): void {
    if (!parts) return;
    const now = Object.fromEntries(Object.entries(parts).map(([name, mesh]) => [name, mesh.material])) as NonNullable<typeof spare>;
    if (!spare) {
      // Not disposed, only put away.
      for (const mesh of Object.values(parts)) mesh.material = new MeshBasicNodeMaterial();
      dress();
    } else for (const name of Object.keys(parts) as (keyof typeof parts)[]) parts[name].material = spare[name];
    spare = now;
    show();
  }

  function resize(settings: Readonly<Settings>): void {
    if (!bound) return;
    const [width, height] = bound.fabric.uvWorldSize;
    const [around, along] = weaveCells([width, height], settings['fabric.netSize']);
    look.cells.value.set(around, along);
    look.worldSize.value.set(width, height);
    // A whole number, so that the noise closes as well.
    look.blotches.value.set(Math.max(1, Math.round(width / (0.05 * NOISE_CELLS))), Math.max(1, Math.round(height / (0.05 * NOISE_CELLS))));
    look.netSize.value = Math.sqrt((width / around) * (height / along));
    look.decalPlace.value.set(
      settings['decal.fabric.u'], settings['decal.fabric.v'], (Math.min(width, height) * settings['decal.fabric.scale']) / 2,
    );
  }

  let last: Readonly<Settings> | null = null;

  /** A cord of two yarns turns once in a few times its width. A whole number has no seam. */
  function twist(settings: Readonly<Settings>): void {
    const width = settings['fabric.threadThickness'] * TEXTILES[type].fullness;
    look.twists.value = Math.max(2, Math.round((0.45 * FINENESS[type]) / width));
  }

  function release(): void {
    if (!parts) return;
    for (const { geometry, material } of Object.values(parts)) {
      // Disposing a geometry destroys the GPU buffers of its attributes, and most of these belong to the simulation.
      geometry.setIndex(null);
      for (const name of Object.keys(geometry.attributes)) geometry.deleteAttribute(name);
      geometry.dispose();
      (material as Material).dispose();
    }
    if (spare) for (const material of Object.values(spare)) material.dispose();
    spare = null;
    group.clear();
    contact.clear();
    parts = null;
    bound = null;
  }

  return {
    group, contact, release,

    bind(fabric, threads) {
      release();
      const cloth = clothGeometry(fabric);
      parts = {
        back: new Mesh(cloth), front: new Mesh(cloth), contact: new Mesh(clothGeometry(fabric)), loose: new Mesh(ribbonGeometry(threads)),
      };
      bound = { fabric, threads };
      dress();
      if (last) resize(last);
      Object.values(parts).forEach((mesh, order) => {
        // Three.js cannot see bounds that the simulation writes.
        mesh.frustumCulled = false;
        mesh.receiveShadow = true;
        mesh.renderOrder = order;
      });
      parts.contact.renderOrder = -1;
      parts.contact.receiveShadow = false;
      parts.front.castShadow = true;
      group.add(parts.back, parts.front, parts.loose);
      show();
    },

    setWeave(tile) {
      const old = weave;
      weave = weaveTextures(tile);
      look.tile.value = weave.tile;
      look.frame.value = weave.frame;
      look.coverage.value = weave.coverage;
      look.steepness.value = weave.steepness;
      old?.dispose();
      if (tile.type === type) return;
      type = tile.type;
      if (last) twist(last);
      dress();
      show();
    },

    setDecalImage: (image) => decal.setImage(image),

    set(settings, toLight, keyShare) {
      last = settings;
      look.color.value.set(settings['fabric.color']);
      look.thickness.value = settings['fabric.threadThickness'];
      look.sheerness.value = settings['fabric.sheerness'];
      look.sheen.value = settings['fabric.sheen'];
      twist(settings);
      FLUID_IDS.forEach((id, i) => {
        const { r, g, b } = fluidColor.set(settings[`fluid.${id}.color`]);
        (look.fluids.array![i] as Vector4).set(r, g, b, (1.02 - settings[`fluid.${id}.transparency`]) ** 1.5);
      });
      look.toLight.value.set(...toLight);
      look.keyShare.value = keyShare;
      decal.set(
        settings['decal.fabric.pattern'], settings['decal.fabric.color'], settings['decal.fabric.rotation'],
        settings['decal.fabric.opacity'],
      );
      resize(settings);
      if (drawn !== (settings['style.mode'] === 'toon')) {
        drawn = !drawn;
        restyle();
      }
      if (printed === (settings['decal.fabric.pattern'] !== 'none')) return;
      printed = !printed;
      dress();
    },

    update() {
      if (parts && bound && !bound.threads.drawArgs) {
        parts.loose.geometry.instanceCount = bound.threads.count;
        parts.loose.visible = bound.threads.count > 0;
      }
    },

    dispose() {
      release();
      weave?.dispose();
      decal.dispose();
      look.noise.value.dispose();
    },
  };
}

function clothGeometry(fabric: FabricOutputs): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setIndex(fabric.index);
  for (const name of ['gridUv', 'position', 'normal', 'tangent', 'strain'] as const) geometry.setAttribute(name, fabric[name]);
  return geometry;
}

/** One quad per piece, as the indirect arguments of the simulation expect. */
function ribbonGeometry({ a, b, drawArgs }: SegmentOutputs): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('endA', a);
  geometry.setAttribute('endB', b);
  if (drawArgs) geometry.setIndirect(drawArgs);
  return geometry;
}
