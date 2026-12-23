// Once per frame: what the renderer draws for each particle, the live ones first (in cell order). The axis comes from
// the spread of the neighbours, a cheap form of Yu and Turk: long inside a rope, flat in a sheet.

@group(0) @binding(2) var<storage, read> particleVelocity: array<vec4f>;  // by slot
@group(0) @binding(5) var<storage, read> predicted: array<Particle>;       // in cell order
@group(0) @binding(7) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read> neighbours: array<u32>;
@group(0) @binding(22) var<storage, read_write> outPosition: array<vec4f>;  // centre, radius
@group(0) @binding(23) var<storage, read_write> outAxis: array<vec4f>;      // unit axis, axis ratio
@group(0) @binding(24) var<storage, read_write> outVelocity: array<vec4f>;  // velocity, fluid

// Drawing radius over the particle spacing: neighbours at rest spacing overlap well.
const DRAW_RADIUS = 0.75;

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

fn axisOf(i: u32) -> vec4f {
  let p = predicted[i].pos;
  let h = params.size.y;
  let stride = params.counts.y;
  let round = vec4f(0.0, 1.0, 0.0, 1.0);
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
  if (total < 0.5) { return round; }
  mean /= total;
  square = square / total - mean * mean;
  cross_ = cross_ / total - mean * mean.yzx;
  let c = mat3x3f(
    vec3f(square.x, cross_.x, cross_.z),
    vec3f(cross_.x, square.y, cross_.y),
    vec3f(cross_.z, cross_.y, square.z),
  );
  let trace = square.x + square.y + square.z;
  if (trace < 1e-6) { return round; }
  let long = principal(c, normalize(vec3f(0.31, 0.93, 0.19)));
  let largest = dot(long, c * long);
  // A rod has clearly more of its spread on one axis than the third of an even cloud.
  if (largest > 0.42 * trace) {
    let others = (trace - largest) * 0.5;
    return vec4f(long, clamp(sqrt(largest / max(others, 1e-6)), 1.0, 2.2));
  }
  // A disc has almost none on one axis: the longest of trace * identity - c is the shortest of c.
  let flip = mat3x3f(vec3f(trace, 0.0, 0.0), vec3f(0.0, trace, 0.0), vec3f(0.0, 0.0, trace)) - c;
  let short = principal(flip, normalize(cross(long, vec3f(0.71, 0.11, 0.69))));
  let smallest = dot(short, c * short);
  if (smallest < 0.12 * trace) {
    return vec4f(short, clamp(sqrt(max(smallest, 0.0) / (0.5 * (trace - smallest))) * 1.6, 0.45, 1.0));
  }
  return round;
}

@compute @workgroup_size(64)
fn writeParticles(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= params.counts.x) { return; }
  // Behind the live particles there is nothing to draw.
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) {
    outPosition[i] = vec4f(0.0);
    return;
  }
  let particle = predicted[i];
  var radius = DRAW_RADIUS * params.size.x;
  // A lone particle is a small drop, not a ball of the size of its share of a body of fluid.
  radius *= mix(0.7, 1.0, min(f32(particle.flags >> COUNT_SHIFT) / 8.0, 1.0));
  if ((particle.flags & SPLATTER) != 0u) { radius *= 0.6; }
  outPosition[i] = vec4f(particle.pos, radius);
  outAxis[i] = axisOf(i);
  outVelocity[i] = vec4f(particleVelocity[sortedSlot[i]].xyz, f32(particle.flags & FLUID_MASK));
}
