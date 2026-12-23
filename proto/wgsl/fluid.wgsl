// Emission, prediction, the particle grid, the density constraint (PBF), viscosity and cohesion.

struct Velocity {
  v: vec3f,
  density: f32,  // over rest density
}

// Slots keep their place for the life of a particle. The sorted buffers are rebuilt every substep.
@group(0) @binding(2) var<storage, read_write> slotPosition: array<Particle>;
@group(0) @binding(3) var<storage, read_write> slotVelocity: array<Velocity>;
@group(0) @binding(4) var<storage, read_write> slotNearest: array<u32>;
@group(0) @binding(5) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(7) var<storage, read_write> predicted: array<Particle>;
@group(0) @binding(8) var<storage, read_write> start: array<Particle>;  // flags: nearest fabric vertex
@group(0) @binding(9) var<storage, read_write> sortedSlot: array<u32>;
@group(0) @binding(10) var<storage, read_write> neighbours: array<u32>;
@group(0) @binding(11) var<storage, read_write> lambda: array<f32>;
@group(0) @binding(12) var<storage, read_write> delta: array<vec4i>;  // fixed point; the springs add to it
@group(0) @binding(13) var<storage, read> sortedVelocity: array<Particle>;  // pos is the velocity
@group(0) @binding(14) var<storage, read_write> stats: array<atomic<u32>>;
@group(0) @binding(15) var<storage, read_write> springs: array<vec2u>;  // eight per slot
@group(0) @binding(16) var<storage, read_write> slotSorted: array<u32>;  // sorted index of each slot

// The count and up to 64 indices of each particle, stored row by row over all particles, so that
// threads that run together read memory that lies together.
const NEIGHBOUR_ROWS = 65u;
// Spiky gradient over the poly6 weight that is 1 at distance 0: 45 * 64 / 315.
const GRADIENT = 9.142857;

fn jitter(number: u32) -> vec3f {
  var x = vec3u(number, number + 0x9e3779b9u, number + 0x3c6ef372u) * 747796405u + 2891336453u;
  x = ((x >> ((x >> vec3u(28u)) + vec3u(4u))) ^ x) * 277803737u;
  return vec3f((x >> vec3u(22u)) ^ x) / 4294967295.0 - 0.5;
}

// New particles take the oldest slots. Each layer is one packed cross-section of the stream.
@compute @workgroup_size(64)
fn emit(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= tick.emit.y) { return; }
  let slot = (tick.emit.x + k) % sim.counts.x;
  // Every other particle of the cross-section runs half a layer ahead, which halves the ripple that flat
  // layers leave on the outline of the stream.
  let offset = tick.disc[k % tick.emit.z].xyz;
  let ahead = 0.5 * f32((i32(floor(offset.x / sim.size.x)) + i32(floor(offset.z / sim.size.x))) & 1);
  let along = tick.direction.w + (f32(k / tick.emit.z) + ahead) * sim.size.x;
  let p = tick.nozzle.xyz + tick.direction.xyz * along + offset + jitter(slot) * 0.1 * sim.size.x;
  // The new generation lets the springs that pointed here notice that their partner was replaced.
  let generation = (slotPosition[slot].flags + GENERATION_ONE) & GENERATION_MASK;
  for (var s = 0u; s < 8u; s++) { springs[slot * 8u + s] = vec2u(0u); }
  slotPosition[slot] = Particle(p, ALIVE | generation);
  slotVelocity[slot] = Velocity(tick.direction.xyz * tick.nozzle.w, 1.0);
  slotNearest[slot] = NONE;
}

fn isAlive(i: u32) -> bool {
  return i < tick.slots.x && (slotPosition[i].flags & ALIVE) != 0u;
}

// Gravity and the speed limit. Removes particles that left the scene or hold a bad number.
@compute @workgroup_size(64)
fn predict(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (!isAlive(i)) { return; }
  let p = slotPosition[i].pos;
  var v = slotVelocity[i].v;
  v.y -= sim.time.z * sim.time.x;
  v = clampLength(v, sim.time.w / sim.time.x);
  if (isBad(p) || isBad(v)) {
    atomicAdd(&stats[0], 1u);
    slotPosition[i] = Particle(vec3f(0.0), slotPosition[i].flags & GENERATION_MASK);
    return;
  }
  if (p.y < sim.trayMax.w) {
    slotPosition[i].flags &= ~ALIVE;
    return;
  }
  slotVelocity[i].v = v;
}

fn predictedPosition(i: u32) -> vec3f {
  return slotPosition[i].pos + slotVelocity[i].v * sim.time.x;
}

fn cellOf(p: vec3f) -> vec3i {
  return vec3i(floor(p / sim.size.y));
}

@compute @workgroup_size(64)
fn countParticles(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (!isAlive(i)) { return; }
  atomicAdd(&cellCount[particleHash(cellOf(predictedPosition(i)))], 1u);
}

// After the scan the table holds cell starts; afterwards it holds cell ends.
@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (!isAlive(i)) { return; }
  let x = predictedPosition(i);
  let at = atomicAdd(&cellCount[particleHash(cellOf(x))], 1u);
  predicted[at] = Particle(x, slotPosition[i].flags);
  start[at] = Particle(slotPosition[i].pos, slotNearest[i]);
  sortedSlot[at] = i;
  slotSorted[i] = at;
}

