// The wobble of a firm fluid (jelly). Once per substep, a follower of each particle goes after it on a lightly damped
// spring, so it lags when the lump is moved and swings past when it stops. Only what is drawn takes the lag, once per
// frame: the solver never sees it, so it cannot tear or blow up a lump. A held poke moves what the follower goes after,
// which dents the lump and springs it back.

@group(0) @binding(5) var<storage, read> predicted: array<Particle>;       // in cell order
@group(0) @binding(7) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(13) var<storage, read> springs: array<vec2u>;
// Two per slot: the follower and 1 when it runs, and its velocity.
@group(0) @binding(28) var<storage, read_write> follower: array<vec4f>;
@group(0) @binding(15) var sdfTexture: texture_3d<f32>;
@group(0) @binding(16) var sdfSampler: sampler;
@group(0) @binding(22) var<storage, read_write> outPosition: array<vec4f>;  // centre, radius
// How far the follower may get from its particle beyond the dent, in particle spacings.
const FARTHEST = 3.0;
// A lump wobbles on its base: what lies on the object takes this share of the lag, and all of it this far above.
const BASE_SHARE = 0.25;
const FREE_HEIGHT = 0.045;

// Where the poke pushes what is at `x`: along the ray under the finger, and outwards around it, as a soft body that is
// pressed gives way to the sides.
fn dent(x: vec3f) -> vec3f {
  let radius = params.pokeOrigin.w;
  if (radius <= 0.0) { return vec3f(0.0); }
  let ray = params.pokeDirection.xyz;
  let away = x - params.pokeOrigin.xyz;
  let along = dot(away, ray);
  let reach = params.pokeDirection.w;
  if (along > reach || along < reach - 0.3) { return vec3f(0.0); }
  let across = away - ray * along;
  let far = length(across) / radius;
  if (far >= 1.5) { return vec3f(0.0); }
  let depth = params.poke.x * exp(-2.0 * far * far);
  return ray * depth + across * (params.poke.x * 2.2 * exp(-1.5 * far * far) / radius);
}

@compute @workgroup_size(64)
fn jiggle(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let particle = predicted[i];
  let fluid = params.fluids[particle.flags & FLUID_MASK];
  if (fluid.thread.w <= 0.0) { return; }
  let slot = sortedSlot[i];
  let at = 2u * slot;
  // What is joined to nothing does not wobble: the falling stream, and a slot that was just taken again.
  if (springs[slot * 8u].x == 0u) {
    follower[at] = vec4f(particle.pos, 0.0);
    return;
  }
  let target_ = particle.pos + dent(particle.pos);
  var y = follower[at].xyz;
  var v = follower[at + 1u].xyz;
  if (follower[at].w == 0.0) {
    y = target_;
    v = vec3f(0.0);
  }
  let dt = params.solve.x;
  v = (v + (target_ - y) * (fluid.lump.y * dt)) / (1.0 + fluid.lump.z * dt);
  y += v * dt;
  y = particle.pos + clampLength(y - particle.pos, FARTHEST * params.size.x + length(target_ - particle.pos));
  follower[at] = vec4f(y, 1.0);
  follower[at + 1u] = vec4f(v, 0.0);
}

fn field(p: vec3f) -> vec4f {
  return textureSampleLevel(sdfTexture, sdfSampler, (p - params.sdf.xyz) / params.sdf.w, 0.0);
}

// After output.wgsl has written the particles: those that wobble are drawn off their place by the lag of their
// follower, and never in the object.
@compute @workgroup_size(64)
fn drawWobble(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let particle = predicted[i];
  let fluid = params.fluids[particle.flags & FLUID_MASK];
  let at = 2u * sortedSlot[i];
  if (fluid.thread.w <= 0.0 || follower[at].w == 0.0) { return; }
  let radius = params.size.z;
  let height = field(particle.pos).w - radius;
  let share = fluid.lump.w * mix(BASE_SHARE, 1.0, smoothstep(0.0, FREE_HEIGHT, height));
  var x = particle.pos + (follower[at].xyz - particle.pos) * share;
  let f = field(x);
  if (f.w < radius) { x += f.xyz / max(length(f.xyz), 1e-6) * (radius - f.w); }
  outPosition[i] = vec4f(x, outPosition[i].w);
}