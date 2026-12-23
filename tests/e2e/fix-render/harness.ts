// A page with the real stage, where the fabric is one flat square that is lifted off the object and turns its inside to
// the key light. Both backends draw the same geometry.

import { BufferAttribute, Vector3 } from 'three/webgpu';
import { createGpuContext } from '../../../src/app/gpuContext';
import { loadObject, loadWeaveTile } from '../../../src/app/loadObject';
import { defaultSettings, FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type SettingKey } from '../../../src/contracts/settings';
import type { FabricOutputs, Simulation } from '../../../src/contracts/simulation';
import { createStage } from '../../../src/render';
import { directionOf, RIGS } from '../../../src/render/scene/rigs';
import { createStubSimulation } from '../../../src/stub';

declare global {
  interface Window {
    /** Draws a frame and hands out the canvas as a PNG data URL. */
    flapPicture?(): string;
  }
}

const CELLS = 32;
const SIDE = 0.6;
/** Distance of the square from the origin, toward the light. The object ends at 1. */
const AWAY = 1.25;

const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, new URLSearchParams(location.search).get('backend') === 'webgl2');
const settings = { ...defaultSettings(), 'fabric.type': 'knit' as const, ...FABRIC_TYPE_PATCH.knit, 'post.grain': 0 };
const object = await loadObject({ kind: 'knot' });
const simulation = await createStubSimulation({ context, object, settings, tier: 'lite', seed: 1 });
const stage = createStage(context);
stage.setWeaveTile(await loadWeaveTile('knit'));

const { azimuth, elevation } = RIGS[settings['light.environment']].key;
const toLight = new Vector3(...directionOf(azimuth + settings['light.rotation'], elevation));
const right = new Vector3(0, 1, 0).cross(toLight).normalize();
const up = toLight.clone().cross(right);
const middle = toLight.clone().multiplyScalar(AWAY);

/** The front of the square faces away from the light, so that the light and the camera see its inside. */
function flap(base: FabricOutputs): FabricOutputs {
  const side = CELLS + 1;
  const count = side * side;
  const vectors = (value: (s: number, t: number) => readonly number[], size = 4) =>
    new BufferAttribute(new Float32Array(Array.from({ length: count }, (_, k) => value((k % side) / CELLS, Math.floor(k / side) / CELLS)).flat()), size);
  const index = new Uint32Array(CELLS * CELLS * 6);
  for (let cell = 0; cell < CELLS * CELLS; cell++) {
    const a = Math.floor(cell / CELLS) * side + (cell % CELLS);
    index.set([a, a + 1, a + side + 1, a, a + side + 1, a + side], cell * 6);
  }
  // `up` and `right` in this order, so that across times along points away from the light.
  const place = (s: number, t: number) => middle.clone().addScaledVector(up, (s - 0.5) * SIDE).addScaledVector(right, (t - 0.5) * SIDE);
  const cellMap = base.cellMap.clone();
  cellMap.image = { data: new Uint8Array([255, 0, 0, 0]), width: 1, height: 1 };
  cellMap.needsUpdate = true;
  return {
    ...base,
    cells: [CELLS, CELLS], closedV: false, uvWorldSize: [SIDE, SIDE], vertexCount: count, index: new BufferAttribute(index, 1),
    gridUv: vectors((s, t) => [s, t], 2),
    position: vectors((s, t) => [...place(s, t).toArray(), 1]),
    normal: vectors(() => [...toLight.clone().negate().toArray(), 0]),
    tangent: vectors(() => [...up.toArray(), 0]),
    strain: vectors(() => [1, 1, 0, 0]),
    cellMap,
  };
}

stage.bind({ outputs: { ...simulation.outputs, fabric: flap(simulation.outputs.fabric) }, stats: simulation.stats } as Simulation, object);
stage.applySettings(settings, new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]));
stage.setResolution(innerWidth, innerHeight, 1, 1);
stage.camera.position.copy(middle).addScaledVector(toLight, 1.3);
stage.camera.lookAt(middle);

window.flapPicture = () => {
  stage.render();
  return canvas.toDataURL('image/png');
};
