// Output pass, once per frame: the drawing axis of every particle from the spread of its neighbours,
// a cheap form of Yu and Turk: long inside a rope, flat in a sheet.

@group(0) @binding(2) var<storage, read> predicted: array<Particle>;  // sorted
@group(0) @binding(3) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(4) var<storage, read> neighbours: array<u32>;
@group(0) @binding(5) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(6) var<storage, read_write> axis: array<vec4f>;    // by slot: axis, stretch along it

// The longest eigenvector of a symmetric matrix by power iteration from the given start.
fn principal(m: mat3x3f, start: vec3f) -> vec3f {
  var v = start;
  for (var k = 0; k < 6; k++) {
    let next = m * v;
    let l = length(next);
    if (l < 1e-12) { break; }
    v = next / l;
  }
  return v;
}

@compute @workgroup_size(64)
fn computeAxes(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let p = predicted[i].pos;
  let h = sim.size.y;
  let stride = sim.counts.x;
  var total = 0.0;
  var mean = vec3f(0.0);
  var square = vec3f(0.0);  // xx, yy, zz
  var cross_ = vec3f(0.0);  // xy, yz, zx
  for (var k = 1u; k <= neighbours[i]; k++) {
    let d = (predicted[neighbours[k * stride + i]].pos - p) / h;
    let w = max(1.0 - dot(d, d), 0.0);
    total += w;
    mean += d * w;
    square += d * d * w;
    cross_ += d * d.yzx * w;
  }
  let slot = sortedSlot[i];
  axis[slot] = vec4f(0.0, 1.0, 0.0, 1.0);
  if (total < 0.5) { return; }
  mean /= total;
  square = square / total - mean * mean;
  cross_ = cross_ / total - mean * mean.yzx;
  let c = mat3x3f(
    vec3f(square.x, cross_.x, cross_.z),
    vec3f(cross_.x, square.y, cross_.y),
    vec3f(cross_.z, cross_.y, square.z),
  );
  let trace = square.x + square.y + square.z;
  if (trace < 1e-6) { return; }
  let long = principal(c, normalize(vec3f(0.31, 0.93, 0.19)));
  let largest = dot(long, c * long);
  // A rod has clearly more of its spread on one axis than the third of an even cloud.
  if (largest > 0.42 * trace) {
    let others = (trace - largest) * 0.5;
    axis[slot] = vec4f(long, clamp(sqrt(largest / max(others, 1e-6)), 1.0, 2.2));
    return;
  }
  // A disc has almost none on one axis: the longest of trace * identity - c is the shortest of c.
  let flip = mat3x3f(vec3f(trace, 0.0, 0.0), vec3f(0.0, trace, 0.0), vec3f(0.0, 0.0, trace)) - c;
  let short = principal(flip, normalize(cross(long, vec3f(0.71, 0.11, 0.69))));
  let smallest = dot(short, c * short);
  if (smallest < 0.12 * trace) {
    axis[slot] = vec4f(short, clamp(sqrt(max(smallest, 0.0) / (0.5 * (trace - smallest))) * 1.6, 0.45, 1.0));
  }
}
