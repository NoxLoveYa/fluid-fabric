// Model files of the import tests that are made in code: STL, FBX and a glTF file as JSON.

/** A binary STL file of triangles given as three corners each. `claimed` overrides the count in its header. */
export function stl(corners: ArrayLike<number>, claimed = corners.length / 9): ArrayBuffer {
  const triangles = corners.length / 9;
  const data = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(data);
  view.setUint32(80, claimed, true);
  for (let t = 0; t < triangles; t++) {
    for (let i = 0; i < 9; i++) view.setFloat32(84 + t * 50 + 12 + i * 4, corners[t * 9 + i]!, true);
  }
  return data;
}

export const corners = ({ positions, indices }: { positions: readonly number[]; indices: readonly number[] }) =>
  indices.flatMap((vertex) => positions.slice(vertex * 3, vertex * 3 + 3));

/** A closed box from 0 to `size`, each side a grid of `n` by `n` squares, as triangle corners. */
export function griddedBox(size: readonly [number, number, number], n: number): Float32Array {
  const result = new Float32Array(6 * n * n * 2 * 9);
  let at = 0;
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const side of [0, 1]) {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const quad = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]];
          // The other side faces the other way.
          if (side === 0) quad.reverse();
          for (const [a, b] of quad) {
            result[at + axis] = side * size[axis]!;
            result[at + u] = (a! / n) * size[u]!;
            result[at + v] = (b! / n) * size[v]!;
            at += 3;
          }
        }
      }
    }
  }
  return result;
}

/** A .gltf file with the data of a GLB file in it. `uri` replaces the address of that data. */
export function gltf(binary: ArrayBuffer, uri?: string): string {
  const view = new DataView(binary);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(binary.slice(20, 20 + jsonLength)));
  json.buffers[0].uri = uri ?? `data:application/octet-stream;base64,${Buffer.from(binary.slice(28 + jsonLength)).toString('base64')}`;
  return JSON.stringify(json);
}

/** A text FBX file of one mesh. */
export function fbx(
  mesh: { positions: readonly number[]; indices: readonly number[] }, options: { zUp?: boolean; scale?: readonly number[] } = {},
): string {
  // The last corner of a polygon is written as its bitwise not.
  const polygons = mesh.indices.map((vertex, i) => (i % 3 === 2 ? ~vertex : vertex));
  return `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXVersion: 7400
}
GlobalSettings:  {
\tProperties70:  {
\t\tP: "UpAxis", "int", "Integer", "",${options.zUp ? 2 : 1}
\t}
}
Objects:  {
\tGeometry: 1, "Geometry::shape", "Mesh" {
\t\tVertices: *${mesh.positions.length} {
\t\t\ta: ${mesh.positions.join(',')}
\t\t}
\t\tPolygonVertexIndex: *${polygons.length} {
\t\t\ta: ${polygons.join(',')}
\t\t}
\t}
\tModel: 2, "Model::shape", "Mesh" {
\t\tProperties70:  {
\t\t\tP: "Lcl Scaling", "Lcl Scaling", "", "A",${(options.scale ?? [1, 1, 1]).join(',')}
\t\t}
\t}
\tNodeAttribute: 3, "NodeAttribute::camera", "Camera" {
\t}
\tModel: 4, "Model::camera", "Camera" {
\t}
\tMaterial: 5, "Material::paint", "" {
\t\tShadingModel: "phong"
\t}
\tTexture: 6, "Texture::picture", "" {
\t\tFileName: "http://example.invalid/picture.png"
\t}
\tVideo: 7, "Video::picture", "Clip" {
\t\tRelativeFilename: "http://example.invalid/picture.png"
\t}
}
Connections:  {
\tC: "OO",1,2
\tC: "OO",2,0
\tC: "OO",3,4
\tC: "OO",4,0
\tC: "OO",5,2
\tC: "OP",6,5, "DiffuseColor"
\tC: "OO",7,6
}
`;
}

/** The same FBX file with an empty record first: 13 zero bytes, which move everything behind the header. */
export function emptyRecordFirst(binary: ArrayBuffer): Uint8Array<ArrayBuffer> {
  const plain = new Uint8Array(binary);
  const moved = new Uint8Array(plain.length + 13);
  moved.set(plain.subarray(0, 27));
  moved.set(plain.subarray(27), 27 + 13);
  const view = new DataView(moved.buffer);
  view.setUint32(40, view.getUint32(40, true) + 13, true); // where the first record ends
  return moved;
}

/** A pentagon as a column: five sides of four corners and two ends of five, which makes a closed PLY model. */
export function prismPly(binary = false): BlobPart {
  const ring = Array.from({ length: 5 }, (_, i) => [Math.cos((i * 2 * Math.PI) / 5), Math.sin((i * 2 * Math.PI) / 5)] as const);
  const points = [0, 1].flatMap((z) => ring.map(([x, y]) => [x, y, z]));
  const faces = [...ring.map((_, i) => [i, (i + 1) % 5, ((i + 1) % 5) + 5, i + 5]), [4, 3, 2, 1, 0], [5, 6, 7, 8, 9]];
  const header = `ply\nformat ${binary ? 'binary_big_endian' : 'ascii'} 1.0\nelement vertex 10\nproperty float x\nproperty float y\n`
    + 'property float z\nelement face 7\nproperty uchar flag\nproperty list uchar int vertex_indices\nend_header\n';
  if (!binary) return `${header}${points.map((p) => p.join(' ')).join('\n')}\n${faces.map((f) => `0 ${f.length} ${f.join(' ')}`).join('\n')}\n`;
  const body = new DataView(new ArrayBuffer(points.length * 12 + faces.reduce((sum, f) => sum + 2 + f.length * 4, 0)));
  let at = 0;
  for (const value of points.flat()) { body.setFloat32(at, value); at += 4; }
  for (const face of faces) {
    body.setUint8(at + 1, face.length);
    at += 2;
    for (const corner of face) { body.setInt32(at, corner); at += 4; }
  }
  return new Blob([header, body.buffer]);
}

/** A binary FBX file of one record with one packed array, which says that it unpacks to `length` numbers. */
export function packedFbx(length: number): ArrayBuffer {
  const data = new ArrayBuffer(27 + 14 + 13 + 4 + 200);
  const view = new DataView(data);
  const bytes = new Uint8Array(data);
  bytes.set(new TextEncoder().encode('Kaydara FBX Binary  \0\x1a\0'));
  view.setUint32(23, 7400, true);
  view.setUint32(27, 27 + 14 + 13 + 4, true); // where the record ends
  view.setUint32(31, 1, true); // one property
  view.setUint32(35, 13 + 4, true);
  view.setUint8(39, 1); // the length of the name
  bytes.set(new TextEncoder().encode('Ad'), 40);
  view.setUint32(42, length, true);
  view.setUint32(46, 1, true); // packed
  view.setUint32(50, 4, true);
  return data;
}
