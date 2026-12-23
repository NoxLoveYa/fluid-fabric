// The nearest triangle of the fabric under each of a few rays. `nearest` finds the distance, `winner` the triangle at
// that distance, and `report` writes what the CPU needs to know about it.

struct Ray {
  origin: vec4f,     // w: 1 to hit the rest shape, 0 the fabric as it is
  direction: vec4f,  // w: 1 to hit a dead cell too, as the cut tool does
}

struct Rays {
  count: vec4u,
  list: array<Ray, 8>,
}

struct Hit {
  values: vec4f,                // distance (negative without a hit), barycentric weights of b and c, 0
  vertices: vec4u,              // the three vertices of the triangle
  corners: array<vec4f, 3>,     // where they are now
  homes: array<vec4f, 3>,       // where they rest
}

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(2) var<storage, read> anchor: array<vec4f>;
@group(0) @binding(3) var<uniform> rays: Rays;
@group(0) @binding(4) var<storage, read_write> best: array<atomic<u32>>;  // 8 distances, then 8 triangles
@group(0) @binding(5) var<storage, read_write> hits: array<Hit>;
@group(0) @binding(6) var<storage, read> fabricState: array<u32>;

const NONE = 0xffffffffu;
const SCALE = 1000000.0;

fn triangleCount() -> u32 {
  return params.grid.x * params.grid.w * 2u;
}

fn cornersOf(triangle: u32) -> vec3u {
  let around = params.grid.x;
  let cell = triangle / 2u;
  let i = cell % around;
  let j = cell / around;
  let next = (i + 1u) % around;
  let up = (j + 1u) % params.grid.y;
  let low = j * around;
  let high = up * around;
  if ((triangle & 1u) == 0u) { return vec3u(low + i, low + next, high + next); }
  return vec3u(low + i, high + next, high + i);
}

fn place(v: u32, atRest: bool) -> vec3f {
  if (atRest) { return anchor[v].xyz; }
  return position[v].xyz;
}

// A hole lets a ray through to what is behind it.
fn passes(ray: Ray, triangle: u32) -> bool {
  return ray.direction.w < 0.5 && (fabricState[triangle / 2u] & DEAD) != 0u;
}

// Distance and barycentric weights, or a negative distance for a miss.
fn intersect(ray: Ray, corners: vec3u) -> vec3f {
  let atRest = ray.origin.w > 0.5;
  let a = place(corners.x, atRest);
  let ab = place(corners.y, atRest) - a;
  let ac = place(corners.z, atRest) - a;
  let p = cross(ray.direction.xyz, ac);
  let det = dot(ab, p);
  if (abs(det) < 1e-12) { return vec3f(-1.0); }
  let offset = ray.origin.xyz - a;
  let u = dot(offset, p) / det;
  let q = cross(offset, ab);
  let v = dot(ray.direction.xyz, q) / det;
  // The small slack closes the cracks between neighbours.
  if (u < -1e-4 || v < -1e-4 || u + v > 1.0002) { return vec3f(-1.0); }
  return vec3f(dot(ac, q) / det, u, v);
}

@compute @workgroup_size(64)
fn nearest(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= triangleCount()) { return; }
  let corners = cornersOf(id.x);
  for (var r = 0u; r < rays.count.x; r++) {
    if (passes(rays.list[r], id.x)) { continue; }
    let t = intersect(rays.list[r], corners).x;
    if (t > 0.0) { atomicMin(&best[r], u32(t * SCALE)); }
  }
}

@compute @workgroup_size(64)
fn winner(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= triangleCount()) { return; }
  let corners = cornersOf(id.x);
  for (var r = 0u; r < rays.count.x; r++) {
    if (passes(rays.list[r], id.x)) { continue; }
    let t = intersect(rays.list[r], corners).x;
    // Within one step: a driver may round the same distance differently in the two kernels.
    if (t > 0.0 && u32(t * SCALE) <= atomicLoad(&best[r]) + 1u) { atomicMin(&best[8u + r], id.x); }
  }
}

@compute @workgroup_size(8)
fn report(@builtin(global_invocation_id) id: vec3u) {
  let r = id.x;
  if (r >= rays.count.x) { return; }
  let triangle = atomicLoad(&best[8u + r]);
  if (triangle == NONE) {
    hits[r].values = vec4f(-1.0);
    return;
  }
  let corners = cornersOf(triangle);
  let hit = intersect(rays.list[r], corners);
  hits[r].values = vec4f(hit, 0.0);
  hits[r].vertices = vec4u(corners, 0u);
  for (var k = 0u; k < 3u; k++) {
    hits[r].corners[k] = vec4f(position[corners[k]].xyz, 0.0);
    hits[r].homes[k] = vec4f(anchor[corners[k]].xyz, 0.0);
  }
}
