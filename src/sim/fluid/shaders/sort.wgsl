// Gravity, air and the eraser, then the counting sort of the particles into cells of one kernel radius.

@group(0) @binding(1) var<storage, read_write> particlePosition: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> particleVelocity: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> particleFlags: array<u32>;
@group(0) @binding(4) var<storage, read_write> sortedPosition: array<vec4f>;  // start of the substep, mass share
@group(0) @binding(5) var<storage, read_write> predicted: array<Particle>;    // in cell order
@group(0) @binding(7) var<storage, read_write> sortedSlot: array<u32>;
@group(0) @binding(8) var<storage, read_write> slotSorted: array<u32>;        // sorted index of each slot
@group(0) @binding(9) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(14) var<storage, read_write> bad: array<atomic<u32>>;

fn isAlive(i: u32) -> bool {
  return i < params.counts.x && particlePosition[i].w > 0.0;
}

// Also removes particles that left the scene, were wiped, or hold a bad number.
@compute @workgroup_size(64)
fn predict(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (!isAlive(i)) { return; }
  let p = particlePosition[i].xyz;
  let dt = params.solve.x;
  var v = particleVelocity[i].xyz;
  if (isBad(p) || isBad(v)) {
    atomicAdd(&bad[0], 1u);
    particlePosition[i] = vec4f(0.0);
    return;
  }
  // Below the scene, or beyond the sides of the distance field cube, there is no puddle.
  var gone = p.y < GONE_BELOW || any(abs(p.xz) > vec2f(-params.sdf.x));
  if (params.wipeOrigin.w > 0.0) {
    let away = p - params.wipeOrigin.xyz;
    let along = clamp(dot(away, params.wipeDirection.xyz), 0.0, params.wipeDirection.w);
    gone = gone || distance(away, params.wipeDirection.xyz * along) < params.wipeOrigin.w;
  }
  if (gone) {
    particlePosition[i].w = 0.0;
    return;
  }
  v += params.gravity.xyz * dt;
  if (params.blowDirection.w > 0.0) {
    let away = p - params.blowOrigin.xyz;
    let along = dot(away, params.blowDirection.xyz);
    if (along > 0.0) {
      let across = length(away - params.blowDirection.xyz * along) / (params.blowOrigin.w + 0.1 * along);
      v += params.blowDirection.xyz * (params.blowDirection.w * exp(-across * across) * dt);
    }
  }
  particleVelocity[i] = vec4f(clampLength(v, params.solve.y), particleVelocity[i].w);
}

fn predictedPosition(i: u32) -> vec3f {
  return particlePosition[i].xyz + particleVelocity[i].xyz * params.solve.x;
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
  predicted[at] = Particle(x, particleFlags[i] & KEPT_MASK);
  sortedPosition[at] = particlePosition[i];
  sortedSlot[at] = i;
  slotSorted[i] = at;
}
