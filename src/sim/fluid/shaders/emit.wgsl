// New particles take the oldest slots. Each layer is one packed cross-section of the stream.

struct Emission {
  info: vec4u,       // first slot, number of new particles, particles per layer, fluid
  nozzle: vec4f,     // origin, speed
  direction: vec4f,  // direction of the stream, distance the newest layer has travelled
  disc: array<vec4f, 96>,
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
  // Every other particle of the cross-section runs half a layer ahead, which halves the ripple that flat
  // layers leave on the outline of the stream.
  let layer = emission.info.z;
  let offset = emission.disc[k % layer];
  let along = emission.direction.w + (f32(k / layer) + offset.w) * spacing;
  let jitter = (random3(slot ^ params.counts.z) - 0.5) * 0.1 * spacing;
  let p = emission.nozzle.xyz + emission.direction.xyz * along + offset.xyz + jitter;
  // The new generation lets the springs that pointed here notice that their partner was replaced.
  let generation = (particleFlags[slot] + GENERATION_ONE) & GENERATION_MASK;
  for (var s = 0u; s < 8u; s++) { springs[slot * 8u + s] = vec2u(0u); }
  particlePosition[slot] = vec4f(p, 1.0);
  particleVelocity[slot] = vec4f(emission.direction.xyz * emission.nozzle.w, 1.0);
  particleFlags[slot] = ALIVE | generation | emission.info.w;
}
