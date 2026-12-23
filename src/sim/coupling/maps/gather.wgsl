// Where each particle is on the fabric, from the contacts of the last substep. Needs the common.wgsl of the coupling and
// of the maps, triangles.wgsl and records.wgsl.

@group(0) @binding(3) var<storage, read> vertices: array<Vertex>;
@group(0) @binding(7) var<storage, read> contact: array<vec4u>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read> predicted: array<Particle>;  // in cell order, with the flags of the substep
@group(0) @binding(12) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(21) var<storage, read_write> records: array<Record>;

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= maps.counts.x) { return; }
  var record = Record(vec2f(0.0), 0.0, 0u, vec3f(0.0), NONE);
  if (i < cellEnd[PARTICLE_CELLS - 1u]) {
    record.slot = sortedSlot[i];
    let particle = predicted[i];
    record.info = particle.flags & FLUID_MASK;
    let found = contact[i];
    let side = (particle.flags & SIDE_MASK) >> SIDE_SHIFT;
    if (found.x != NONE && side != 0u && (particle.flags & ON_FABRIC) != 0u && !isTorn(found.y)) {
      let local = bitcast<vec2f>(found.zw);
      let t = triangleAt(found.y, local);
      let n = vertices[t.vertices.x].normal.xyz * t.weights.x + vertices[t.vertices.y].normal.xyz * t.weights.y
        + vertices[t.vertices.z].normal.xyz * t.weights.z;
      record.normal = n / max(length(n), 1e-12) * select(-1.0, 1.0, side == 1u);
      record.volume = dot(particle.pos - pointOf(t), record.normal);
      record.uv = (vec2f(cellAt(found.y)) + local) / vec2f(cellsAround());
      record.info |= RECORD_ON_FABRIC;
    }
  }
  records[i] = record;
}
