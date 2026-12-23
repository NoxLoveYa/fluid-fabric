// What pulling does to the fabric, once per tick: overstretched threads take damage and break (`fatigue`), a cell with
// two broken borders dies (`cells`), the ladder of a nylon rip runs on (`pace`, `cells`), and what follows from that is
// marked for the solver and the renderer (`derive`). Needs grid.wgsl and threadSpawn.wgsl.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(2) var<storage, read> anchor: array<vec4f>;
@group(0) @binding(3) var<storage, read> rest: array<f32>;
@group(0) @binding(8) var<storage, read_write> drawArgs: array<u32>;  // of the loose threads: 6, pieces, 0, 0, 0
@group(0) @binding(9) var<storage, read_write> workArgs: array<u32>;  // workgroups that move the loose threads

/**
 * A thread is measured as at least this share of its length in the settled shape. Where an object leaves threads
 * stretched from the start, as at the rim of an open one, that stretch must not tear them.
 */
const SETTLED = 0.6;
/** Spread of the strength of whole fabric. */
const FLAWS = 0.06;
/** How far from the pinched point a rip may start: not so near that it cuts a cap off the tip. */
const START = vec2f(0.04, 0.42);
/** Cosine of half the angle of the flank that a rip starts on. */
const FLANK = 0.6;
/**
 * A rip starts on a part of the cloth that faces the camera, and runs no further round than to where it can still be
 * seen: the least share of its normal towards the camera for each. The first depends on the grid (`rule.seenStart`).
 */
const SEEN_RUN = -0.1;
/** A thread over its limit takes damage at least as fast as one this far over it, or a rip would hang for seconds. */
const SLOWEST = 0.2;
/** A long pull rips what a short one of the same stretch would not: up to this share more, between these lengths. */
const HAUL = 0.6;
const HAULS = vec2f(0.55, 1.6);
/**
 * A short grab that pushes this far into the object rips nothing: what it stretches is pressed against it. A pull of
 * DRAGGED or more rips whatever its direction, or a drag across the object would never tear.
 */
const PUSH = 0.1;
const DRAGGED = 0.7;
/** Seconds after a release in which the fabric finds its way home, partly through the object: no rip starts then. */
const GOING_HOME = 2.5;
/** A free piece this far down has left the scene. */
const OUT_OF_SIGHT = -2.2;
/** Share of the guide of a pull that the broken threads of a stroke take at most, and after how many they take it. */
const GUIDE_LOSS = 0.7;
const GUIDE_BROKEN = 8.0;
/** Ticks that a vertex is on a rim before its loose thread shows. */
const HANG_AFTER = 10u;
/** How far a ladder runs each way, in world units: without a pull, and more per unit of pull. */
const RUN_LENGTH = vec2f(0.1, 0.35);
/** A ladder is shorter than this share of the rows. */
const RUN_MOST = 0.3;
/** Every third row of a ladder keeps a rung. */
const RUNG_EVERY = 3;

// The normal of the settled shape at a place, away from the object.
fn outward(at: vec2i) -> vec3f {
  let home = vertexAt(at);
  var ends = array<i32, 4>(vertexAt(at + vec2i(1, 0)), vertexAt(at - vec2i(1, 0)), vertexAt(at + vec2i(0, 1)), vertexAt(at - vec2i(0, 1)));
  for (var k = 0; k < 4; k++) {
    if (ends[k] < 0) { ends[k] = home; }
  }
  let n = cross(anchor[ends[0]].xyz - anchor[ends[1]].xyz, anchor[ends[2]].xyz - anchor[ends[3]].xyz);
  return n / max(length(n), 1e-12);
}

// Whether the cloth at a place faces the camera of every grab by more than `least`.
fn seen(at: vec2i, least: f32) -> bool {
  for (var t = 0u; t < params.counts.x; t++) {
    if (params.tools[t].info.x != GRAB) { continue; }
    let eye = unpack4x8snorm(params.tools[t].info.z).xyz;
    if (any(eye != vec3f(0.0)) && dot(outward(at), eye) <= least) { return false; }
  }
  return true;
}

