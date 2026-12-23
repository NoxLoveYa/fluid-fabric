// Threads of a stringy fluid. Springs cannot carry a drop: two iterations do not take its weight along a chain. So a
// particle that hangs under an overhang is tied to the fluid on the surface above it instead, and may go no deeper than
// its tie lets it. Close to the object the tie holds still: that is the root, which stays. Farther out it gives way, faster
// the older the thread, so the drop sinks slowly and keeps its shape, and the gap above it is drawn as one tapering
// strand. At the end of its life the tie breaks, and the drop falls.

struct Tether {
  anchor: vec3f,  // where the thread hangs from
  base: f32,      // depth below it that the particle may have now; once broken, the depth at the break
  age: f32,       // seconds since the drop left the root; once broken, since the break
  root: u32,      // slot of the particle at the anchor: the particles of one drop share it
  tag: u32,       // generation of the slot, and the state
  life: f32,      // seconds that the thread lasts
}

@group(0) @binding(2) var<storage, read> particleVelocity: array<vec4f>;  // by slot
@group(0) @binding(5) var<storage, read_write> predicted: array<Particle>;  // in cell order
@group(0) @binding(7) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read> neighbours: array<u32>;
@group(0) @binding(15) var sdfTexture: texture_3d<f32>;
@group(0) @binding(16) var sdfSampler: sampler;
@group(0) @binding(19) var<storage, read_write> stringA: array<vec4f>;          // end, radius
@group(0) @binding(20) var<storage, read_write> stringB: array<vec4f>;          // other end, fluid + share of the far radius
@group(0) @binding(21) var<storage, read_write> counts: array<atomic<u32>, 4>;  // bad, live, strings tried, strings
@group(0) @binding(25) var<storage, read_write> tether: array<Tether>;          // by slot
@group(0) @binding(26) var<storage, read_write> nextTether: array<Tether>;      // in cell order
// The memory of nextTether, which is free after the last substep: two words per root slot, one for the hanging and one
// for the broken threads of its drop.
@group(0) @binding(27) var<storage, read_write> claims: array<atomic<u32>>;

// States, in the low bits of the tag. A tail is the thread from the nozzle to the end of a stream that was cut off: the
// CPU writes it, before it knows the generation of the slot.
const STATE_MASK = 3u;
const FREE = 0u;
const HANGING = 1u;
const TAIL = 2u;
const BROKEN = 3u;
const ANY_GENERATION = 0x80000000u;

// Speed of the sag of a new thread in units/s, and half of what it gains in each second.
const SAG_SPEED = 0.3;
const SAG_GAIN = 0.42;
// Seconds that a broken thread takes to draw back, and the height above the removal of its drop at which it breaks at the
// latest, so that it is seen to do so.
const RETRACT = 0.25;
const LAST_HEIGHT = 0.25;
// Depth under the anchor from which a particle hangs, in spacings.
const HANG_DEPTH = 0.7;
// Distance from the object, in spacings, over which a tie goes from holding still to sagging.
const ROOT = vec2f(4.0, 5.0);
// Only fluid under an overhang hangs: the share of the direction away from the object that has to point down.
const OVERHANG = 0.5;
// Two that move against each other faster than this do not tie, as with the springs.
const JOINING_SPEED = 0.5;

fn sag(age: f32) -> f32 {
  return age * (SAG_SPEED + SAG_GAIN * age);
}

fn down() -> vec3f {
  return params.gravity.xyz / max(length(params.gravity.xyz), 1e-6);
}

// Gradient of the distance to the object, and the distance.
fn field(p: vec3f) -> vec4f {
  return textureSampleLevel(sdfTexture, sdfSampler, (p - params.sdf.xyz) / params.sdf.w, 0.0);
}

fn onSurface(flags: u32) -> bool {
  return (flags & (ADHERES | ON_OBJECT | ON_FABRIC)) != 0u;
}

// The record of a slot, free when it belongs to a particle that was replaced.
fn recordOf(slot: u32, flags: u32) -> Tether {
  var t = tether[slot];
  if ((t.tag & ANY_GENERATION) != 0u) { t.tag = (t.tag & STATE_MASK) | (flags & GENERATION_MASK); }
  if ((t.tag & GENERATION_MASK) != (flags & GENERATION_MASK)) { t = Tether(); }
  return t;
}

