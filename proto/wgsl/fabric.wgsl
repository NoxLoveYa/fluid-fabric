// XPBD on the structured grid: one iteration per inner step, so no multiplier buffer.

struct Batch {
  family: u32,  // offsets (1,0) (0,1) (1,1) (1,-1) (2,0) (0,2)
  colour: u32,
  firstInner: u32,
  pad: u32,
}

@group(0) @binding(2) var<storage, read_write> position: array<vec4f>;  // xyz, inverse mass
@group(0) @binding(3) var<storage, read_write> previous: array<vec4f>;
@group(0) @binding(4) var<storage, read> anchor: array<vec4f>;          // place on the object, 1 when anchored
@group(0) @binding(5) var<storage, read> rest: array<f32>;
@group(0) @binding(6) var<storage, read_write> normals: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> impulse: array<atomic<i32>>;
@group(0) @binding(8) var<storage, read_write> stats: array<atomic<u32>>;
@group(0) @binding(9) var<uniform> batch: Batch;
@group(0) @binding(10) var sdfTexture: texture_3d<f32>;
@group(0) @binding(11) var sdfSampler: sampler;
@group(0) @binding(12) var<storage, read_write> cells: array<atomic<u32>>;
@group(0) @binding(13) var<storage, read_write> sorted: array<u32>;

fn vertexCount() -> u32 {
  return sim.grid.x * sim.grid.y;
}

// Verlet step with the reaction of the fluid, the anchor spring and the grab.
@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  var x = position[v].xyz;
  let w = position[v].w;
  let home = anchor[v];
  var shift = (x - previous[v].xyz) * sim.cloth.y;
  shift.y -= sim.time.z * sim.time.y * sim.time.y;
  if (batch.firstInner == 1u) {
    // The sum is a displacement over one substep; spread it over the inner steps as a velocity.
    let sum = vec3f(
      f32(atomicExchange(&impulse[4u * v], 0)),
      f32(atomicExchange(&impulse[4u * v + 1u], 0)),
      f32(atomicExchange(&impulse[4u * v + 2u], 0)),
    ) / IMPULSE_SCALE;
    shift += sum / f32(sim.counts.y);
  }
  var next = x;
  if (w > 0.0) {
    next = x + clampLength(shift, sim.cloth.x);
    if (home.w > 0.5) { next += (home.xyz - next) * sim.cloth.z; }
    let d = distance(home.xyz, tick.grab.xyz);
    if (d < tick.grab.w) {
      next = mix(next, home.xyz + tick.grabOffset.xyz, min(1.0, 2.0 * (1.0 - d / tick.grab.w)));
    }
  }
  if (isBad(next)) {
    atomicAdd(&stats[1], 1u);
    x = home.xyz;
    next = home.xyz;
  }
  previous[v] = vec4f(x, w);
  position[v] = vec4f(next, w);
}

// One of the 12 batches: the constraints of one family whose vertices do not overlap.
@compute @workgroup_size(64)
fn solve(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let size = sim.grid.xy;
  let at = vec2u(v % size.x, v / size.x);
  let family = batch.family;
  var colour = at.x & 1u;
  if (family == 1u) { colour = at.y & 1u; }
  if (family == 4u) { colour = (at.x >> 1u) & 1u; }
  if (family == 5u) { colour = (at.y >> 1u) & 1u; }
  if (colour != batch.colour) { return; }
  let restLength = rest[6u * v + family];
  if (restLength <= 0.0) { return; }

  var offsets = array<vec2i, 6>(
    vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(1, -1), vec2i(2, 0), vec2i(0, 2),
  );
  // A constraint that would leave an open grid has no rest length, so wrapping is safe here.
  let to = vec2u((vec2i(at) + offsets[family] + vec2i(size)) % vec2i(size));
  let other = to.y * size.x + to.x;

  var alpha = sim.compliance.x;
  if (family == 2u || family == 3u) { alpha = sim.compliance.y; }
  if (family >= 4u) { alpha = sim.compliance.z; }

  let a = position[v];
  let b = position[other];
  let weight = a.w + b.w;
  let d = a.xyz - b.xyz;
  let l = length(d);
  if (weight == 0.0 || l < 1e-7) { return; }
  let correction = d * ((restLength - l) / (l * (weight + alpha)));
  position[v] = vec4f(a.xyz + correction * a.w, a.w);
  position[other] = vec4f(b.xyz - correction * b.w, b.w);
}

// Keeps the fabric at its offset from the object, with a little friction along it.
@compute @workgroup_size(64)
fn collide(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let x = position[v];
  if (x.w == 0.0) { return; }
  let field = textureSampleLevel(sdfTexture, sdfSampler, (x.xyz - sim.sdf.xyz) / sim.sdf.w, 0.0);
  if (field.w >= sim.cloth.w) { return; }
  let n = field.xyz / max(length(field.xyz), 1e-6);
  let out = x.xyz + n * (sim.cloth.w - field.w);
  position[v] = vec4f(out, x.w);
  let shift = out - previous[v].xyz;
  previous[v] = vec4f(previous[v].xyz + (shift - n * dot(shift, n)) * 0.05, x.w);
}

@compute @workgroup_size(64)
fn computeNormals(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let size = sim.grid.xy;
  let at = vec2u(v % size.x, v / size.x);
  var low = (at + size - vec2u(1u)) % size;
  var high = (at + vec2u(1u)) % size;
  if (sim.grid.z == 0u) {
    low = max(at, vec2u(1u)) - vec2u(1u);
    high = min(at + vec2u(1u), size - vec2u(1u));
  }
  let du = position[at.y * size.x + high.x].xyz - position[at.y * size.x + low.x].xyz;
  let dv = position[high.y * size.x + at.x].xyz - position[low.y * size.x + at.x].xyz;
  let n = cross(du, dv);
  normals[v] = vec4f(n / max(length(n), 1e-12), 0.0);
}

fn cellOf(v: u32) -> u32 {
  return fabricHash(vec3i(floor(position[v].xyz / sim.trayMin.w)));
}

@compute @workgroup_size(64)
fn hashCount(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= vertexCount()) { return; }
  atomicAdd(&cells[cellOf(id.x)], 1u);
}

// After the scan the table holds cell starts; afterwards it holds cell ends.
@compute @workgroup_size(64)
fn hashScatter(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= vertexCount()) { return; }
  let at = atomicAdd(&cells[cellOf(id.x)], 1u);
  sorted[at] = id.x;
}