// Under a grab, one rip starts on a flank of the tent, in the threads that run from the tip, so that the slit runs
// across them and not around the tip. The first thread to give settles the direction for the stroke.
fn mayStart(at: vec2i, family: u32) -> bool {
  for (var t = 0u; t < params.counts.x; t++) {
    if (params.tools[t].info.x != GRAB) { continue; }
    let pinched = params.tools[t].info.y;
    let pull = params.tools[t].centre.xyz - anchor[pinched].xyz;
    if (length(pull) < DRAGGED && dot(pull, outward(placeOf(pinched))) < -PUSH) { return false; }
    var d = at - placeOf(pinched);
    let size = vec2i(params.grid.xy);
    if (d.x > size.x / 2) { d.x -= size.x; }
    if (d.x < -size.x / 2) { d.x += size.x; }
    if (params.grid.z == 1u) {
      if (d.y > size.y / 2) { d.y -= size.y; }
      if (d.y < -size.y / 2) { d.y += size.y; }
    }
    let offset = vec2f(d) * vec2f(rest[6u * pinched], params.cloth.x);
    let far = length(offset);
    if (far < START.x || far > START.y) { return false; }
    if (rule.ladder == 1u && family != 0u) { return false; }
    return abs(offset[family]) > FLANK * far && seen(at, rule.seenStart);
  }
  // No tool holds: a new rip may start, unless the fabric is on its way home.
  return params.cloth.y <= 0.0 || params.cloth.y >= GOING_HOME;
}

// The longest pull of the grabs in use, or -1 without one.
fn pull() -> f32 {
  var longest = -1.0;
  for (var t = 0u; t < params.counts.x; t++) {
    let tool = params.tools[t];
    if (tool.info.x == GRAB) { longest = max(longest, distance(tool.centre.xyz, anchor[tool.info.y].xyz)); }
  }
  return longest;
}

// Once before the other kernels of a tick. What it takes over from the tick before is the same however the dispatches of
// that tick ran.
@compute @workgroup_size(1)
fn begin() {
  atomicStore(&counts[DEAD_NOW], 0u);
  atomicAdd(&counts[TICK], 1u);
  let stroke = atomicLoad(&counts[STROKE]);
  atomicStore(&counts[PACE], stroke);
  // The thread that starts the rip of the stroke, and in nylon its ladder.
  let proposed = atomicExchange(&counts[PROPOSED], 0u);
  if (proposed != 0u && atomicLoad(&counts[RIP]) == 0u) {
    let family = (proposed >> 19u) & 1u;
    let v = proposed & 0x7ffffu;
    atomicStore(&counts[RIP], 1u + family);
    if (rule.ladder == 1u) { atomicStore(&counts[RUN_FROM], 1u + v); }
    // With nothing broken beside it, this thread would not pass for a part of the rip in `fatigue`: it breaks here.
    atomicOr(&state[v], 1u << family);
    atomicAdd(&counts[STROKE], 1u);
    atomicAdd(&counts[BROKEN], 1u);
  }
  // The guide of a pull lets go as threads break, over a few ticks.
  let want = i32(65536.0 * GUIDE_LOSS * min(1.0, f32(stroke) / GUIDE_BROKEN));
  let have = i32(atomicLoad(&counts[LOSS]));
  atomicStore(&counts[LOSS], u32(have + (want - have + 14 * sign(want - have)) / 15));
  let hung = min(atomicLoad(&counts[THREADS]), rule.maxThreads);
  drawArgs[1] = hung * 7u;
  workArgs[0] = (hung + 63u) / 64u;
}

// The ladder of the stroke runs on while the fabric is pulled, the farther the longer the pull.
@compute @workgroup_size(1)
fn pace() {
  if (atomicLoad(&counts[RUN_FROM]) == 0u) { return; }
  let pulled = pull();
  if (pulled < 0.0) { return; }
  let most = min((RUN_LENGTH.x + RUN_LENGTH.y * pulled) / params.cloth.x, RUN_MOST * f32(params.grid.w));
  let rows = atomicLoad(&counts[RUN_ROWS]);
  atomicStore(&counts[RUN_ROWS], max(rows, min(u32(most * 256.0), rows + rule.runStep)));
}

