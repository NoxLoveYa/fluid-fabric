// Turns the panels of a rig into the reflections and the soft light of the scene.

import {
  BackSide, BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, Object3D, PlaneGeometry,
  PMREMGenerator, Scene, SphereGeometry, type CubeRenderTarget, type WebGPURenderer,
} from 'three/webgpu';
import { attribute, float, fwidth, length, max, mix, positionGeometry, select, smoothstep, uv, vec2 } from 'three/tsl';
import { directionOf, RIGS, type EnvironmentName, type Panel, type Rgb, type Rig } from './rigs';

const PANEL_DISTANCE = 5;
const DOME_RADIUS = 20;
/** Width of the bars of a window, as a share of one pane. */
const BAR = 0.09;

export interface EnvironmentMap {
  /** Draws another environment into the same texture, so no material has to change. */
  show(name: EnvironmentName): void;
  readonly texture: CubeRenderTarget['texture'];
  dispose(): void;
}

export function createEnvironment(renderer: WebGPURenderer, first: EnvironmentName, faceSize: number): EnvironmentMap {
  const generator = new PMREMGenerator(renderer);
  const panels = panelMaterial();
  const dome = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  dome.colorNode = attribute('glow', 'vec3');

  function draw(name: EnvironmentName, renderTarget?: CubeRenderTarget): CubeRenderTarget {
    const scene = new Scene();
    const { dome: sky, panels: lights } = RIGS[name];
    scene.add(new Mesh(domeGeometry(sky), dome), ...lights.map((panel, i) => panelMesh(panel, panels, i + 1)));
    const target = generator.fromScene(scene, 0, 0.1, 100, { size: faceSize, ...(renderTarget && { renderTarget }) });
    for (const child of scene.children as Mesh[]) {
      child.geometry.dispose();
      // The materials live on, and without this three.js would keep a render object for every one of these meshes.
      child.dispatchEvent({ type: 'dispose' } as never);
    }
    return target;
  }

  const target = draw(first);
  let drawn = first;
  return {
    texture: target.texture,
    show(name) {
      if (name !== drawn) draw((drawn = name), target);
    },
    dispose() {
      target.dispose();
      generator.dispose();
      panels.dispose();
      dome.dispose();
    },
  };
}

function domeGeometry({ top, horizon, bottom }: Rig['dome']): BufferGeometry {
  const geometry = new SphereGeometry(DOME_RADIUS, 32, 48);
  const position = geometry.getAttribute('position');
  const glow = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const height = position.getY(i) / DOME_RADIUS;
    const share = Math.abs(height) ** 0.6;
    const end = height > 0 ? top : bottom;
    for (let k = 0; k < 3; k++) glow[i * 3 + k] = horizon[k]! + (end[k]! - horizon[k]!) * share;
  }
  geometry.setAttribute('glow', new BufferAttribute(glow, 3));
  return geometry;
}

/** One material for every panel. What differs is in the attributes, so a new environment compiles no shader. */
function panelMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide, transparent: true, depthWrite: false, depthTest: false });
  const shape = attribute('shape', 'vec4');
  const [aspect, soft, round] = [shape.x, shape.y, shape.z];
  const panes = attribute('panes', 'vec2');

  // Distance to the edge as a share of the shorter half side: 1 in the middle, 0 at the edge.
  const point = uv().mul(2).sub(1);
  const half = vec2(max(aspect, 1), max(aspect.reciprocal(), 1));
  const inside = half.sub(point.abs().mul(half));
  const rectangle = inside.x.min(inside.y);
  const ellipse = length(point).oneMinus();
  const edge = mix(rectangle, ellipse, round);
  const cover = smoothstep(0, max(soft, 0.02), edge);

  const pane = uv().mul(panes).fract().sub(0.5).abs();
  const blur = max(fwidth(uv().mul(panes)), 0.001);
  const bars = smoothstep(vec2(0.5 - BAR).add(blur), vec2(0.5 - BAR).sub(blur), pane);
  const open = select(panes.x.greaterThan(1), bars.x.mul(bars.y), float(1));

  // A softbox is brightest in front of its lamp.
  const lamp = length(point).pow(2).mul(-0.22).add(1.1);
  material.colorNode = attribute('glow', 'vec3').mul(lamp);
  material.opacityNode = cover.mul(open);
  material.positionNode = positionGeometry;
  return material;
}

function panelMesh(panel: Panel, material: MeshBasicNodeMaterial, order: number): Mesh {
  const { azimuth, elevation, size, color, foot = color, soft, round = 0, roll = 0, panes = [1, 1] } = panel;
  const [width, height] = size.map((angle) => 2 * PANEL_DISTANCE * Math.tan((angle * Math.PI) / 360)) as [number, number];
  const geometry = new PlaneGeometry(width, height);
  const corners = (values: (i: number) => readonly number[], itemSize: number) =>
    new BufferAttribute(new Float32Array([0, 1, 2, 3].flatMap(values)), itemSize);
  // The first two corners of the plane are the upper ones.
  geometry.setAttribute('glow', corners((i): Rgb => (i < 2 ? color : foot), 3));
  geometry.setAttribute('shape', corners(() => [width / height, soft, round, 0], 4));
  geometry.setAttribute('panes', corners(() => panes, 2));
  const mesh = new Mesh(geometry, material);
  const place = directionOf(azimuth, elevation).map((value) => value * PANEL_DISTANCE) as [number, number, number];
  mesh.position.set(...place);
  if (Math.abs(elevation) > 89) mesh.up.set(0, 0, 1);
  mesh.lookAt(new Object3D().position);
  mesh.rotateZ((roll * Math.PI) / 180);
  mesh.renderOrder = order;
  return mesh;
}
