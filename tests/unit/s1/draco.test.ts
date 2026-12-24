// The point limit of Draco data counts over all meshes. No small real file has that many points, so a stand-in decoder
// says how many each mesh has.

import { describe, expect, it, vi } from 'vitest';
import { dracoDecoder } from '../../../src/geometry/upload/formats/draco';

const STAND_IN = `function DracoDecoderModule(options) {
  class Mesh { ptr = 1; num_faces() { return 1; } num_points() { return this.points; } }
  class Decoder {
    GetEncodedGeometryType() { return 1; }
    DecodeArrayToMesh(source, length, mesh) { mesh.points = new DataView(source.buffer).getUint32(0, true); return { ok: () => true }; }
    GetAttributeByUniqueId() { return { ptr: 1, num_components: () => 3 }; }
    GetAttributeDataArrayForAllPoints() {}
    GetTrianglesUInt32Array() {}
  }
  const heap = new ArrayBuffer(1200);
  options.onModuleLoaded({
    TRIANGULAR_MESH: 1, Mesh, Decoder, destroy() {}, _malloc: () => 0, _free() {}, HEAPF32: new Float32Array(heap),
  });
}`;

describe('Draco data', () => {
  it('counts the points of all meshes together', async () => {
    vi.stubGlobal('fetch', async () => new Response(STAND_IN));
    const decoder: any = await dracoDecoder();
    const decode = (points: number) => new Promise<string>((resolve) => decoder.decodeDracoFile(
      new Uint32Array([points]).buffer, () => resolve('decoded'), { position: 0 } as never, undefined as never, undefined as never,
      (error: unknown) => resolve((error as { code?: string }).code ?? String(error)),
    ));
    expect(await decode(100)).toBe('decoded');
    expect(await decode(8_999_901)).toBe('too-many-triangles');
    vi.unstubAllGlobals();
  });
});
