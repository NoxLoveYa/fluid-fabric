// Shared by the fluid kernels. Params is filled by src/sim/fluid/params.ts. Each module declares its own buffers, with
// the same binding number for the same buffer in every module.

// The numbers of one fluid, from src/sim/fluid/fluidParams.ts.
struct Fluid {
  flow: vec4f,    // XSPH blend of one substep, cohesion, adhesion acceleration, share of the tangential speed lost
  spring: vec4f,  // elastic stiffness, pull-only stiffness, plastic flow of one substep, breaking stretch
  extra: vec4f,   // mass density, 1 with springs, longest rest length, chance to splash
  thread: vec4f,  // seconds that a thread lasts (0 none), depth at which it breaks at the latest, static friction, firmness
  lump: vec4f,    // added pull towards the object after touching the net, then the wobble: spring, damping, share drawn
}

struct Params {
  size: vec4f,           // particle spacing, kernel radius, contact radius with the object, rest density
  solve: vec4f,          // substep dt, fastest speed, relaxation, speed that corrections may add near a surface
  gravity: vec4f,        // acceleration, reach of the adhesion
  sdf: vec4f,            // corner and size of the object distance field
  counts: vec4u,         // slots in use, stride of the neighbour lists, random seed of the substep, budget
  blowOrigin: vec4f,     // w: radius of the cone at the origin
  blowDirection: vec4f,  // w: acceleration, 0 without a blow
  wipeOrigin: vec4f,     // w: radius, 0 without a wipe
  wipeDirection: vec4f,  // w: farthest distance along the ray
  fluids: array<Fluid, 4>,
  wipeFrom: vec4f,       // the ray of the brush at the last tick
  pokeOrigin: vec4f,     // w: radius, 0 without a poke
  pokeDirection: vec4f,  // w: farthest distance along the ray
  poke: vec4f,           // x: depth of the dent
}

struct Particle {
  pos: vec3f,
  flags: u32,
}

@group(0) @binding(0) var<uniform> params: Params;

// Distance of a place from the wipe brush, `away` from its origin: from the ray next to it, on the way from where it
// pointed at the last tick to where it points now (wipeDistance in src/sim/fluid/params.ts).
fn wipeDistance(away: vec3f) -> f32 {
  let last = params.wipeFrom.xyz;
  let swept = params.wipeDirection.xyz - last;
  let toward = away / max(length(away), 1e-6) - last;
  let ray = normalize(last + swept * clamp(dot(toward, swept) / max(dot(swept, swept), 1e-12), 0.0, 1.0));
  return length(away - ray * clamp(dot(away, ray), 0.0, params.wipeDirection.w));
}

// Bits of the flags word. Bits 2 and 3 are the side of the fabric: 0 unknown, 1 outer, 2 inner (part S4).
const FLUID_MASK = 3u;
const SIDE_SHIFT = 2u;
const SIDE_MASK = 12u;
const ON_FABRIC = 16u;
const ON_OBJECT = 32u;
const ALIVE = 64u;
const REACHED_OBJECT = 128u;   // latched
const CROSSED = 256u;          // latched: went through an opening (S4)
const NEAR_FABRIC = 512u;
const TOUCHED_FABRIC = 1024u;  // latched (S4)
const ADHERES = 2048u;         // within reach of the adhesion of a surface
const SPLATTER = 4096u;        // a speck that an impact threw off
const SAGS = 32768u;           // hangs from a thread that gives way (shaders/threads.wgsl)
const GENERATION_ONE = 0x10000u;  // generation of the slot, bits 16 to 23
const GENERATION_MASK = 0xff0000u;
const COUNT_SHIFT = 24u;          // neighbour count of the last substep, bits 24 to 31
const KEPT_MASK = 0x00ffffffu;
const SPRING_USED = 0x80000000u;  // set in the partner word of a spring

const NONE = 0xffffffffu;
const FIXED_SCALE = 16777216.0;
const PARTICLE_CELLS = 131072u;
const GONE_BELOW = -1.8;        // particles that fall below this height are removed
// The count and up to 64 indices of each particle, stored row by row over all particles, so that
// threads that run together read memory that lies together.
const NEIGHBOUR_ROWS = 65u;

// Grids that wrap, so the 27 cells around a point never share a bucket.
fn particleHash(c: vec3i) -> u32 {
  return u32(c.x & 63) + 64u * (u32(c.y & 31) + 32u * u32(c.z & 63));
}

fn cellOf(p: vec3f) -> vec3i {
  return vec3i(floor(p / params.size.y));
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

// Three numbers from 0 to 1.
fn random3(number: u32) -> vec3f {
  var x = vec3u(number, number + 0x9e3779b9u, number + 0x3c6ef372u) * 747796405u + 2891336453u;
  x = ((x >> ((x >> vec3u(28u)) + vec3u(4u))) ^ x) * 277803737u;
  return vec3f((x >> vec3u(22u)) ^ x) / 4294967295.0;
}
