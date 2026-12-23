// XPBD on the structured grid: one iteration per inner step, so no multiplier buffer.

struct Batch {
  family: u32,  // offsets (1,0) (0,1) (1,1) (1,-1) (2,0) (0,2)
  colour: u32,
}

@group(0) @binding(1) var<storage, read_write> position: array<vec4f>;  // xyz, inverse mass
@group(0) @binding(2) var<storage, read_write> previous: array<vec4f>;  // xyz, wet mass
@group(0) @binding(3) var<storage, read_write> anchor: array<vec4f>;    // rest place, anchor strength (0 on a hem)
@group(0) @binding(4) var<storage, read> rest: array<f32>;
@group(0) @binding(5) var<storage, read_write> bad: atomic<u32>;
@group(0) @binding(6) var<uniform> batch: Batch;
@group(0) @binding(7) var sdfTexture: texture_3d<f32>;
@group(0) @binding(8) var sdfSampler: sampler;

/** How many times stronger than usual the anchor of a fully slack vertex is, less one. */
const SLACK_ANCHOR = 5.0;

/** Above 1 the flanks of a pulled tent curve inward, as stretched fabric does. */
const CONE_POWER = 1.6;
/** Height of the cone above which the guide grows toward a hard one. */
const FIRM = 0.88;
/** Depth behind the picked point, against its normal, over which the guide of a pull fades out. */
const BEHIND = vec2f(0.02, 0.18);
// The cone that a pull is guided into: how far vertex v follows the pinched one, and how firmly. 1 at the pinched
// vertex and 0 at the reach, with a rounded tip. Threads alone would give a needle, as any membrane under a point load.
fn cone(tool: Tool, v: u32, home: vec3f, pinched: vec3f) -> vec2f {
  let reach = tool.centre.w;
  let tip = tool.surface.w;
  let height = 1.0 - (length(vec2f(distance(home, pinched), tip)) - tip) / (length(vec2f(reach, tip)) - tip);
  if (height <= 0.0) { return vec2f(0.0); }
  // Another strand of the object may be near in space but is far along the cloth, and does not follow.
  var rows = abs(i32(v / params.grid.x) - i32(tool.info.y / params.grid.x));
  if (params.grid.z == 1u) { rows = min(rows, i32(params.grid.y) - rows); }
  let near = 1.0 - smoothstep(1.0, 1.6, f32(rows) * params.cloth.x / reach);
  // Fabric on the far side of the object, behind the picked point, would be taken into it.
  let front = 1.0 - smoothstep(BEHIND.x, BEHIND.y, dot(pinched - home, tool.surface.xyz));
  // The vertices next to the pinched one follow almost as it does, so that it does not stick out of the tip.
  let firm = mix(params.cloth.z, 1.0, smoothstep(FIRM, 1.0, height));
  return vec2f(pow(height, CONE_POWER), firm * tool.vector.w * near * front * smoothstep(0.0, 0.5, height));
}

// Verlet step with the anchor spring and the tools. A grabbed vertex loses its mass, so the constraints cannot move it.
@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  var x = position[v].xyz;
  let home = anchor[v];
  let old = previous[v];
  var shift = (x - old.xyz) * params.push.w + params.push.xyz;
  var next = x;
  var mass = select(0.0, 1.0, home.w > 0.0);
  if (mass > 0.0) {
    let dt = params.compliance.w;
    for (var t = 0u; t < params.counts.x; t++) {
      let tool = params.tools[t];
      if (tool.info.x != BLOW) { continue; }
      let away = x - tool.centre.xyz;
      let along = dot(away, tool.vector.xyz);
      if (along <= 0.0) { continue; }
      let width = tool.centre.w + 0.1 * along;
      let across = length(away - tool.vector.xyz * along) / width;
      shift += tool.vector.xyz * (tool.vector.w * exp(-across * across) * dt * dt);
    }
    next = x + clampLength(shift, params.motion.x);
    next += (home.xyz - next) * min(params.motion.y * home.w, 1.0);
    for (var t = 0u; t < params.counts.x; t++) {
      let tool = params.tools[t];
      if (tool.info.x == GRAB) {
        if (v == tool.info.y) {
          next = tool.centre.xyz;
          mass = 0.0;
        } else {
          let pinched = anchor[tool.info.y].xyz;
          let follow = cone(tool, v, home.xyz, pinched);
          // Only the height along the pull is guided. Sideways the threads are free to draw in, as they do on a cone.
          let pull = tool.centre.xyz - pinched;
          let axis = pull / max(length(pull), 1e-6);
          next += axis * (dot(home.xyz + pull * follow.x - next, axis) * follow.y);
        }
      } else if (tool.info.x == POKE) {
        let away = next - tool.centre.xyz;
        let l = length(away);
        if (l < tool.centre.w && distance(home.xyz, tool.centre.xyz) < 2.0 * tool.centre.w) {
          let out = select(tool.vector.xyz, away / max(l, 1e-6), l > 1e-6);
          next = tool.centre.xyz + out * tool.centre.w;
        }
      }
    }
    // Tools move the fabric no faster than it may move by itself.
    next = x + clampLength(next - x, params.motion.x);
  }
  if (isBad(next)) {
    atomicAdd(&bad, 1u);
    x = home.xyz;
    next = home.xyz;
  }
  previous[v] = vec4f(x, old.w);
  position[v] = vec4f(next, mass);
}