@compute @workgroup_size(64)
fn fatigue(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let word = atomicLoad(&state[v]);
  // The rungs of a ladder are slack, and the threads of a fresh cut give way on their own.
  if ((word & (FREE | RUN | YOUNG)) != 0u) { return; }
  // The ladder is the whole rip of its stroke.
  if (rule.ladder == 1u && atomicLoad(&counts[RUN_FROM]) != 0u) { return; }
  let at = placeOf(v);
  var worst = 0.0;
  var broken = 0u;
  // One rip in a stroke, through threads of one direction: a slit. Both directions, or a second start, would eat a
  // hole in every direction. A longer rip takes more to go on, so that its length follows the pull.
  let rip = atomicLoad(&counts[RIP]);
  let carry = mix(rule.carry, rule.stop, min(1.0, f32(atomicLoad(&counts[PACE])) / rule.reach));
  let pulled = 1.0 + HAUL * smoothstep(HAULS.x, HAULS.y, pull());
  for (var family = 0u; family < 2u; family++) {
    let bit = 1u << family;
    let restLength = rest[6u * v + family];
    let along = select(vec2i(0, 1), vec2i(1, 0), family == 0u);
    let other = vertexAt(at + along);
    if ((word & bit) != 0u || restLength <= 0.0 || other < 0 || (rip != 0u && rip != family + 1u)) { continue; }
    // The neighbouring threads of the same direction: the next ones of a slit that runs across them.
    let side = vec2i(1) - along;
    let beside = ((bitsAt(at + side) | bitsAt(at - side)) & bit) != 0u;
    let near = ((bitsAt(at + side + along) | bitsAt(at + side - along) | bitsAt(at - side + along) | bitsAt(at - side - along)) & bit) != 0u;
    let flaw = hash(v, family) * 2.0 - 1.0;
    var limit = rule.limit * (1.0 + FLAWS * flaw);
    if (beside || near) {
      if (!seen(at, SEEN_RUN)) { continue; }
      limit = carry * (1.0 + rule.ragged * flaw) * select(1.2, 1.0, beside);
    } else if (rip != 0u || !mayStart(at, family)) {
      continue;
    }
    let measured = max(restLength, SETTLED * distance(anchor[other].xyz, anchor[v].xyz));
    let excess = pulled * distance(position[other].xyz, position[v].xyz) / measured / limit - 1.0;
    if (excess > worst) {
      worst = excess;
      broken = bit;
    }
  }
  if (broken == 0u) { return; }
  var damage = (word >> 8u) & 255u;
  damage = min(255u, damage + u32((worst + SLOWEST) * rule.rate + hash(v, atomicLoad(&counts[TICK]))));
  var next = word;
  if (damage >= 255u) {
    if (rip == 0u) {
      // Which of the threads that give in this tick starts the rip is settled by a hash, not by which ran first.
      let key = 0x80000000u | (u32(hash(v, 307u) * 2047.0) << 20u) | (firstTrailingBit(broken) << 19u) | v;
      atomicMax(&counts[PROPOSED], key);
    } else if (u32((at.x & 1) + 2 * (at.y & 1)) == atomicLoad(&counts[TICK]) % 4u) {
      // Only one of four colours may break in a tick, so that a rip is seen to run.
      next |= broken;
      damage = 160u;
      atomicAdd(&counts[STROKE], 1u);
      atomicAdd(&counts[BROKEN], 1u);
    }
  }
  atomicStore(&state[v], (next & ~0xff00u) | (damage << 8u));
}

// A run of fine knit drops its stitches: a strip three cells wide along v, in which every third row keeps a rung.
fn ladder(v: u32, at: vec2i, start: u32) {
  let origin = placeOf(start);
  let size = vec2i(params.grid.xy);
  var d = at - origin;
  if (d.x > size.x / 2) { d.x -= size.x; }
  if (d.x < -size.x / 2) { d.x += size.x; }
  if (params.grid.z == 1u) {
    if (d.y > size.y / 2) { d.y -= size.y; }
    if (d.y < -size.y / 2) { d.y += size.y; }
  }
  // It runs farther one way than the other.
  let share = 0.35 + 0.5 * hash(start, 101u);
  let reach = f32(atomicLoad(&counts[RUN_ROWS])) / 256.0 * select(share, 1.0, (d.y > 0) == (hash(start, 103u) < 0.5));
  let far = f32(abs(d.y));
  if (reach <= 0.0 || far > reach) { return; }
  // A small round hole where it began, and a point at each end.
  var wide = 1;
  if (abs(d.y) <= 2) { wide = 2; }
  if (far > reach - 2.0) { wide = 0; }
  if (abs(d.x) > wide) { return; }
  let row = d.y + 3000;
  let jitter = select(0, 1, hash(start, u32(row / RUNG_EVERY)) < 0.3);
  atomicOr(&state[v], RUN);
  // From the next inner step on, the solver runs its pass for ladders (solver.wgsl `holdLadder`).
  atomicStore(&counts[LADDER], (vertexCount() + 63u) / 64u);
  atomicStore(&counts[LADDER + 1u], 1u);
  atomicStore(&counts[LADDER + 2u], 1u);
  if (abs(d.y) > 2 && row % RUNG_EVERY == jitter) { return; }
  if ((atomicOr(&state[v], DEAD) & DEAD) != 0u) { return; }
  atomicAdd(&counts[BROKEN], 1u);
  countDeath(position[v].xyz);
}