// Once per substep, into `nextTether`, so that no thread reads a record that another one writes.
@compute @workgroup_size(64)
fn findThreads(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i];
  let fluid = params.fluids[p.flags & FLUID_MASK];
  let life = fluid.thread.x;
  let dt = params.solve.x;
  let spacing = params.size.x;
  let gravity = down();
  var t = recordOf(slot, p.flags);
  var state = t.tag & STATE_MASK;
  if (state != FREE) { t.age += dt; }
  if (life <= 0.0 || (p.flags & SPLATTER) != 0u) {
    t = Tether();
  } else if (state == TAIL) {
    if (t.life == 0.0) { t.life = life; }
    if (t.age > t.life || distance(p.pos, t.anchor) > fluid.thread.y || p.pos.y < GONE_BELOW + LAST_HEIGHT) {
      t.base = distance(p.pos, t.anchor);
      t.age = 0.0;
      t.tag = (t.tag & ~STATE_MASK) | BROKEN;
    }
  } else if (onSurface(p.flags)) {
    t = Tether();
  } else if (state != BROKEN) {
    let f = field(p.pos);
    let away = f.w / spacing;
    // The oldest thread among the neighbours, or else a new one from a neighbour that lies on a surface above.
    var best = Tether();
    var found = false;
    if (dot(f.xyz, gravity) > OVERHANG * length(f.xyz)) {
      let stride = params.counts.y;
      for (var k = 1u; k <= neighbours[i]; k++) {
        let j = neighbours[k * stride + i];
        let q = predicted[j];
        if (((p.flags ^ q.flags) & FLUID_MASK) != 0u || distance(p.pos, q.pos) > 1.6 * spacing) { continue; }
        let other = sortedSlot[j];
        if (distance(particleVelocity[slot].xyz, particleVelocity[other].xyz) > JOINING_SPEED) { continue; }
        var offer = recordOf(other, q.flags);
        if ((offer.tag & STATE_MASK) != HANGING) {
          if (!onSurface(q.flags) || dot(p.pos - q.pos, gravity) < 0.3 * spacing) { continue; }
          offer = Tether(q.pos, 0.0, 0.0, other, 0u, life);
        } else {
          offer.age += dt;
        }
        if (!found || offer.age > best.age || (offer.age == best.age && offer.root < best.root)) {
          best = offer;
          found = true;
        }
      }
    }
    if (found && (state == FREE || best.age > t.age || (best.age == t.age && best.root < t.root))) {
      let depth = dot(p.pos - best.anchor, gravity);
      if (depth > HANG_DEPTH * spacing) {
        t = Tether(best.anchor, depth, best.age, best.root, HANGING | (p.flags & GENERATION_MASK), life);
        state = HANGING;
      }
    }
    if (state == HANGING) {
      let depth = dot(p.pos - t.anchor, gravity);
      let give = smoothstep(ROOT.x, ROOT.y, away);
      // The root does not age: a thread begins when the drop leaves it.
      if (away < ROOT.x) { t.age = 0.0; }
      t.base += give * (sag(t.age) - sag(max(t.age - dt, 0.0)));
      if (depth <= 0.0) {
        t = Tether();
      } else if (away >= ROOT.x && (t.age > t.life || depth > fluid.thread.y || p.pos.y < GONE_BELOW + LAST_HEIGHT)) {
        t.base = depth;
        t.age = 0.0;
        t.tag = (t.tag & ~STATE_MASK) | BROKEN;
      }
    }
  }
  nextTether[i] = t;
}

@compute @workgroup_size(64)
fn keepThreads(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let t = nextTether[i];
  tether[sortedSlot[i]] = t;
  // For the springs of the next substep.
  var flags = predicted[i].flags & ~SAGS;
  if ((t.tag & STATE_MASK) == HANGING && field(predicted[i].pos).w >= ROOT.y * params.size.x) { flags |= SAGS; }
  predicted[i].flags = flags;
}

// After the contact of an iteration: a hanging particle goes no deeper than its thread lets it.
@compute @workgroup_size(64)
fn holdThreads(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let t = tether[sortedSlot[i]];
  if ((t.tag & STATE_MASK) != HANGING) { return; }
  let gravity = down();
  let x = predicted[i].pos;
  let over = dot(x - t.anchor, gravity) - t.base;
  if (over > 0.0) { predicted[i].pos = x - gravity * over; }
}

// Pieces of one strand, one for this many of its thinnest radii. Each begins where the one before it ends, with the
// same radius.
const SEGMENTS = vec2f(4.0, 32.0);
const SEGMENT_RADII = 3.0;
// Radius of a strand that has not stretched yet, and the length over which it starts to thin, in spacings.
const STRAND_RADIUS = 3.0;
const STRAND_LENGTH = 4.0;
const THINNEST = 0.3;