fn liveCount() -> u32 {
  return cellEnd[PARTICLE_CELLS - 1u];
}

@compute @workgroup_size(64)
fn findNeighbours(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = predicted[i].pos;
  let home = cellOf(p);
  let reach = sim.size.y * sim.size.y;
  let stride = sim.counts.x;
  var count = 0u;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let cell = particleHash(home + vec3i(x, y, z));
        var j = 0u;
        if (cell > 0u) { j = cellEnd[cell - 1u]; }
        let end = cellEnd[cell];
        for (; j < end && count < NEIGHBOUR_ROWS - 1u; j++) {
          let d = predicted[j].pos - p;
          if (j != i && dot(d, d) < reach) {
            count++;
            neighbours[count * stride + i] = j;
          }
        }
      }
    }
  }
  neighbours[i] = count;
}

// Only compression is corrected; cohesion holds the fluid together.
@compute @workgroup_size(64)
fn computeLambda(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = predicted[i].pos;
  let h = sim.size.y;
  let stride = sim.counts.x;
  var density = 1.0;
  var own = vec3f(0.0);
  var others = 0.0;
  for (var k = 1u; k <= neighbours[i]; k++) {
    let d = p - predicted[neighbours[k * stride + i]].pos;
    let r = length(d);
    if (r >= h) { continue; }
    let q = r / h;
    let a = 1.0 - q * q;
    density += a * a * a;
    if (r > 1e-7) {
      let g = d * (GRADIENT / h * (1.0 - q) * (1.0 - q) / r);
      own += g;
      others += dot(g, g);
    }
  }
  let rho = sim.solve.x;
  let c = max(density / rho - 1.0, 0.0);
  lambda[i] = -c / ((dot(own, own) + others) / (rho * rho) + sim.solve.y);
}

@compute @workgroup_size(64)
fn computeDelta(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = predicted[i].pos;
  let h = sim.size.y;
  let stride = sim.counts.x;
  var sum = vec3f(0.0);
  for (var k = 1u; k <= neighbours[i]; k++) {
    let j = neighbours[k * stride + i];
    let d = p - predicted[j].pos;
    let r = length(d);
    if (r >= h) { continue; }
    let q = r / h;
    var direction = vec3f(0.0, select(-1.0, 1.0, i > j), 0.0);  // particles in one place part vertically
    if (r > 1e-7) { direction = d / r; }
    sum -= direction * ((lambda[i] + lambda[j]) * GRADIENT / h * (1.0 - q) * (1.0 - q));
  }
  delta[i] = vec4i(vec3i(round(clampLength(sum / sim.solve.x, 0.5 * sim.size.x) * IMPULSE_SCALE)), 0);
}

// XSPH viscosity and Akinci cohesion on the new velocities, then back to the slots.
@compute @workgroup_size(64)
fn finalize(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let particle = predicted[i];
  let h = sim.size.y;
  let stride = sim.counts.x;
  var v = sortedVelocity[i].pos;
  var density = 1.0;
  var blend = vec3f(0.0);
  var pull = vec3f(0.0);
  for (var k = 1u; k <= neighbours[i]; k++) {
    let j = neighbours[k * stride + i];
    let d = particle.pos - predicted[j].pos;
    let r = length(d);
    if (r >= h || r < 1e-7) { continue; }
    let q = r / h;
    let a = 1.0 - q * q;
    let w = a * a * a;
    density += w;
    blend += (sortedVelocity[j].pos - v) * w;
    let s = (1.0 - q) * q;
    var cohesion = 64.0 * s * s * s;
    if (q <= 0.5) { cohesion = 2.0 * cohesion - 1.0; }
    pull -= d * (cohesion / r);
  }
  let slot = sortedSlot[i];
  // At a surface the contact and density corrections may turn and stop a particle freely, but add only
  // so much speed, so that a drag does not fling it. The slot still holds the velocity before them.
  // Fluid in the air is left alone, so that jelly keeps its bounce.
  if ((particle.flags & (NEAR_FABRIC | ON_OBJECT)) != 0u) {
    // Adhesion is a force, not a correction: a particle at rest may still reach its speed of one substep.
    v = clampLength(v, max(length(slotVelocity[slot].v) + sim.spring.w, sim.material.z * sim.time.x));
  }
  v += blend * (sim.material.x / density) + clampLength(pull * sim.material.y, 2.0 * sim.material.y) * sim.time.x;
  var moved = particle;
  // Fluid that leaves the scene is gone: below it, or beyond the sides of the distance field cube. A fast
  // drag throws drops that far; they keep their last position, so that a test can count them.
  if (moved.pos.y < sim.trayMax.w || any(abs(moved.pos.xz) > vec2f(-sim.sdf.x))) { moved.flags &= ~ALIVE; }
  slotPosition[slot] = moved;
  slotVelocity[slot] = Velocity(v, density / sim.solve.x);
  slotNearest[slot] = sortedVelocity[i].flags;
}
