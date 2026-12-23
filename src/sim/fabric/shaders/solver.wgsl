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
// What the fluid does to each vertex: a displacement over one substep in fixed point, and the steps for which the vertex
// still counts as loaded. Filled by src/sim/coupling/.
@group(0) @binding(9) var<storage, read_write> impulse: array<atomic<i32>>;
// What is torn, and what tearing counts. Written by src/sim/fabric/tearing/.
@group(0) @binding(10) var<storage, read> fabricState: array<u32>;
@group(0) @binding(11) var<storage, read> tearCounts: array<u32>;

/** Where `tearCounts` holds the share of the guide of a pull that broken threads have taken (tearing/shaders/grid.wgsl). */
const LOSS = 12u;
/** A thread of a fresh cut has grown longer by this share when it gives way. */
const YIELD = 2.2;
/** The rungs of a ladder are this much longer than the threads were, so that the run widens, and this thin. */
const RUNG_SLACK = 1.7;
const RUNG_THIN = 0.3;

/** Above 1 the flanks of a pulled tent curve inward, as stretched fabric does. */
const CONE_POWER = 1.6;
/** Height of the cone above which the guide grows toward a hard one. */
const FIRM = 0.88;
/** Depth behind the picked point, against its normal, over which the guide of a pull fades out. */
const BEHIND = vec2f(0.02, 0.18);
/** After a release, the time in which a vertex that the object keeps from its place may pass through it. */
const FREE_FROM = 0.4;
const FREE_UNTIL = 2.5;
/** A vertex this far from its place may be lost, and is back when it is this near. */
const LOST = 0.004;
const BACK = 0.001;
/** Share of the way home that a vertex covers in one second once the fabric is taken home after a release. */
const HOMING = 6.0;
/** How long after the last touch of the fluid a vertex counts as loaded, in seconds. */
const LOADED = 0.25;
/** Share of the anchor that the rim of a tear loses, so that torn flaps hang. */
const SLACK = 0.94;
/** A free piece this far below the object has left the scene and rests. */
const GONE = -4.0;
/** A loaded vertex this far from its place is not merely sagging under the fluid. */
const SAG = 0.25;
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

// The outward normal of the rest shape at a vertex.
fn homeNormal(v: u32) -> vec3f {
  let size = vec2i(params.grid.xy);
  let at = vec2i(i32(v) % size.x, i32(v) / size.x);
  var up = at.y + 1;
  var down = at.y - 1;
  if (params.grid.z == 1u) {
    up = (up + size.y) % size.y;
    down = (down + size.y) % size.y;
  } else {
    up = min(up, size.y - 1);
    down = max(down, 0);
  }
  let du = anchor[u32(at.y * size.x + (at.x + 1) % size.x)].xyz - anchor[u32(at.y * size.x + (at.x + size.x - 1) % size.x)].xyz;
  let dv = anchor[u32(up * size.x + at.x)].xyz - anchor[u32(down * size.x + at.x)].xyz;
  let n = cross(du, dv);
  return n / max(length(n), 1e-12);
}

// From 0 to 1 while the threads of a fresh cut give way, and 1 everywhere else.
fn age(word: u32) -> f32 {
  return select(1.0, f32((word & CURL) >> 16u) / 63.0, (word & YOUNG) != 0u);
}

/** Least that a pinched vertex moves towards its place in a substep. */
const PINCH_STEP = 0.001;

/** Between two dropped rows of a ladder a vertex has no thread left and is not drawn. */
fn betweenRungs(word: u32) -> bool {
  return (word & (FREE | RUN)) == RUN && (word & 3u) == 3u;
}

// Such a vertex keeps its place between the rungs, or the gone cells around it would be drawn as long streaks. A pass of
// its own, before `integrate`, which runs only while there is a ladder: it reads `previous`, which nothing writes
// meanwhile, so the ladder comes out the same every time.
@compute @workgroup_size(64)
fn holdLadder(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount() || !betweenRungs(fabricState[v])) { return; }
  let count = vertexCount();
  var below = (v + count - params.grid.x) % count;
  var above = (v + params.grid.x) % count;
  if (params.grid.z != 1u) {
    below = select(v, v - params.grid.x, v >= params.grid.x);
    above = select(v, v + params.grid.x, v + params.grid.x < count);
  }
  let between = mix(position[v].xyz, 0.5 * (previous[below].xyz + previous[above].xyz), 0.5);
  position[v] = vec4f(between, position[v].w);
}

