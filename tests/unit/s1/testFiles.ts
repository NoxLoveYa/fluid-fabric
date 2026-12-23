// Small model files made in code: a watertight GLB, an open OBJ and one bad file per error.

export interface GlbMesh {
  readonly positions: readonly number[];
  readonly indices: readonly number[];
  readonly translation?: readonly [number, number, number];
  readonly scale?: readonly [number, number, number];
}

/** A binary glTF 2.0 file with one node per mesh. `extra` is merged into its JSON. */
export function glb(meshes: readonly GlbMesh[], extra: Record<string, unknown> = {}): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const bufferViews: unknown[] = [];
  const accessors: unknown[] = [];
  let offset = 0;
  const accessor = (data: Float32Array | Uint32Array, type: 'VEC3' | 'SCALAR') => {
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength });
    chunks.push(new Uint8Array(data.buffer));
    offset += data.byteLength;
    const count = data.length / (type === 'VEC3' ? 3 : 1);
    const range = type === 'VEC3'
      ? {
        min: [0, 1, 2].map((k) => Math.min(...data.filter((_, i) => i % 3 === k))),
        max: [0, 1, 2].map((k) => Math.max(...data.filter((_, i) => i % 3 === k))),
      }
      : {};
    accessors.push({ bufferView: bufferViews.length - 1, componentType: data instanceof Float32Array ? 5126 : 5125, count, type, ...range });
    return accessors.length - 1;
  };
  const primitives = meshes.map((mesh) => ({
    primitives: [{
      attributes: { POSITION: accessor(new Float32Array(mesh.positions), 'VEC3') },
      indices: accessor(new Uint32Array(mesh.indices), 'SCALAR'),
    }],
  }));
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map(({ translation, scale }, mesh) => ({ mesh, translation, scale })),
    meshes: primitives, accessors, bufferViews, buffers: [{ byteLength: offset }], ...extra,
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(text.length / 4) * 4;
  const result = new Uint8Array(12 + 8 + padded + 8 + offset);
  const view = new DataView(result.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, result.length, true);
  view.setUint32(12, padded, true);
  view.setUint32(16, 0x4e4f534a, true);
  result.fill(0x20, 20, 20 + padded);
  result.set(text, 20);
  view.setUint32(20 + padded, offset, true);
  view.setUint32(24 + padded, 0x004e4942, true);
  let at = 28 + padded;
  for (const chunk of chunks) {
    result.set(chunk, at);
    at += chunk.length;
  }
  return result.buffer;
}

/** A closed box around the origin with outward triangles. */
export function box(x: number, y: number, z: number): GlbMesh {
  const positions = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((c) => [c & 1 ? x : -x, c & 2 ? y : -y, c & 4 ? z : -z]);
  const indices = [
    0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4,
    2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
  ];
  return { positions, indices };
}

/** A closed torus around the y axis. */
export function torus(major: number, minor: number, around = 48, across = 20): GlbMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j < around; j++) {
    const a = (j / around) * 2 * Math.PI;
    for (let i = 0; i < across; i++) {
      const b = (i / across) * 2 * Math.PI;
      const r = major + minor * Math.cos(b);
      positions.push(r * Math.sin(a), minor * Math.sin(b), r * Math.cos(a));
      const p = j * across + i;
      const q = j * across + ((i + 1) % across);
      const s = ((j + 1) % around) * across + i;
      const t = ((j + 1) % around) * across + ((i + 1) % across);
      indices.push(p, s, t, p, t, q);
    }
  }
  return { positions, indices };
}

/** A watertight GLB: a column made of a box and a torus around it, placed by node transforms. */
export const watertightGlb = () =>
  glb([{ ...box(0.3, 1, 0.3), translation: [2, 0, 0] }, { ...torus(0.7, 0.2), translation: [2, 0.2, 0] }]);

/** An open OBJ: a bowl, which is the lower half of a sphere without a lid, written with quads. */
export function openObj(rings = 12, sides = 32): string {
  const lines = ['# open bowl'];
  for (let j = 1; j <= rings; j++) {
    const latitude = -Math.PI / 2 + (j / rings) * (Math.PI / 2);
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * 2 * Math.PI;
      lines.push(`v ${3 * Math.cos(latitude) * Math.sin(angle)} ${3 * Math.sin(latitude)} ${3 * Math.cos(latitude) * Math.cos(angle)}`);
    }
  }
  lines.push('v 0 -3 0');
  const at = (i: number, j: number) => j * sides + (i % sides) + 1;
  for (let i = 0; i < sides; i++) lines.push(`f ${rings * sides + 1} ${at(i + 1, 0)} ${at(i, 0)}`);
  for (let j = 0; j + 1 < rings; j++) {
    for (let i = 0; i < sides; i++) lines.push(`f ${at(i, j)} ${at(i + 1, j)} ${at(i + 1, j + 1)} ${at(i, j + 1)}`);
  }
  return lines.join('\n');
}

export const file = (name: string, content: BlobPart) => new File([content], name);