@compute @workgroup_size(64)
fn cells(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let at = placeOf(v);
  if (!hasCell(at.y)) { return; }
  let start = atomicLoad(&counts[RUN_FROM]);
  if (start != 0u) { ladder(v, at, start - 1u); }
  let word = atomicLoad(&state[v]);
  if ((word & DEAD) == 0u) {
    let borders = countOneBits(word & 3u) + (bitsAt(at + vec2i(0, 1)) & 1u) + ((bitsAt(at + vec2i(1, 0)) >> 1u) & 1u);
    let fallen = (word & FREE) != 0u && position[v].y < OUT_OF_SIGHT;
    if (borders < 2u && !fallen) { return; }
    atomicOr(&state[v], DEAD);
    countDeath(position[v].xyz);
  }
  atomicAdd(&counts[DEAD_NOW], 1u);
}

// A cell is gone when it is dead and its threads have given way, or when it is beyond the border of an open grid.
fn gone(cell: vec2i) -> bool {
  return !hasCell(cell.y) || (bitsAt(cell) & (DEAD | YOUNG)) == DEAD;
}

fn looseness(at: vec2i) -> u32 {
  let word = bitsAt(at);
  if ((word & FREE) != 0u) { return 0u; }
  return word >> 25u;
}

@compute @workgroup_size(64)
fn derive(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let at = placeOf(v);
  let word = atomicLoad(&state[v]);
  let here = gone(at);
  let below = gone(at - vec2i(0, 1));
  let left = gone(at - vec2i(1, 0));
  // No thread crosses a hole, and no bending spans a broken thread.
  var edges = word & EDGES;
  if (here && below) { edges |= 1u; }
  if (here && left) { edges |= 2u; }
  if (here) { edges |= 4u; }
  if (below) { edges |= 8u; }
  if (((edges | bitsAt(at + vec2i(1, 0))) & 1u) != 0u) { edges |= 16u; }
  if (((edges | bitsAt(at + vec2i(0, 1))) & 2u) != 0u) { edges |= 32u; }
  // The border rows of an open grid lack some constraints; those are not broken.
  for (var family = 0u; family < 6u; family++) {
    if (rest[6u * v + family] <= 0.0) { edges &= ~(1u << family); }
  }

  var open = isDead(at) || isDead(at - vec2i(1, 0)) || isDead(at - vec2i(0, 1)) || isDead(at - vec2i(1, 1))
    || (bitsAt(at - vec2i(1, 0)) & 1u) != 0u || (bitsAt(at - vec2i(0, 1)) & 2u) != 0u;
  open = open || edges != 0u;

  var damage = (word >> 8u) & 255u;
  var curl = (word & CURL) >> 16u;
  var upper = word >> 25u;
  var young = word & YOUNG;
  if ((word & FREE) != 0u) {
    upper = min(127u, upper + (atomicLoad(&counts[TICK]) & 1u));
  } else if (open) {
    upper = 127u;
  } else {
    let ring = max(max(looseness(at - vec2i(1, 0)), looseness(at + vec2i(1, 0))),
      max(looseness(at - vec2i(0, 1)), looseness(at + vec2i(0, 1))));
    upper = max(upper, max(ring, rule.ring) - rule.ring);
  }
  if (open) {
    damage = 255u;
    // A step of the age per tick of the fabric, so that slow motion slows it too.
    let tick = f32(atomicLoad(&counts[TICK]));
    let step = u32((tick + 1.0) * rule.timeScale) - u32(tick * rule.timeScale);
    let older = min(63u, curl + step);
    if (curl < HANG_AFTER && older >= HANG_AFTER && onRim(at)) { spawnThread(v); }
    curl = older;
    if (young != 0u && curl == 63u) {
      young = 0u;
      atomicAdd(&counts[MATURED], 1u);
    }
  }
  atomicStore(&state[v], edges | (word & (DEAD | FREE | RUN)) | young | select(0u, OPEN, open) | (damage << 8u) | (curl << 16u)
    | (upper << 25u));
}
