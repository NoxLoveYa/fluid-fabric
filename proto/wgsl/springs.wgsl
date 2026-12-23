// Breakable springs with plastic flow (Clavet et al. 2005). A particle owns up to eight springs, kept by
// slot, so they outlive the sorting. A pair has one owner: the particle in the lower slot.

@group(0) @binding(2) var<storage, read_write> springs: array<vec2u>;  // partner | generation, rest length
@group(0) @binding(3) var<storage, read> predicted: array<Particle>;    // sorted
@group(0) @binding(4) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(5) var<storage, read> slotSorted: array<u32>;
@group(0) @binding(6) var<storage, read> neighbours: array<u32>;
@group(0) @binding(7) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(8) var<storage, read_write> delta: array<atomic<i32>>;  // fixed point, four per particle

// Sorted index of the partner of a spring, or NONE when it has died or its slot was taken again.
fn partnerIndex(spring: vec2u) -> u32 {
  if (spring.x == 0u) { return NONE; }
  let slot = spring.x & 0xffffu;
  let j = slotSorted[slot];
  if (j >= cellEnd[PARTICLE_CELLS - 1u] || sortedSlot[j] != slot) { return NONE; }
  if ((predicted[j].flags & GENERATION_MASK) != (spring.x & GENERATION_MASK)) { return NONE; }
  return j;
}

// Two particles on different sides of the fabric never hold on to each other.
fn apart(a: u32, b: u32) -> bool {
  let x = a & SIDE_MASK;
  let y = b & SIDE_MASK;
  return x != 0u && y != 0u && x != y;
}

// Once per substep: drop dead and overstretched springs, let rest lengths flow, and fill the free places.
@compute @workgroup_size(64)
fn updateSprings(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i];
  let h = sim.size.y;
  var kept = array<vec2u, 8>();
  var count = 0u;
  for (var k = 0u; k < 8u; k++) {
    let spring = springs[slot * 8u + k];
    let j = partnerIndex(spring);
    if (j == NONE || apart(p.flags, predicted[j].flags)) { continue; }
    let r = distance(p.pos, predicted[j].pos);
    var rest = bitcast<f32>(spring.y);
    if (r > sim.spring.z * rest) { continue; }
    // The rest length stays within the kernel radius, so a spring breaks by stretch alone.
    rest = min(rest + (r - rest) * sim.spring.y, h);
    kept[count] = vec2u(spring.x, bitcast<u32>(rest));
    count++;
  }
  let stride = sim.counts.x;
  for (var n = 1u; n <= neighbours[i] && count < 8u; n++) {
    let j = neighbours[n * stride + i];
    let other = sortedSlot[j];
    if (other <= slot || apart(p.flags, predicted[j].flags)) { continue; }
    let r = distance(p.pos, predicted[j].pos);
    if (r > 1.5 * sim.size.x || r < 0.3 * sim.size.x) { continue; }
    let name = other | (predicted[j].flags & GENERATION_MASK) | SPRING_USED;
    var known = false;
    for (var k = 0u; k < count; k++) { known = known || kept[k].x == name; }
    if (known) { continue; }
    kept[count] = vec2u(name, bitcast<u32>(r));
    count++;
  }
  for (var k = 0u; k < 8u; k++) { springs[slot * 8u + k] = kept[k]; }
}

fn addDelta(i: u32, value: vec3f) {
  let fixed = vec3i(round(value * IMPULSE_SCALE));
  atomicAdd(&delta[4u * i], fixed.x);
  atomicAdd(&delta[4u * i + 1u], fixed.y);
  atomicAdd(&delta[4u * i + 2u], fixed.z);
}

// After the density correction of an iteration: each spring moves both ends half of its correction.
@compute @workgroup_size(64)
fn solveSprings(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let p = predicted[i].pos;
  var own = vec3f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let spring = springs[slot * 8u + k];
    let j = partnerIndex(spring);
    if (j == NONE) { continue; }
    let d = predicted[j].pos - p;
    let r = length(d);
    if (r < 1e-7) { continue; }
    let half = d * (0.5 * sim.spring.x * (r - bitcast<f32>(spring.y)) / r);
    own += half;
    addDelta(j, -half);
  }
  addDelta(i, own);
}
