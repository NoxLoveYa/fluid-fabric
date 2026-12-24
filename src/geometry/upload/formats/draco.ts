// Decodes the Draco meshes of a glTF file, in this worker. It stands in for three's DRACOLoader, which starts workers of
// its own, ships every build of the decoder, and copies a mesh out before anyone can look at its size.
//
// The decoder is Google's Draco (Apache-2.0). Both of its files are served by the app, unchanged.

import { BufferAttribute, BufferGeometry } from 'three';
import type { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import wasmUrl from 'three/addons/libs/draco/gltf/draco_decoder.wasm?url';
import wrapperUrl from 'three/addons/libs/draco/gltf/draco_wasm_wrapper.js?url';
import { ObjectLoadError, UPLOAD_READ_TRIANGLES } from '../../../contracts/geometry';

/** The decoder has no types. */
type Draco = any;

async function load(): Promise<Draco> {
  const [wrapper, wasm] = await Promise.all([wrapperUrl, wasmUrl].map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`The Draco decoder could not be loaded (${response.status})`);
    return response.arrayBuffer();
  }));
  // The wrapper is a classic script, which a module worker cannot import.
  const create = new Function(`${new TextDecoder().decode(wrapper)}\nreturn DracoDecoderModule;`)();
  // The module looks like a promise to `await`, so it is handed over in an object.
  const { draco } = await new Promise<{ draco: Draco }>((resolve, reject) => {
    create({ wasmBinary: wasm, onModuleLoaded: (module: Draco) => resolve({ draco: module }), onAbort: reject });
  });
  return draco;
}

/** What GLTFLoader needs of a DRACOLoader. */
export async function dracoDecoder(): Promise<DRACOLoader> {
  const draco = await load();
  let triangles = 0;
  let vertices = 0;

  function decode(data: ArrayBuffer, positionId: number): BufferGeometry {
    const source = new Int8Array(data);
    const decoder = new draco.Decoder();
    const mesh = new draco.Mesh();
    try {
      if (decoder.GetEncodedGeometryType(source) !== draco.TRIANGULAR_MESH) throw new Error('The Draco data is not a mesh');
      const status = decoder.DecodeArrayToMesh(source, source.byteLength, mesh);
      if (!status.ok() || mesh.ptr === 0) throw new Error(`The Draco data is damaged: ${status.error_msg()}`);
      const faces: number = mesh.num_faces();
      const points: number = mesh.num_points();
      triangles += faces;
      vertices += points;
      if (triangles > UPLOAD_READ_TRIANGLES || vertices > 3 * UPLOAD_READ_TRIANGLES) {
        throw new ObjectLoadError('too-many-triangles', `The model has more than ${UPLOAD_READ_TRIANGLES} triangles`);
      }
      const attribute = decoder.GetAttributeByUniqueId(mesh, positionId);
      if (attribute.ptr === 0 || attribute.num_components() !== 3) throw new Error('The Draco data has no positions');

      const bytes = Math.max(faces, points) * 12;
      const at = draco._malloc(bytes);
      decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco.DT_FLOAT32, points * 12, at);
      const positions = new Float32Array(draco.HEAPF32.buffer, at, points * 3).slice();
      decoder.GetTrianglesUInt32Array(mesh, faces * 12, at);
      const indices = new Uint32Array(draco.HEAPF32.buffer, at, faces * 3).slice();
      draco._free(at);
      return new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)).setIndex(new BufferAttribute(indices, 1));
    } finally {
      draco.destroy(mesh);
      draco.destroy(decoder);
    }
  }

  return {
    preload() {},
    decodeDracoFile(
      data: ArrayBuffer, done: (geometry: BufferGeometry) => void, ids: { position: number }, _types: unknown, _space: unknown,
      failed: (error: unknown) => void,
    ) {
      try {
        done(decode(data, ids.position));
      } catch (error) {
        failed(error);
      }
    },
  } as unknown as DRACOLoader;
}
