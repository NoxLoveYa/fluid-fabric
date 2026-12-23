// What the contacts need of the fabric: a hash of its vertices, and the normal and velocity of each.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(2) var<storage, read> previous: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> vertices: array<Vertex>;
@group(0) @binding(5) var<storage, read_write> vertexCell: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> vertexSorted: array<u32>;
@group(0) @binding(7) var<storage, read> fabricState: array<u32>;  // what is torn (src/sim/fabric/tearing/)

fn cellOfVertex(v: u32) -> u32 {
  return hashCell(vec3i(floor(position[v].xyz / coupling.size.w)));
}

@compute @workgroup_size(64)
fn countVertices(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= vertexCount()) { return; }
  atomicAdd(&vertexCell[cellOfVertex(id.x)], 1u);
}

// After the scan the table holds cell starts; afterwards it holds cell ends.
@compute @workgroup_size(64)
fn scatterVertices(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= vertexCount()) { return; }
  vertexSorted[atomicAdd(&vertexCell[cellOfVertex(id.x)], 1u)] = id.x;
}

@compute @workgroup_size(64)
fn describeVertices(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let at = vec2i(i32(v % coupling.grid.x), i32(v / coupling.grid.x));
  let du = position[vertexAt(at + vec2i(1, 0))].xyz - position[vertexAt(at - vec2i(1, 0))].xyz;
  let dv = position[vertexAt(at + vec2i(0, 1))].xyz - position[vertexAt(at - vec2i(0, 1))].xyz;
  let n = cross(du, dv);
  let velocity = (position[v].xyz - previous[v].xyz) / coupling.time.y;
  // normal.w: the cell whose lowest corner this is, is torn (bit 6 of fabricState).
  let torn = select(0.0, 1.0, (fabricState[v] & 64u) != 0u);
  vertices[v] = Vertex(vec4f(n / max(length(n), 1e-12), torn), vec4f(velocity, 0.0));
}
