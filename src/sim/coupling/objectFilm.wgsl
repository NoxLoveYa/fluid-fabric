// The wet trace on the object: particles that touch it leave their colour in a volume over the space of the object,
// which the object material samples at its surface. One slice of the volume dries in each tick. Needs the common.wgsl
// of the maps.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;  // of the particles; w: mass share, 0 dead
@group(0) @binding(3) var<storage, read> flags: array<u32>;
@group(0) @binding(15) var sdfTexture: texture_3d<f32>;          // gradient and distance of the object
@group(0) @binding(16) var sdfSampler: sampler;
@group(0) @binding(21) var<storage, read_write> voxels: array<atomic<u32>>;  // amount in 1/1024, then the fluid (2 bits)
@group(0) @binding(22) var film: texture_storage_3d<rgba8unorm, write>;       // premultiplied colour, amount

/** Half the side of the cube that the volume covers, as the distance field does (src/geometry/distanceField.ts). */
const HALF = 1.6;
const FULL = 1024u;
/** A particle that touches the object leaves this much in a tick, shared by the eight voxels around the spot. */
const LEAVES = 40.0;
/** The volume dries in this many slices, one in each tick. */
const SLICES = 32u;
/** Two sizes of patch: how far across one is, and how strongly it shifts a spot, in world units. */
const PATCH = vec2f(0.13, 0.15);
const GRAIN = vec2f(0.08, 0.06);
/** No spot is shifted farther than this, so that the trace stays by its stream. */
const FARTHEST = 0.15;

fn scramble(n: u32) -> u32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return (x >> 22u) ^ x;
}

// Smooth noise in space, three numbers from -1 to 1, with one cell for each whole step of `q` (not below 0).
fn noise(q: vec3f, salt: u32) -> vec3f {
  let base = vec3u(q);
  let f = smoothstep(vec3f(0.0), vec3f(1.0), fract(q));
  var sum = vec3f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let corner = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let c = base + corner;
    let weight = mix(1.0 - f, f, vec3f(corner));
    let value = unpack4x8snorm(scramble((c.x * 73856093u) ^ (c.y * 19349663u) ^ (c.z * 83492791u) ^ salt)).xyz;
    sum += value * (weight.x * weight.y * weight.z);
  }
  return sum;
}

/** The point of the surface below `p`, where the field has `found`. */
fn below(p: vec3f, found: vec4f) -> vec3f {
  return p - found.xyz / max(length(found.xyz), 1e-6) * found.w;
}

fn field(p: vec3f) -> vec4f {
  return textureSampleLevel(sdfTexture, sdfSampler, p / (2.0 * HALF) + 0.5, 0.0);
}

// The trace keeps the footprint of the stream, which ends on a straight line, like a cut. So a particle marks the
// object a little off the point below it, by noise that is fixed on the object. The CPU port is `unevenSpot` in
// src/simCpu/coupling/objectFilm.ts.
fn unevenSpot(surface: vec3f, gradient: vec3f) -> vec3f {
  let inCube = surface + HALF;
  var off = PATCH.y * noise(inCube / PATCH.x, 71u) + GRAIN.y * noise(inCube / GRAIN.x, 73u);
  let normal = gradient / max(length(gradient), 1e-6);
  off -= normal * dot(off, normal);
  off *= min(1.0, FARTHEST / max(length(off), 1e-6));
  let moved = surface + off;
  // A step to the side leaves a curved surface, by more than a voxel on a thin part.
  return below(moved, field(moved));
}

fn store(at: vec3u, amount: u32, fluid: u32) {
  let a = f32(min(amount, FULL)) / f32(FULL);
  textureStore(film, at, vec4f(maps.fluids[fluid].color.rgb * a, a));
}

@compute @workgroup_size(64)
fn trace(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= maps.counts.x) { return; }
  let p = position[i];
  if (p.w <= 0.0) { return; }
  let found = field(p.xyz);
  // The radius that a particle wets is a little more than its spacing.
  if (found.w >= maps.world.w) { return; }
  let spot = unevenSpot(below(p.xyz, found), found.xyz);
  let size = textureDimensions(film).x;
  let at = (spot / (2.0 * HALF) + 0.5) * f32(size) - 0.5;
  if (any(at < vec3f(0.0)) || any(at >= vec3f(f32(size - 1u)))) { return; }
  let fluid = flags[i] & 3u;
  // A fluid that stains little leaves a faint trace.
  let most = u32(f32(FULL) * (0.2 + 0.8 * maps.fluids[fluid].color.a));
  for (var k = 0u; k < 8u; k++) {
    let corner = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let weight = mix(1.0 - fract(at), fract(at), vec3f(corner));
    let more = u32(LEAVES * p.w * weight.x * weight.y * weight.z + 0.5);
    let voxel = vec3u(at) + corner;
    let index = (voxel.z * size + voxel.y) * size + voxel.x;
    let held = atomicLoad(&voxels[index]) >> 2u;
    if (more == 0u || held >= most) { continue; }
    let old = atomicAdd(&voxels[index], more << 2u);
    if (old == 0u) { atomicOr(&voxels[index], fluid); }
    // A voxel keeps its first fluid, so a second one does not show in its own colour until the drying pass draws it.
    store(voxel, (old >> 2u) + more, select(old & 3u, fluid, old == 0u));
  }
}

// Under the brush, over the whole volume, as fast as the film of the fabric goes (spread.wgsl).
@compute @workgroup_size(64)
fn wipe(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(film).x;
  if (id.x >= size * size * size) { return; }
  let word = atomicLoad(&voxels[id.x]);
  if (word == 0u) { return; }
  let voxel = vec3u(id.x % size, (id.x / size) % size, id.x / (size * size));
  let distance_ = wipeDistance((vec3f(voxel) + 0.5) * (2.0 * HALF / f32(size)) - HALF - maps.wipeOrigin.xyz);
  let under = 1.0 - smoothstep(0.6, 1.0, distance_ / max(maps.wipeOrigin.w, 1e-6));
  if (under <= 0.0) { return; }
  let fluid = word & 3u;
  // Rounded down, so that a trace wiped long enough is gone.
  let left = u32(f32(word >> 2u) * (1.0 - 0.25 * under));
  atomicStore(&voxels[id.x], select((left << 2u) | fluid, 0u, left == 0u));
  store(voxel, left, fluid);
}

// Runs over the voxels of one slice.
@compute @workgroup_size(64)
fn dry(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(film).x;
  let layers = (size + SLICES - 1u) / SLICES;
  let voxel = vec3u(id.x % size, (id.x / size) % size, (maps.counts.y % SLICES) * layers + id.x / (size * size));
  if (voxel.z >= size) { return; }
  let index = (voxel.z * size + voxel.y) * size + voxel.x;
  let word = atomicLoad(&voxels[index]);
  if (word == 0u) { return; }
  let fluid = word & 3u;
  let numbers = maps.fluids[fluid];
  // Water dries away; a fluid that stains stays for minutes.
  let stays = 1.0 - numbers.color.a;
  let loss = f32(FULL) * 0.5 * numbers.rates.x * stays * stays * maps.step.x * f32(SLICES);
  // Rounded by chance, so that a slow loss is not rounded to none.
  let gone = u32(loss + hash(index + maps.counts.y * 7919u));
  let amount = word >> 2u;
  let left = amount - min(gone, amount);
  atomicStore(&voxels[index], select((left << 2u) | fluid, 0u, left == 0u));
  store(voxel, left, fluid);
}
