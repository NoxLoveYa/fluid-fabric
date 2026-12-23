// Breakable springs with plastic flow (Clavet et al. 2005). A particle owns up to eight springs, kept by slot, so
// they outlive the sorting. A pair has one owner: the particle in the lower slot. Only particles of one fluid are
// joined, with the numbers of that fluid.

@group(0) @binding(2) var<storage, read> particleVelocity: array<vec4f>;  // by slot
@group(0) @binding(5) var<storage, read> predicted: array<Particle>;       // in cell order
@group(0) @binding(7) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(8) var<storage, read> slotSorted: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read> neighbours: array<u32>;
@group(0) @binding(12) var<storage, read_write> delta: array<atomic<i32>>;  // fixed point, four per particle
@group(0) @binding(13) var<storage, read_write> springs: array<vec2u>;      // partner | generation, rest length

// Sorted index of the partner of a spring, or NONE when it has died or its slot was taken again.
fn partnerIndex(spring: vec2u) -> u32 {
  if (spring.x == 0u) { return NONE; }
  let slot = spring.x & 0xffffu;
  let j = slotSorted[slot];
  if (j >= cellEnd[PARTICLE_CELLS - 1u] || sortedSlot[j] != slot) { return NONE; }
  if ((predicted[j].flags & GENERATION_MASK) != (spring.x & GENERATION_MASK)) { return NONE; }
  return j;
}

// Particles of different fluids, or on different sides of the fabric, never hold on to each other. Nor do a sagging drop
// and what it leaves behind: springs on the root would carry it.
fn apart(a: u32, b: u32) -> bool {
  let x = a & SIDE_MASK;
  let y = b & SIDE_MASK;
  return ((a ^ b) & (FLUID_MASK | SAGS)) != 0u || (x != 0u && y != 0u && x != y);
}

// In flight: faster than this, and it has not touched anything yet. Two particles in flight do not join: springs made in
// a falling stream would hold it back as it stretches, and gather it into beads. A firm fluid (thread.w) is meant to
// arrive in one piece, so its stream does join.
const IN_FLIGHT_SPEED = 0.9;
// Fastest that two particles may move against each other and still join. A firm fluid that has landed joins this much
// faster, or what hits a lump glances off it as beads.
const JOINING_SPEED = 0.5;
const FIRM_JOINING = 2.5;

fn inFlight(slot: u32, flags: u32) -> bool {
  return (flags & (REACHED_OBJECT | TOUCHED_FABRIC)) == 0u && length(particleVelocity[slot].xyz) > IN_FLIGHT_SPEED;
}

// Once per substep: drop dead and overstretched springs, let rest lengths flow, and fill the free places.
@compute @workgroup_size(64)
fn updateSprings(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i];
  let fluid = params.fluids[p.flags & FLUID_MASK];
  var kept = array<vec2u, 8>();
  var count = 0u;
  if (fluid.extra.y > 0.0 && (p.flags & SPLATTER) == 0u) {
    for (var k = 0u; k < 8u; k++) {
      let spring = springs[slot * 8u + k];
      let j = partnerIndex(spring);
      if (j == NONE || apart(p.flags, predicted[j].flags)) { continue; }
      let r = distance(p.pos, predicted[j].pos);
      var rest = bitcast<f32>(spring.y);
      if (r > fluid.spring.w * rest) { continue; }
      // Never shorter than the spacing, or springs made in an impact hold the lump compressed. The upper limit lets a
      // spring break by stretch in the end.
      rest = clamp(rest + (r - rest) * fluid.spring.z, params.size.x, fluid.extra.z);
      kept[count] = vec2u(spring.x, bitcast<u32>(rest));
      count++;
    }
    let stride = params.counts.y;
    let spacing = params.size.x;
    let flying = inFlight(slot, p.flags);
    for (var n = 1u; n <= neighbours[i] && count < 8u; n++) {
      let j = neighbours[n * stride + i];
      let other = sortedSlot[j];
      if (other <= slot || apart(p.flags, predicted[j].flags)) { continue; }
      if (flying && fluid.thread.w <= 0.0 && inFlight(other, predicted[j].flags)) { continue; }
      // Nor do two that rush past each other: springs made in the middle of an impact hold a lump compressed.
      let landed = !flying && !inFlight(other, predicted[j].flags);
      let joining = JOINING_SPEED + FIRM_JOINING * fluid.thread.w * f32(landed);
      if (distance(particleVelocity[slot].xyz, particleVelocity[other].xyz) > joining) { continue; }
      let r = distance(p.pos, predicted[j].pos);
      if (r > 1.5 * spacing || r < 0.3 * spacing) { continue; }
      let name = other | (predicted[j].flags & GENERATION_MASK) | SPRING_USED;
      var known = false;
      for (var k = 0u; k < count; k++) { known = known || kept[k].x == name; }
      if (known) { continue; }
      kept[count] = vec2u(name, bitcast<u32>(max(r, spacing)));
      count++;
    }
  }
  for (var k = 0u; k < 8u; k++) { springs[slot * 8u + k] = kept[k]; }
}

