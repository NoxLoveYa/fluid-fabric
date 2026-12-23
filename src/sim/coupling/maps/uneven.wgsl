// Cloth does not take fluid up evenly: each deposit lands a little off its particle, by smooth noise that is fixed on
// the fabric. Fluid runs straight down the grid lines of an object, so without this a stain ends on one of them, like a
// cut, where the stream began. The CPU port is src/simCpu/coupling/maps/uneven.ts. Needs the common.wgsl of the maps.

/** Two sizes of patch: how far across one is, and how far it shifts a deposit at most, in world units. */
const PATCH = vec2f(0.24, 0.075);
const GRAIN = vec2f(0.07, 0.03);
/** A patch is this much longer in the direction of its shift than across it. So the fabric shears rather than bunches:
 * edges get full waves, and the inside of a stain stays nearly even. */
const LONG = 4.0;

// Smooth noise from -1 to 1 with `count` cells over the whole map, so that it has no seam.
fn wave(uv: vec2f, count: vec2i, salt: u32) -> f32 {
  let q = uv * vec2f(count);
  let base = vec2i(floor(q));
  let f = smoothstep(vec2f(0.0), vec2f(1.0), q - floor(q));
  var corner: array<f32, 4>;
  for (var k = 0; k < 4; k++) {
    let c = (base + vec2i(k & 1, k >> 1u)) % count;
    corner[k] = hash((u32(c.x) * 73856093u) ^ (u32(c.y) * 19349663u) ^ salt);
  }
  return 2.0 * mix(mix(corner[0], corner[1], f.x), mix(corner[2], corner[3], f.x), f.y) - 1.0;
}

fn shiftBy(uv: vec2f, world: vec2f, patchSize: vec2f, salt: u32) -> vec2f {
  let short = max(vec2i(round(world / patchSize.x)), vec2i(1));
  let long = max(vec2i(round(world / (patchSize.x * LONG))), vec2i(1));
  return patchSize.y * vec2f(wave(uv, vec2i(long.x, short.y), salt), wave(uv, vec2i(short.x, long.y), salt + 1u));
}

/** Where the fabric takes up what a particle leaves at `uv`. */
fn uneven(uv: vec2f) -> vec2f {
  let world = vec2f(maps.size.xy) * maps.world.xy;
  var off = shiftBy(uv, world, PATCH, 61u) + shiftBy(uv, world, GRAIN, 67u);
  let closed = maps.size.w == 1u;
  // Nothing is pushed over an open end.
  if (!closed) { off.y *= clamp(min(uv.y, 1.0 - uv.y) * world.y / (PATCH.y + GRAIN.y), 0.0, 1.0); }
  let moved = uv + off / world;
  return vec2f(fract(moved.x), select(moved.y, fract(moved.y), closed));
}
