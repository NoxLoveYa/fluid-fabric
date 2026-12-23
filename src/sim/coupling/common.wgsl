// Shared by the coupling kernels. Coupling is filled by src/sim/coupling/params.ts. Each module declares its own
// buffers, with the same binding number for the same buffer in every module. The flag bits are those of
// src/sim/fluid/shaders/common.wgsl.

// How one fluid behaves on the fabric.
struct Coupled {
  stick: vec4f,  // adhesion acceleration, share of the tangential speed lost in a substep, pass radius, mass ratio
  film: vec4f,   // share of the way out that a film in an opening pushes, chance to break it, grip when moving, shear-off speed
}

struct Coupling {
  grid: vec4u,   // vertices around, vertex rows, 1 when the rows close on themselves, cells along
  size: vec4f,   // contact radius, reach of the adhesion, reach of the side memory, hash cell
  time: vec4f,   // substep dt, inner step dt, chance to seep in one substep, 0
  weave: vec4f,  // repeats around and along, net size, thread thickness
  tile: vec4f,   // fineness, 1 for latex, layer of the tile texture, 0
  fluids: array<Coupled, 4>,
  hold: array<vec4f, 4>,  // static friction share, depth in contact radii at which an opening lets through less one
}

struct Particle {
  pos: vec3f,
  flags: u32,
}

struct Vertex {
  normal: vec4f,    // away from the object
  velocity: vec4f,  // of the last inner step
}

@group(0) @binding(0) var<uniform> coupling: Coupling;

const FLUID_MASK = 3u;
const SIDE_SHIFT = 2u;
const SIDE_MASK = 12u;
const ON_FABRIC = 16u;
const CROSSED = 256u;
const NEAR_FABRIC = 512u;
const TOUCHED_FABRIC = 1024u;
const ADHERES = 2048u;
const SPLATTER = 4096u;
const HIT = 8192u;       // fell hard onto the fabric, until the maps have looked (maps/transfer.wgsl)
const SEEPING = 16384u;  // soaks through a fine weave, the same way
/** Speed towards the fabric from which a hit throws specks, as fluid/shaders/contact.wgsl has it for the object. */
const SPLASH_SPEED = 1.6;

const NONE = 0xffffffffu;
const FIXED_SCALE = 16777216.0;
const PARTICLE_CELLS = 131072u;

// Grids that wrap, so the 27 cells around a point never share a bucket.
fn hashCell(c: vec3i) -> u32 {
  return u32(c.x & 63) + 64u * (u32(c.y & 31) + 32u * u32(c.z & 63));
}

fn vertexCount() -> u32 {
  return coupling.grid.x * coupling.grid.y;
}

fn closedRows() -> bool {
  return coupling.grid.z == 1u;
}

fn cellsAround() -> vec2i {
  return vec2i(i32(coupling.grid.x), i32(coupling.grid.w));
}

// Around always wraps; along only on a tube.
fn vertexAt(at: vec2i) -> u32 {
  let size = vec2i(coupling.grid.xy);
  let row = select(clamp(at.y, 0, size.y - 1), (at.y + size.y) % size.y, closedRows());
  return u32(row * size.x + (at.x + size.x) % size.x);
}
