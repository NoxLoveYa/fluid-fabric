// What the fluid does to the fabric: fixed-point sums of displacements at the vertices, which the integrate kernel of
// the fabric takes. Four words to a vertex: x, y, z, and the steps for which it still counts as loaded.

@group(0) @binding(15) var<storage, read_write> impulse: array<atomic<i32>>;

fn addAt(vertex: u32, value: vec3f) {
  let fixed = vec3i(round(value * FIXED_SCALE));
  atomicAdd(&impulse[vertex * 4u], fixed.x);
  atomicAdd(&impulse[vertex * 4u + 1u], fixed.y);
  atomicAdd(&impulse[vertex * 4u + 2u], fixed.z);
}

// Shares a displacement between the three corners of a triangle.
fn addImpulse(t: Triangle, value: vec3f) {
  addAt(t.vertices.x, value * t.weights.x);
  addAt(t.vertices.y, value * t.weights.y);
  addAt(t.vertices.z, value * t.weights.z);
}