fn addDelta(i: u32, value: vec3f) {
  let fixed = vec3i(round(value * FIXED_SCALE));
  atomicAdd(&delta[4u * i], fixed.x);
  atomicAdd(&delta[4u * i + 1u], fixed.y);
  atomicAdd(&delta[4u * i + 2u], fixed.z);
}

@group(0) @binding(19) var<storage, read_write> stringA: array<vec4f>;          // end, radius
@group(0) @binding(20) var<storage, read_write> stringB: array<vec4f>;          // other end, fluid
@group(0) @binding(21) var<storage, read_write> counts: array<atomic<u32>, 4>;  // bad, live, strings tried, strings

// A spring shows as a string when its ends are apart enough to leave a gap between their drawn particles, in a thin place.
const STRING_LENGTH = 1.6;
const STRING_NEIGHBOURS = 10u;

// Once per frame: the stretched springs in thin places, as a compact list of capsules.
@compute @workgroup_size(64)
fn findStrings(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i];
  let spacing = params.size.x;
  let own = p.flags >> COUNT_SHIFT;
  for (var k = 0u; k < 8u; k++) {
    let j = partnerIndex(springs[slot * 8u + k]);
    if (j == NONE) { continue; }
    let other = predicted[j];
    let r = distance(p.pos, other.pos);
    let thin = min(own, other.flags >> COUNT_SHIFT);
    // A spring that lies flat on a surface is no string.
    let lying = (p.flags & other.flags & (ON_OBJECT | ON_FABRIC)) != 0u;
    if (r < STRING_LENGTH * spacing || thin > STRING_NEIGHBOURS || lying) { continue; }
    if (atomicAdd(&counts[2], 1u) >= arrayLength(&stringA)) { return; }
    let at = atomicAdd(&counts[3], 1u);
    // Thinner the longer it is drawn out, and where little fluid is left at its ends.
    let radius = spacing * clamp(0.75 * sqrt(STRING_LENGTH * spacing / r), 0.25, 0.6)
      * mix(0.65, 1.0, min(f32(thin) / 8.0, 1.0));
    stringA[at] = vec4f(p.pos, radius);
    stringB[at] = vec4f(other.pos, f32(p.flags & FLUID_MASK));
  }
}

// After the density correction of an iteration: each spring moves both ends half of its correction.
@compute @workgroup_size(64)
fn solveSprings(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i].pos;
  let fluid = params.fluids[predicted[i].flags & FLUID_MASK];
  var own = vec3f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let spring = springs[slot * 8u + k];
    let j = partnerIndex(spring);
    if (j == NONE) { continue; }
    let d = predicted[j].pos - p;
    let r = length(d);
    if (r < 1e-7) { continue; }
    // Elasticity pushes and pulls; stringiness only pulls, so it makes strings without bounce.
    let error = r - bitcast<f32>(spring.y);
    let stiffness = select(fluid.spring.x, max(fluid.spring.x, fluid.spring.y), error > 0.0);
    let half = d * (0.5 * stiffness * error / r);
    own += half;
    addDelta(j, -half);
  }
  addDelta(i, own);
}
