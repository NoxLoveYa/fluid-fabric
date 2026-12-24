// Writes model-meshopt.glb: model.glb with its buffer views packed with EXT_meshopt_compression. The encoder is the
// meshoptimizer package, which is installed because the types of three depend on it.

import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptEncoder } from 'meshoptimizer/encoder';

await MeshoptEncoder.ready;
const source = readFileSync(new URL('model.glb', import.meta.url));
const jsonEnd = 20 + source.readUInt32LE(12);
const json = JSON.parse(source.subarray(20, jsonEnd).toString());
const binary = source.subarray(jsonEnd + 8);

const packed = [];
let offset = 0;
json.bufferViews = json.bufferViews.map((view, i) => {
  const accessor = json.accessors.find((candidate) => candidate.bufferView === i);
  const stride = view.byteLength / accessor.count;
  const mode = accessor.type === 'SCALAR' ? 'TRIANGLES' : 'ATTRIBUTES';
  const data = MeshoptEncoder.encodeGltfBuffer(binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength), accessor.count, stride, mode);
  const extension = { buffer: 0, byteOffset: offset, byteLength: data.length, byteStride: stride, count: accessor.count, mode };
  packed.push(data, new Uint8Array((4 - (data.length % 4)) % 4));
  offset += Math.ceil(data.length / 4) * 4;
  // The unpacked data goes into a second buffer, which has no bytes in the file.
  return { ...view, buffer: 1, extensions: { EXT_meshopt_compression: extension } };
});
json.buffers = [{ byteLength: offset }, { byteLength: binary.length, extensions: { EXT_meshopt_compression: { fallback: true } } }];
json.extensionsUsed = json.extensionsRequired = ['EXT_meshopt_compression'];

const text = Buffer.from(JSON.stringify(json));
const chunk = (type, data, fill) => {
  const result = Buffer.alloc(8 + Math.ceil(data.length / 4) * 4, fill);
  result.writeUInt32LE(result.length - 8, 0);
  result.writeUInt32LE(type, 4);
  result.set(data, 8);
  return result;
};
const chunks = [chunk(0x4e4f534a, text, 0x20), chunk(0x004e4942, Buffer.concat(packed), 0)];
const header = Buffer.alloc(12);
[0x46546c67, 2, 12 + chunks[0].length + chunks[1].length].forEach((value, i) => header.writeUInt32LE(value, i * 4));
writeFileSync(new URL('model-meshopt.glb', import.meta.url), Buffer.concat([header, ...chunks]));
