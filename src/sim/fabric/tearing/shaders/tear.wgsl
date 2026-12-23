// What pulling does to the fabric, once per tick: overstretched threads take damage and break (`fatigue`), a cell with
// two broken borders dies (`cells`), and what follows from that is marked for the solver and the renderer (`derive`).
// Needs grid.wgsl.

struct Rule {
  limit: f32,    // length over rest length above which a thread of whole fabric gives
  carry: f32,    // the same beside a broken one, so that a rip runs
  rate: f32,     // damage (of 255) per tick at twice the limit
  ragged: f32,   // spread of the strength of the threads beside a rip
  seed: u32,
  ladder: u32,   // 1: a rip starts so that it runs along v
  stop: f32,     // what `carry` has risen to when the rip of a stroke is `reach` threads long
  reach: f32,
}

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(2) var<storage, read> anchor: array<vec4f>;
@group(0) @binding(3) var<storage, read> rest: array<f32>;
@group(0) @binding(6) var<uniform> rule: Rule;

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
/** How much less loose each ring of vertices around a tear is, of 127. */
const RING = 32u;

fn hash(a: u32, b: u32) -> f32 {
  var n = (a * 2654435761u) ^ (b * 40503u) ^ rule.seed;
  n = n * 747796405u + 2891336453u;
  n = ((n >> ((n >> 28u) + 4u)) ^ n) * 277803737u;
  return f32((n >> 22u) ^ n) / 4294967295.0;
}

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

// Under a grab, one rip starts on a flank of the tent along one direction of the threads, which the grabbed vertex
// chooses, and it starts in the threads that run from the tip, so that the slit runs across them and not around the tip.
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
    let choice = hash(pinched, 7u);
    var axis = select(0u, 1u, choice >= 0.5);
    if (rule.ladder == 1u) { axis = 0u; }
    return family == axis && abs(offset[axis]) > FLANK * far;
  }
  // No tool holds: a new rip may start, unless the fabric is on its way home.
  return params.cloth.y <= 0.0 || params.cloth.y >= GOING_HOME;
}

// The longest pull of the grabs in use.
fn haul() -> f32 {
  var longest = 0.0;
  for (var t = 0u; t < params.counts.x; t++) {
    let tool = params.tools[t];
    if (tool.info.x == GRAB) { longest = max(longest, distance(tool.centre.xyz, anchor[tool.info.y].xyz)); }
  }
  return 1.0 + HAUL * smoothstep(HAULS.x, HAULS.y, longest);
}

@compute @workgroup_size(1)
fn begin() {
  atomicStore(&counts[DEAD_NOW], 0u);
  atomicAdd(&counts[TICK], 1u);
}

@compute @workgroup_size(64)
fn fatigue(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let word = atomicLoad(&state[v]);
  if ((word & FREE) != 0u) { return; }
  let at = placeOf(v);
  var worst = 0.0;
  var broken = 0u;
  // One rip in a stroke, through threads of one direction: a slit. Both directions, or a second start, would eat a
  // hole in every direction. A longer rip takes more to go on, so that its length follows the pull.
  let rip = atomicLoad(&counts[RIP]);
  let carry = mix(rule.carry, rule.stop, min(1.0, f32(atomicLoad(&counts[STROKE])) / rule.reach));
  let pulled = haul();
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
  // Only one of four colours may break in a tick, so that a rip is seen to run.
  if (damage >= 255u && u32((at.x & 1) + 2 * (at.y & 1)) == atomicLoad(&counts[TICK]) % 4u) {
    if (rip != 0u || atomicCompareExchangeWeak(&counts[RIP], 0u, firstTrailingBit(broken) + 1u).exchanged) {
      next |= broken;
      damage = 160u;
      atomicAdd(&counts[STROKE], 1u);
      atomicAdd(&counts[BROKEN], 1u);
    }
  }
  atomicStore(&state[v], (next & ~0xff00u) | (damage << 8u));
}

@compute @workgroup_size(64)
fn cells(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let at = placeOf(v);
  if (!hasCell(at.y)) { return; }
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

// A cell is gone when it is dead, or beyond the border of an open grid.
fn gone(cell: vec2i) -> bool {
  return !hasCell(cell.y) || (bitsAt(cell) & DEAD) != 0u;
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
  var curl = (word >> 16u) & 255u;
  var upper = word >> 25u;
  if ((word & FREE) != 0u) {
    upper = min(127u, upper + (atomicLoad(&counts[TICK]) & 1u));
  } else if (open) {
    upper = 127u;
  } else {
    let ring = max(max(looseness(at - vec2i(1, 0)), looseness(at + vec2i(1, 0))),
      max(looseness(at - vec2i(0, 1)), looseness(at + vec2i(0, 1))));
    upper = max(upper, max(ring, RING) - RING);
  }
  if (open) {
    damage = 255u;
    curl = min(255u, curl + 5u);
  }
  atomicStore(&state[v], edges | (word & (DEAD | FREE)) | select(0u, OPEN, open) | (damage << 8u) | (curl << 16u) | (upper << 25u));
}