// Verlet step with the anchor spring and the tools. A grabbed vertex loses its mass, so the constraints cannot move it.
@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  var x = position[v].xyz;
  let home = anchor[v];
  let old = previous[v];
  // Wet fabric is pulled down harder: old.w is the added share of weight (coupling/maps/weight.wgsl).
  var shift = (x - old.xyz) * params.push.w + params.push.xyz * (1.0 + old.w);
  // The sum is a displacement over one substep; the first inner step takes it, spread as a velocity.
  let pushed = vec3i(
    atomicExchange(&impulse[4u * v], 0), atomicExchange(&impulse[4u * v + 1u], 0),
    atomicExchange(&impulse[4u * v + 2u], 0),
  );
  shift += vec3f(pushed) / (FIXED_SCALE * f32(params.counts.y));
  var loaded = max(atomicLoad(&impulse[4u * v + 3u]) - 1, 0);
  if (any(pushed != vec3i(0))) { loaded = i32(LOADED / params.compliance.w); }
  atomicStore(&impulse[4u * v + 3u], loaded);
  var next = x;
  var mass = select(0.0, 1.0, home.w != 0.0);
  let word = fabricState[v];
  let free = (word & FREE) != 0u;
  if (betweenRungs(word)) {
    previous[v] = vec4f(x, old.w);
    position[v] = vec4f(x, mass);
    return;
  }
  var loose = f32(word >> 25u) / 127.0 * age(word);
  if (free) {
    loose = 1.0;
    if (x.y < GONE) { mass = 0.0; }
  }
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
    let hold = select(1.0 - SLACK * loose, 0.0, free);
    next += (home.xyz - next) * min(params.motion.y * abs(home.w) * hold, 1.0);
    if (!free && (word & OPEN) != 0u) {
      next += homeNormal(v) * (params.tear.x * f32((word & CURL) >> 16u) / 63.0);
    }
    for (var t = 0u; t < params.counts.x; t++) {
      let tool = params.tools[t];
      if (tool.info.x == GRAB) {
        if (v == tool.info.y) {
          // vector.x is its share of the way of this frame; the second number catches up with a pick that was late.
          next = x + clampLength(tool.centre.xyz - x, max(tool.vector.x, PINCH_STEP));
          mass = 0.0;
        } else {
          let pinched = anchor[tool.info.y].xyz;
          let follow = cone(tool, v, home.xyz, pinched);
          // Only the height along the pull is guided. Sideways the threads are free to draw in, as they do on a cone.
          let pull = tool.centre.xyz - pinched;
          let axis = pull / max(length(pull), 1e-6);
          // The guide lets go where the fabric is torn, or it would hold the hole open like a wire frame.
          let guide = 1.0 - f32(tearCounts[LOSS]) / 65536.0;
          next += axis * (dot(home.xyz + pull * follow.x - next, axis) * follow.y * guide * (1.0 - loose));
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
    // A while after a release the whole fabric is taken home, where the threads cannot push it: they have other shapes
    // in which they would hold a part of it for good. Not in a tilted scene, where the fabric sags away from its place
    // and would be lifted only to sag again. Fabric that carries fluid sags for the same reason, and is left to find its
    // own shape unless it is too far out for that.
    let released = params.cloth.y;
    let upright = length(params.push.xz) <= 0.01 * abs(params.push.y);
    // Only fabric with nothing torn near it: a torn flap stays as it hangs, and a free piece falls.
    let whole = loose == 0.0 && (word & 0xff00u) == 0u;
    if (upright && whole && released > FREE_FROM && released < FREE_UNTIL && (loaded == 0 || distance(x, home.xyz) > SAG)) {
      next = x + (home.xyz - x) * (HOMING * smoothstep(FREE_FROM, FREE_FROM + 0.5, released) * params.compliance.w);
      mass = 0.0;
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
  let word = fabricState[v];
  if ((word & (1u << family)) != 0u) { return; }
  // The rungs of a ladder bear neither shear nor bending around the object.
  if ((word & RUN) != 0u && family >= 2u && family <= 4u) { return; }
  var restLength = rest[6u * v + family];
  if (restLength <= 0.0) { return; }

  var offsets = array<vec2i, 6>(
    vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(1, -1), vec2i(2, 0), vec2i(0, 2),
  );
  // A constraint that would leave an open grid has no rest length, so wrapping is safe here.
  let to = (at + offsets[family] + size) % size;
  let other = u32(to.y * size.x + to.x);
  // The threads of a torn rim draw in.
  let otherWord = fabricState[other];
  if (((word | otherWord) & OPEN) != 0u) { restLength *= 1.0 - params.tear.y * min(age(word), age(otherWord)); }
  // Around a tear the cloth draws back, so that the hole gapes.
  if (((word | otherWord) & FREE) == 0u) { restLength *= 1.0 - params.tear.z * f32(max(word >> 25u, otherWord >> 25u)) / 127.0; }
  // The threads across a fresh cut start at their length and stretch ever more, so that the slit is drawn open.
  if ((word & YOUNG) != 0u) { restLength *= 1.0 + YIELD * age(word) * age(word); }
  if ((word & RUN) != 0u) {
    if (family == 0u) { restLength *= RUNG_SLACK; }
    // Between two cells of a ladder a rung is squeezed to a bar; the gone rows beside it have no thread left to squeeze.
    if (family == 1u && (fabricState[u32(at.y * size.x + (at.x + size.x - 1) % size.x)] & RUN) != 0u) { restLength *= RUNG_THIN; }
  }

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

// Keeps the fabric at its distance from the object, with a little friction along it. After a release, a vertex whose
// way home leads into the object is hooked behind a part and would stay there for good. It passes through instead, and
// is marked with a negative anchor strength until it is home.
@compute @workgroup_size(64)
fn collide(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount() || anchor[v].w == 0.0) { return; }
  let x = position[v];
  let home = anchor[v];
  // A free piece has no place to be lost from. One that still lies on the object after a while slips through it.
  let free = (fabricState[v] & FREE) != 0u;
  if (free && (fabricState[v] >> 25u) == 127u) { return; }
  let released = select(params.cloth.y, 0.0, free);
  let field = textureSampleLevel(sdfTexture, sdfSampler, (x.xyz - params.sdf.xyz) / params.sdf.w, 0.0);
  let n = field.xyz / max(length(field.xyz), 1e-6);
  // Lost until home, or through to where the way home no longer leads into the object.
  // A loaded vertex that merely sags is kept out of the object like any other.
  let sags = atomicLoad(&impulse[4u * v + 3u]) > 0 && distance(x.xyz, home.xyz) <= SAG;
  var lost = !sags && home.w < 0.0 && released > 0.0 && released < FREE_UNTIL && distance(x.xyz, home.xyz) > BACK
    && (field.w < 0.0 || dot(home.xyz - x.xyz, n) < 0.0);
  if (!lost && field.w < params.motion.z) {
    let out = x.xyz + n * (params.motion.z - field.w);
    // Judged from outside the object: the threads press a vertex into it on every step.
    let way = home.xyz - out;
    lost = !sags && released > FREE_FROM && released < FREE_UNTIL && length(way) > LOST && dot(way, n) < -0.5 * length(way);
    if (!lost) {
      // Near the middle of a thin wall the interpolated field reads too far out, so one push can fall short.
      var end = out;
      let left = textureSampleLevel(sdfTexture, sdfSampler, (out - params.sdf.xyz) / params.sdf.w, 0.0);
      if (left.w < params.motion.z) { end += left.xyz / max(length(left.xyz), 1e-6) * (params.motion.z - left.w); }
      position[v] = vec4f(end, x.w);
      let old = previous[v];
      let shift = end - old.xyz;
      previous[v] = vec4f(old.xyz + (shift - n * dot(shift, n)) * 0.05, old.w);
    }
  }
  anchor[v].w = select(abs(home.w), -abs(home.w), lost);
}

// Keeps the velocity when the inner step changes its length, as slow motion and the iteration budget do.
@compute @workgroup_size(64)
fn rescale(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let x = position[v].xyz;
  previous[v] = vec4f(x - (x - previous[v].xyz) * params.motion.w, previous[v].w);
}

// The shape that the fabric has settled into becomes the place that it is held to and returns to.
@compute @workgroup_size(64)
fn adopt(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let x = position[v].xyz;
  anchor[v] = vec4f(x, anchor[v].w);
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