// One particle draws the strand of its drop: strands on each other add up to a thick body, and the wide blur that the
// renderer then uses takes a thin line away. The one with the largest key leads: the deepest of those near the vertical
// under the anchor, where the end of the strand is hidden in the drop.
fn leadKey(t: Tether, x: vec3f, slot: u32) -> u32 {
  let gravity = down();
  let under = x - t.anchor;
  let depth = dot(under, gravity);
  let score = depth - 3.0 * length(under - gravity * depth);
  return (u32(clamp(score * 16000.0, 0.0, 65535.0)) << 16u) | slot;
}

// The claim word of this particle, or -1 when it cannot lead: of the hanging ones only those in the drop can.
fn claimOf(t: Tether, flags: u32) -> i32 {
  let state = t.tag & STATE_MASK;
  if (state == HANGING && (flags & SAGS) != 0u) { return i32(2u * t.root); }
  if (state == BROKEN) { return i32(2u * t.root + 1u); }
  return -1;
}

@compute @workgroup_size(64)
fn claimThreads(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let t = tether[slot];
  let word = claimOf(t, predicted[i].flags);
  if (word >= 0) { atomicMax(&claims[word], leadKey(t, predicted[i].pos, slot)); }
}

// A piece with round ends, from the radius at `a` to the one at `b`. The fraction beside the fluid holds the second one,
// see docs/DATA-LAYOUTS.md.
fn capsule(a: vec3f, b: vec3f, near: f32, far: f32, fluid: u32) {
  if (atomicAdd(&counts[2], 1u) >= arrayLength(&stringA)) { return; }
  let at = atomicAdd(&counts[3], 1u);
  stringA[at] = vec4f(a, near);
  stringB[at] = vec4f(b, f32(fluid) + 0.998 * far / max(near + far, 1e-9));
}

/** Radius of a strand at the share `s` of its length: thick at both ends, thin between. */
fn flared(s: f32, thin: f32) -> f32 {
  return min(thin * (1.0 + 2.5 * pow(1.0 - s, 3.0) + 3.0 * pow(s, 8.0)), STRAND_RADIUS * params.size.x);
}

// A strand from `a` to `b`: thick where it leaves and where it arrives, thin between. `bend` above 1 keeps it on the
// vertical under `a` for most of its way.
fn strand(a: vec3f, b: vec3f, thin: f32, bend: f32, fluid: u32) {
  let gravity = down();
  let depth = dot(b - a, gravity);
  let across = b - a - gravity * depth;
  var start = a;
  var radius = flared(0.0, thin);
  let segments = u32(clamp(distance(a, b) / (SEGMENT_RADII * thin), SEGMENTS.x, SEGMENTS.y));
  for (var k = 1u; k <= segments; k++) {
    let s = f32(k) / f32(segments);
    let to = a + gravity * (depth * s) + across * pow(s, bend);
    let next = flared(s, thin);
    capsule(start, to, radius, next, fluid);
    start = to;
    radius = next;
  }
}

// Volume stays: the longer the strand, the thinner.
fn thinned(stretch: f32) -> f32 {
  let spacing = params.size.x;
  let start = STRAND_LENGTH * spacing;
  return max(STRAND_RADIUS * spacing * sqrt(start / (start + stretch)), THINNEST * spacing);
}

// Once per frame, after the springs: the strands.
@compute @workgroup_size(64)
fn drawThreads(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i];
  let t = tether[slot];
  let state = t.tag & STATE_MASK;
  // The CPU gives a tail to one particle of its choice.
  if (state != TAIL) {
    let word = claimOf(t, p.flags);
    if (word < 0 || atomicLoad(&claims[word]) != leadKey(t, p.pos, slot)) { return; }
  }
  let gravity = down();
  let kind = p.flags & FLUID_MASK;
  let spacing = params.size.x;
  let age = t.age / max(t.life, 1e-3);
  if (state == BROKEN) {
    // Both halves draw back: one up to where it hung, one into the drop.
    let left = 1.0 - t.age / RETRACT;
    if (left <= 0.0) { return; }
    let reach = gravity * (0.45 * t.base * left);
    let radius = thinned(t.base) * (0.5 + 0.5 * left);
    capsule(t.anchor, t.anchor + reach, 1.5 * radius, 0.6 * radius, kind);
    capsule(p.pos - reach, p.pos, 0.6 * radius, 1.5 * radius, kind);
    return;
  }
  let length_ = distance(p.pos, t.anchor);
  if (length_ < 3.0 * spacing) { return; }
  let stretch = select(sag(t.age), length_, state == TAIL);
  // It gets finer still before it breaks.
  let thin = max(thinned(stretch) * (1.0 - 0.35 * smoothstep(0.65, 1.0, age)), THINNEST * spacing);
  strand(t.anchor, p.pos, thin, select(5.0, 2.0, state == TAIL), kind);
}
