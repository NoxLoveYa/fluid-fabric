// Contact with the object: the position correction of an iteration, and afterwards the velocity from the movement
// with friction and adhesion. Contact with the fabric (part S4) goes after each of the two.

@group(0) @binding(2) var<storage, read> particleVelocity: array<vec4f>;      // by slot: before this substep
@group(0) @binding(4) var<storage, read> sortedPosition: array<vec4f>;        // start of the substep, mass share
@group(0) @binding(5) var<storage, read_write> predicted: array<Particle>;    // in cell order
@group(0) @binding(6) var<storage, read_write> sortedVelocity: array<vec4f>;  // velocity, mass share
@group(0) @binding(7) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(12) var<storage, read> delta: array<vec4i>;
@group(0) @binding(15) var sdfTexture: texture_3d<f32>;
@group(0) @binding(16) var sdfSampler: sampler;

// A particle that a fast impact throws off keeps this share of its mass.
const SPECK_MASS = 0.2;
const SPLASH_SPEED = 1.6;

// Gradient of the distance to the object, and the distance.
fn field(p: vec3f) -> vec4f {
  return textureSampleLevel(sdfTexture, sdfSampler, (p - params.sdf.xyz) / params.sdf.w, 0.0);
}

fn normalOf(f: vec4f) -> vec3f {
  return f.xyz / max(length(f.xyz), 1e-6);
}

// The density and spring corrections, then out of the object.
@compute @workgroup_size(64)
fn applyContact(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let particle = predicted[i];
  var x = particle.pos + clampLength(vec3f(delta[i].xyz) / FIXED_SCALE, 0.5 * params.size.x);
  var flags = particle.flags;
  let f = field(x);
  let radius = params.size.z;
  if (f.w < radius + 0.25 * params.size.x) {
    flags |= ON_OBJECT;
    let n = normalOf(f);
    x += n * max(radius - f.w, 0.0);
    // Static friction of an elastic fluid: velocity friction alone lets its springs drag it along.
    let hold = params.fluids[flags & FLUID_MASK].thread.z;
    if (hold > 0.0 && (flags & SPLATTER) == 0u) {
      let slid = x - sortedPosition[i].xyz;
      x -= (slid - n * dot(slid, n)) * hold;
    }
  }
  predicted[i] = Particle(x, flags);
}

@compute @workgroup_size(64)
fn computeVelocity(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  var particle = predicted[i];
  let dt = params.solve.x;
  var mass = sortedPosition[i].w;
  var v = clampLength((particle.pos - sortedPosition[i].xyz) / dt, params.solve.y);
  let fluid = params.fluids[particle.flags & FLUID_MASK];
  let f = field(particle.pos);
  let n = normalOf(f);
  var flags = particle.flags & ~ADHERES;
  if (f.w < params.size.z + params.gravity.w) {
    flags |= ADHERES;
    if ((particle.flags & ON_OBJECT) != 0u) { v -= (v - n * dot(v, n)) * fluid.flow.w; }
    let grip = select(0.0, fluid.lump.x, (particle.flags & TOUCHED_FABRIC) != 0u);
    v -= n * ((fluid.flow.z + grip) * dt);
  }
  // Judged where the particle ended up: the fabric may have pushed it away from the object again.
  if ((particle.flags & ON_OBJECT) != 0u && f.w < params.size.z + 0.25 * params.size.x) { flags |= REACHED_OBJECT; }
  // A fast hit throws a few specks back off the surface.
  let slot = sortedSlot[i];
  let into = -dot(particleVelocity[slot].xyz, n);
  if ((particle.flags & (ON_OBJECT | SPLATTER)) == ON_OBJECT && into > SPLASH_SPEED) {
    let random = random3(slot ^ params.counts.z);
    if (random.x < fluid.extra.w) {
      let across = normalize(cross(n, random3(slot + params.counts.z) - 0.5) + vec3f(1e-6));
      v = (n * (0.25 + 0.25 * random.y) + across * (0.3 + 0.5 * random.z)) * into;
      flags |= SPLATTER;
      mass *= SPECK_MASS;
    }
  }
  predicted[i].flags = flags;
  sortedVelocity[i] = vec4f(v, mass);
}
