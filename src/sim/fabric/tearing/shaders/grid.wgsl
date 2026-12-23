// Shared by the tearing kernels: the grid, fabricState as atomics, the settings of the frame, and what tearing counts.
// Needs shaders/params.wgsl.

struct Rule {
  limit: f32,         // length over rest length above which a thread of whole fabric gives
  carry: f32,         // the same beside a broken one, so that a rip runs
  rate: f32,          // damage (of 255) per tick at twice the limit
  ragged: f32,        // spread of the strength of the threads beside a rip
  seed: u32,
  ladder: u32,        // 1: a rip runs as a ladder along v
  stop: f32,          // what `carry` has risen to when the rip of a stroke is `reach` threads long
  reach: f32,
  timeScale: f32,
  runStep: u32,       // rows of 256 that the run of a ladder grows by in a tick
  threadLength: vec2f, // shortest and longest loose thread
  threadShare: f32,   // share of the rim vertices that a loose thread hangs from
  threadRadius: f32,
  maxThreads: u32,
  fall: vec4f,        // what gravity adds to the move of a loose thread in a tick; w keeps its speed over a time scale change
  cords: vec2f,       // repeats of a net per grid cell; 0 where loose yarn hangs from the vertices
  ring: u32,          // how much less loose each ring of vertices around a tear is, of 127
  seenStart: f32,     // least share of its normal towards the camera for cloth that a rip may start on
}

@group(0) @binding(4) var<storage, read_write> state: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(6) var<uniform> rule: Rule;

// Places in `counts`, which tearing.ts reads. The dead cells are counted anew on every tick.
const DEAD_NOW = 0u;
const BROKEN = 1u;   // edges that broke and cells that were cut: a stroke with any of them can be undone
const KILLED = 2u;
const SUM = 3u;      // three places: where the dead cells were, in fixed point
const TICK = 6u;
// Places 7 to 11 belong to the stroke under way; tearing.ts clears them when a stroke begins.
const STROKE = 7u;   // edges that broke under the pull of the stroke under way
const RIP = 8u;      // 0, or 1 + the family of the threads that the rip of the stroke breaks
const RUN_FROM = 9u; // 0, or 1 + the vertex that the ladder of the stroke started at
const RUN_ROWS = 10u; // rows of 256 that the ladder has run each way
const PROPOSED = 11u; // the thread that may start the rip of the stroke
// And these stay.
const LOSS = 12u;    // share of the guide of a pull that the broken threads have taken, of 65536 (the solver reads it)
const MATURED = 13u; // cells of a cut whose threads have finished giving way
const THREADS = 14u; // loose threads ever hung; the newest `maxThreads` of them are kept
const PACE = 15u;    // STROKE as it was before this tick
const LADDER = 16u;  // three places: the workgroups of the solver pass that holds a ladder, zero without one
const PLACE_SCALE = 256.0;

fn hash(a: u32, b: u32) -> f32 {
  var n = (a * 2654435761u) ^ (b * 40503u) ^ rule.seed;
  n = n * 747796405u + 2891336453u;
  n = ((n >> ((n >> 28u) + 4u)) ^ n) * 277803737u;
  return f32((n >> 22u) ^ n) / 4294967295.0;
}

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

/** True on the rim of a hole: a cell around the vertex is gone, and another one is not. */
fn onRim(at: vec2i) -> bool {
  var dead = 0u;
  var alive = 0u;
  for (var y = -1; y <= 0; y++) {
    for (var x = -1; x <= 0; x++) {
      let cell = at + vec2i(x, y);
      if (!hasCell(cell.y)) { continue; }
      if ((bitsAt(cell) & DEAD) != 0u) { dead++; } else { alive++; }
    }
  }
  return dead > 0u && alive > 0u;
}

fn edgeStep(axis: u32) -> vec2i {
  return select(vec2i(1, 0), vec2i(0, 1), axis == 1u);
}

/** The cell beside the edge from `at` along `axis`: on the lower side of it (-1) or the upper (+1). */
fn besideEdge(at: vec2i, axis: u32, side: i32) -> vec2i {
  return at + edgeStep(1u - axis) * min(side, 0);
}
