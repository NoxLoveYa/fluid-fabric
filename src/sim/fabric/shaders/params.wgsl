// Shared by the fabric kernels. Filled by src/sim/fabric/params.ts.

struct Tool {
  centre: vec4f,  // grab: target of the grabbed vertex; poke: centre of the ball; blow: origin. w: radius (grab: reach)
  vector: vec4f,  // blow: direction. w: strength
  info: vec4u,    // kind, grabbed vertex
  surface: vec4f, // grab: outward normal where the fabric was picked. w: radius of the tip
}

struct Params {
  grid: vec4u,        // vertices around, vertex rows, 1 when the rows close on themselves, cells along
  push: vec4f,        // gravity displacement per inner step, share of the velocity that stays
  motion: vec4f,      // longest move per inner step, anchor share, distance from the object, velocity ratio
  compliance: vec4f,  // structural, diagonal, bending, inner step in seconds
  sdf: vec4f,         // corner and size of the object distance field
  counts: vec4u,      // tools in use, inner steps of one substep
  cloth: vec4f,       // length of one cell along, seconds since a tool held the fabric, share of the guide of a pull
  tools: array<Tool, 4>,
}

const GRAB = 1u;
const POKE = 2u;
const BLOW = 3u;

/** Fixed point of the impulses that src/sim/coupling/ sums. */
const FIXED_SCALE = 16777216.0;

@group(0) @binding(0) var<uniform> params: Params;

fn vertexCount() -> u32 {
  return params.grid.x * params.grid.y;
}

// Tests the exponent bits, because a compiler may remove a comparison of a value with itself.
fn isBad(v: vec3f) -> bool {
  return any((bitcast<vec3u>(v) & vec3u(0x7f800000u)) == vec3u(0x7f800000u));
}

fn clampLength(v: vec3f, limit: f32) -> vec3f {
  let l = length(v);
  if (l > limit) { return v * (limit / l); }
  return v;
}
