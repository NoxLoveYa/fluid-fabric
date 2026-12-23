// Shared by the fabric, fluid and contact modules. Sim is filled in proto/sim/params.ts and Step in
// proto/sim/simulation.ts. Each module declares its own buffers from binding 2 on.

struct Sim {
  size: vec4f,        // particle spacing, kernel radius, contact radius, object contact radius
  time: vec4f,        // substep dt, inner step dt, gravity, longest particle move per substep
  solve: vec4f,       // rest density, relaxation, particle over vertex mass, pass radius
  material: vec4f,    // XSPH factor, cohesion, adhesion, friction per substep
  spring: vec4f,      // stiffness, plastic flow per substep, breaking stretch, speed the corrections may add
  cloth: vec4f,       // longest vertex move per inner step, damping factor, anchor factor, offset from the object
  compliance: vec4f,  // structural, diagonal, bending, reach of the side memory
  weave: vec4f,       // repeats around and along, net size, thread thickness
  grid: vec4u,        // vertices around and along, 1 when both axes wrap, 1 for latex
  counts: vec4u,      // particle slots, inner steps per substep, 1 for a tray, 0
  trayMin: vec4f,     // corner, fabric hash cell size
  trayMax: vec4f,     // corner, height below which particles die
  sdf: vec4f,         // corner and size of the object distance field
}

struct Step {
  emit: vec4u,        // first slot, number of new particles, particles per layer, 0
  nozzle: vec4f,      // origin, speed
  direction: vec4f,   // direction, distance the newest layer has travelled
  grab: vec4f,        // centre on the rest shape, radius (0 without a grab)
  grabOffset: vec4f,
  slots: vec4u,       // particle slots in use
  disc: array<vec4f, 24>,
}

struct Particle {
  pos: vec3f,
  flags: u32,
}

@group(0) @binding(0) var<uniform> sim: Sim;
@group(0) @binding(1) var<uniform> tick: Step;

// Particle flags. Bits 2 and 3 hold the side of the fabric: 0 unknown, 1 outer, 2 inner.
const SIDE_SHIFT = 2u;
const SIDE_MASK = 12u;
const ON_FABRIC = 16u;
const ON_OBJECT = 32u;
const ALIVE = 64u;
const REACHED_OBJECT = 128u;  // latched
const CROSSED = 256u;         // latched: went through an opening
const NEAR_FABRIC = 512u;
const TOUCHED_FABRIC = 1024u;  // latched: was pushed by the threads or a closed surface
const ADHERES = 2048u;         // within reach of the adhesion of a thread or a closed surface
const GENERATION_ONE = 0x10000u;  // generation of the slot, bits 16 to 23
const GENERATION_MASK = 0xff0000u;
const SPRING_USED = 0x80000000u;  // set in the partner word of a spring

const NONE = 0xffffffffu;
const IMPULSE_SCALE = 16777216.0;
const PARTICLE_CELLS = 131072u;

// Grids that wrap, so the 27 cells around a point never share a bucket.
fn particleHash(c: vec3i) -> u32 {
  return u32(c.x & 63) + 64u * (u32(c.y & 31) + 32u * u32(c.z & 63));
}

fn fabricHash(c: vec3i) -> u32 {
  return u32(c.x & 63) + 64u * (u32(c.y & 15) + 16u * u32(c.z & 63));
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