// One of the 12 batches: the constraints of one family whose vertices do not overlap.
@compute @workgroup_size(64)
fn solve(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let size = vec2i(params.grid.xy);
  let at = vec2i(i32(v) % size.x, i32(v) / size.x);
  let family = batch.family;
  var colour = at.x & 1;
  if (family == 1u) { colour = at.y & 1; }
  if (family == 4u) { colour = (at.x >> 1u) & 1; }
  if (family == 5u) { colour = (at.y >> 1u) & 1; }
  if (u32(colour) != batch.colour) { return; }
  let restLength = rest[6u * v + family];
  if (restLength <= 0.0) { return; }

  var offsets = array<vec2i, 6>(
    vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(1, -1), vec2i(2, 0), vec2i(0, 2),
  );
  // A constraint that would leave an open grid has no rest length, so wrapping is safe here.
  let to = (at + offsets[family] + size) % size;
  let other = u32(to.y * size.x + to.x);

  var alpha = params.compliance.x;
  if (family == 2u || family == 3u) { alpha = params.compliance.y; }
  if (family >= 4u) { alpha = params.compliance.z; }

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

// Keeps the fabric at its distance from the object, with a little friction along it.
@compute @workgroup_size(64)
fn collide(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount() || anchor[v].w == 0.0) { return; }
  let x = position[v];
  let field = textureSampleLevel(sdfTexture, sdfSampler, (x.xyz - params.sdf.xyz) / params.sdf.w, 0.0);
  if (field.w >= params.motion.z) { return; }
  let n = field.xyz / max(length(field.xyz), 1e-6);
  let out = x.xyz + n * (params.motion.z - field.w);
  position[v] = vec4f(out, x.w);
  let old = previous[v];
  let shift = out - old.xyz;
  previous[v] = vec4f(old.xyz + (shift - n * dot(shift, n)) * 0.05, old.w);
}

// Keeps the velocity when the inner step changes its length, as slow motion and the iteration budget do.
@compute @workgroup_size(64)
fn rescale(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let x = position[v].xyz;
  previous[v] = vec4f(x - (x - previous[v].xyz) * params.motion.w, previous[v].w);
}

// Length over rest length of the threads from vertex `at`, averaged over the two sides of one direction.
fn tension(at: vec2i, family: u32, step: vec2i) -> f32 {
  let size = vec2i(params.grid.xy);
  let x = position[at.y * size.x + at.x].xyz;
  var sum = 0.0;
  var count = 0.0;
  for (var side = -1; side <= 1; side += 2) {
    let other = (at + step * side + size) % size;
    let lower = select(at, other, side < 0);
    let restLength = rest[6u * u32(lower.y * size.x + lower.x) + family];
    if (restLength > 0.0) {
      sum += distance(x, position[other.y * size.x + other.x].xyz) / restLength;
      count += 1.0;
    }
  }
  return sum / max(count, 1.0);
}

// The shape that the fabric has settled into becomes the place that it is held to and returns to. Where it settled
// without tension, the threads do not hold it there, so its anchor is stronger.
@compute @workgroup_size(64)
fn adopt(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let x = position[v].xyz;
  var share = anchor[v].w;
  if (share > 0.0) {
    let width = i32(params.grid.x);
    let at = vec2i(i32(v) % width, i32(v) / width);
    let least = min(tension(at, 0u, vec2i(1, 0)), tension(at, 1u, vec2i(0, 1)));
    share = 1.0 + SLACK_ANCHOR * (1.0 - smoothstep(1.0, 1.06, least));
  }
  anchor[v] = vec4f(x, share);
  previous[v] = vec4f(x, 0.0);
}

@compute @workgroup_size(64)
fn restore(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let home = anchor[v].xyz;
  position[v] = vec4f(home, position[v].w);
  previous[v] = vec4f(home, 0.0);
}
