// Shared by the fabric kernels. Filled by src/sim/fabric/params.ts.

struct Tool {
  centre: vec4f,  // grab: target of the grabbed vertex; poke: centre of the ball; blow: origin. w: radius (grab: reach)
  vector: vec4f,  // blow: direction. w: strength
  info: vec4u,    // kind, grabbed vertex, grab: the way to the camera as snorm bytes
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
  tear: vec4f,        // curl push per inner step, shrink of a torn rim, draw of the loose cloth around it
  tools: array<Tool, 4>,
}

// The word of fabricState per vertex (docs/DATA-LAYOUTS.md). Bits 0 to 5 are the broken constraints, one per family.
// Bits 8 to 15 hold the damage, 16 to 21 the age of a torn rim, and 25 to 31 how near a tear is (127 at its rim),
// or on a free piece its age.
const EDGES = 63u;
const DEAD = 64u;         // the cell whose lowest corner this vertex is, is gone
const OPEN = 128u;        // something next to the vertex is broken
const CURL = 0x3f0000u;   // how long the rim has been open, which rolls it back; 63 is the end
const YOUNG = 0x400000u;  // the cell is freshly cut, and its threads are still giving way
const RUN = 0x800000u;    // the cell is part of the ladder of a nylon rip
const FREE = 0x1000000u;  // on a piece that nothing holds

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
