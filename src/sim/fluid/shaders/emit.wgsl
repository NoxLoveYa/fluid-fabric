// New particles take the oldest slots. Each layer is one packed cross-section of the stream.

struct Emission {
  info: vec4u,       // first slot, number of new particles, particles per layer, fluid
  nozzle: vec4f,     // origin, speed
  direction: vec4f,  // direction of the stream, distance the newest layer has travelled
  disc: array<vec4f, 96>,
  drift: vec4f,      // velocity of the nozzle, distance between two layers
}

@group(0) @binding(1) var<storage, read_write> particlePosition: array<vec4f>;  // position, mass share; 0 is dead
@group(0) @binding(2) var<storage, read_write> particleVelocity: array<vec4f>;  // velocity, density over rest density
@group(0) @binding(3) var<storage, read_write> particleFlags: array<u32>;
@group(0) @binding(13) var<storage, read_write> springs: array<vec2u>;          // eight per slot
@group(0) @binding(17) var<uniform> emission: Emission;

@compute @workgroup_size(64)
fn emit(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= emission.info.y) { return; }
  let slot = (emission.info.x + k) % params.counts.w;
  let spacing = params.size.x;
  // Every particle of the cross-section runs ahead of its layer by its own share of the step, so that the
  // falling stream stretches into an even thread instead of rings.
  let layer = emission.info.z;
  let offset = emission.disc[k % layer];
  let along = emission.direction.w + (f32(k / layer) + offset.w) * emission.drift.w;
  let jitter = (random3(slot ^ params.counts.z) - 0.5) * 0.1 * spacing;
  // A particle born this far down the stream has been falling since it passed the nozzle, where the nozzle was then.
  let age = along / max(emission.nozzle.w, 0.1);
  let p = emission.nozzle.xyz - age * emission.drift.xyz + emission.direction.xyz * along
    + 0.5 * age * age * params.gravity.xyz + offset.xyz + jitter;
  // The new generation lets the springs that pointed here notice that their partner was replaced.
  let generation = (particleFlags[slot] + GENERATION_ONE) & GENERATION_MASK;
  for (var s = 0u; s < 8u; s++) { springs[slot * 8u + s] = vec2u(0u); }
  particlePosition[slot] = vec4f(p, 1.0);
  particleVelocity[slot] = vec4f(emission.direction.xyz * emission.nozzle.w + age * params.gravity.xyz, 1.0);
  particleFlags[slot] = ALIVE | generation | emission.info.w;
}
