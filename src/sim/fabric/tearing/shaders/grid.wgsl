// Shared by the tearing kernels: the grid, fabricState as atomics, and what tearing counts.
// Needs shaders/params.wgsl.

@group(0) @binding(4) var<storage, read_write> state: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> counts: array<atomic<u32>>;

// Places in `counts`, which tearing.ts reads. The dead cells are counted anew on every tick; the rest only grow.
const DEAD_NOW = 0u;
const BROKEN = 1u;   // edges that broke and cells that were cut: a stroke with any of them can be undone
const KILLED = 2u;
const SUM = 3u;      // three places: where the dead cells were, in fixed point
const TICK = 6u;
const STROKE = 7u;   // edges that broke under the pull of the stroke under way
const RIP = 8u;      // 0, or 1 + the family of the threads that the rip of the stroke breaks
const PLACE_SCALE = 256.0;

fn placeOf(v: u32) -> vec2i {
  return vec2i(i32(v % params.grid.x), i32(v / params.grid.x));
}

/** The vertex at a place, or -1 beyond the border of an open grid. */
fn vertexAt(at: vec2i) -> i32 {
  let size = vec2i(params.grid.xy);
  var j = at.y;
  if (params.grid.z == 1u) {
    j = (j + size.y) % size.y;
  } else if (j < 0 || j >= size.y) {
    return -1;
  }
  return j * size.x + (at.x + size.x) % size.x;
}

fn bitsAt(at: vec2i) -> u32 {
  let v = vertexAt(at);
  if (v < 0) { return 0u; }
  return atomicLoad(&state[v]);
}

fn hasCell(j: i32) -> bool {
  return params.grid.z == 1u || (j >= 0 && j < i32(params.grid.w));
}

fn isDead(cell: vec2i) -> bool {
  return hasCell(cell.y) && (bitsAt(cell) & DEAD) != 0u;
}

fn countDeath(where_: vec3f) {
  atomicAdd(&counts[KILLED], 1u);
  for (var k = 0u; k < 3u; k++) {
    atomicAdd(&counts[SUM + k], bitcast<u32>(i32(where_[k] * PLACE_SCALE)));
  }
}
