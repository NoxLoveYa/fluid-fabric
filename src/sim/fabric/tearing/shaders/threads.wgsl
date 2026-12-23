// The loose threads hang: one invocation per thread, once per tick, and it writes what the renderer draws. A thread is
// a chain from its rim vertex. Each piece keeps its length, because each point is put at that length from the one
// before it. Needs grid.wgsl, and the layout of a thread in threadSpawn.wgsl.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> threads: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> outA: array<vec4f>;  // one end of a piece, radius
@group(0) @binding(9) var<storage, read_write> outB: array<vec4f>;  // the other end, opacity
@group(0) @binding(10) var sdfTexture: texture_3d<f32>;
@group(0) @binding(11) var sdfSampler: sampler;

const POINTS = 8u;
/** A thread lies on the fabric, which rests at 0.012 from the object. */
const CLEAR = 0.0145;
/** Share of its move that a point keeps from one tick to the next. */
const DRAG = 0.95;
/** Ticks in which a new thread comes out of the weave to its length. */
const UNRAVEL = 30.0;
/** How firmly the root of a thread holds the direction that it sprouted in; the tip does not. */
const SPRING = 0.22;
/** The end of a thick cord is much stiffer than yarn. */
const CORD_SPRING = 0.75;
/** How far behind the torn edge a cord begins, in cells: the net frays, and is not drawn up to the edge itself. */
const TUCK = 2.3;
/** Cells that a cord has to go on into the cloth. */
const HOLD = 3;
/** Where a hidden thread is drawn: out of every view. */
const NOWHERE = vec4f(0.0, -10000.0, 0.0, 0.0);

fn pushOut(p: vec3f) -> vec3f {
  let field = textureSampleLevel(sdfTexture, sdfSampler, (p - params.sdf.xyz) / params.sdf.w, 0.0);
  if (field.w >= CLEAR) { return p; }
  return p + field.xyz / max(length(field.xyz), 1e-6) * (CLEAR - field.w);
}

/** The point at `span` from `end`, towards `p`. */
fn atSpan(p: vec3f, end: vec3f, span: f32) -> vec3f {
  let d = p - end;
  return end + d / max(length(d), 1e-9) * span;
}

/**
 * The step along the cord through a place on an edge that leads one cell into the cloth, `toCloth` along the other axis. A
 * cord runs along a diagonal of the pattern, where the sum or the difference of both places is a whole number.
 */
fn cordStep(place: vec2f, axis: u32, toCloth: f32) -> vec2f {
  let at = place * rule.cords;
  let off = abs(fract(vec2f(at.x + at.y, at.x - at.y) + 0.5) - 0.5);
  let run = vec2f(1.0, select(1.0, -1.0, off.x < off.y)) / rule.cords;
  return run * toCloth / select(run.y, run.x, axis == 1u);
}

/** Whether the cord goes on in the cloth. In a narrow strip too little of it is left to be drawn, and its end would float. */
fn cordHolds(place: vec2f, step_: vec2f) -> bool {
  for (var k = 0; k < HOLD; k++) {
    if (isDead(vec2i(floor(place + step_ * (f32(k) + 0.5))))) { return false; }
  }
  return true;
}

/** The cloth at a place on the grid, between its vertices. */
fn clothAt(place: vec2f, otherwise: vec3f) -> vec3f {
  let at = vec2i(floor(place));
  let part = fract(place);
  let corners = vec4i(vertexAt(at), vertexAt(at + vec2i(1, 0)), vertexAt(at + vec2i(0, 1)), vertexAt(at + vec2i(1, 1)));
  if (any(corners < vec4i(0))) { return otherwise; }
  return mix(mix(position[corners.x].xyz, position[corners.y].xyz, part.x), mix(position[corners.z].xyz, position[corners.w].xyz, part.x), part.y);
}

@compute @workgroup_size(64)
fn hang(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= min(atomicLoad(&counts[THREADS]), rule.maxThreads)) { return; }
  let base = n * 2u * POINTS;
  let before = base + POINTS;
  let v = u32(threads[base].w);
  let code = threads[before].w;
  let axis = u32(code / 2.0);
  let share = code - f32(2u * axis);
  let at = placeOf(v);
  var root = position[v].xyz;
  var hangs = onRim(at);
  // Only a net has cords; on another fabric those of a net that was torn before are put away.
  if (code > 0.0 && rule.cords.x <= 0.0) {
    hangs = false;
  } else if (code > 0.0) {
    let next = vertexAt(at + edgeStep(axis));
    root = mix(root, position[max(next, 0)].xyz, share);
    let high = isDead(besideEdge(at, axis, 1));
    let place = vec2f(at) + share * vec2f(edgeStep(axis));
    let inward = cordStep(place, axis, select(1.0, -1.0, high));
    hangs = next >= 0 && isDead(besideEdge(at, axis, -1)) != high && cordHolds(place, inward);
    root = clothAt(place + inward * TUCK, root);
  }
  let sprout = vec3f(threads[before + 1u].w, threads[before + 2u].w, threads[before + 3u].w);
  let out = n * (POINTS - 1u);
  // Not on a rim any more: the rip grew over it, or an undo mended it. It waits at its root.
  if (!hangs) {
    for (var k = 0u; k < POINTS; k++) {
      threads[base + k] = vec4f(root, threads[base + k].w);
      threads[before + k] = vec4f(root, threads[before + k].w);
    }
    for (var k = 0u; k < POINTS - 1u; k++) {
      outA[out + k] = NOWHERE;
      outB[out + k] = NOWHERE;
    }
    return;
  }
  let age = threads[base + 2u].w;
  let span = threads[base + 1u].w * min(1.0, (age + 1.0) / UNRAVEL);
  let radius = threads[base + 3u].w;
  let drag = pow(DRAG, rule.timeScale);
  var points: array<vec3f, 8>;
  points[0] = root;
  for (var k = 1u; k < POINTS; k++) {
    let x = threads[base + k].xyz;
    var next = x + (x - threads[before + k].xyz) * (drag * rule.fall.w) + rule.fall.xyz;
    // Yarn that leaves a weave stands off a little before it falls, and is kinked.
    let mine = 997u * u32(code * 64.0) + k;
    let kink = vec3f(hash(v, 20u + mine), hash(v, 40u + mine), hash(v, 60u + mine)) - 0.5;
    let stiff = select(SPRING, CORD_SPRING, code > 0.0) * pow(1.0 - f32(k) / f32(POINTS), 2.0) * rule.timeScale;
    next = mix(next, points[k - 1u] + normalize(sprout + kink * select(0.7, 0.45, code > 0.0)) * span, stiff);
    if (isBad(next)) { next = points[k - 1u]; }
    points[k] = atSpan(next, points[k - 1u], span);
  }
  // Out of the object, and to length again; twice, because the one undoes a little of the other.
  for (var pass_ = 0u; pass_ < 2u; pass_++) {
    for (var k = 1u; k < POINTS; k++) {
      points[k] = atSpan(pushOut(points[k]), points[k - 1u], span);
    }
  }
  for (var k = 0u; k < POINTS; k++) {
    let old = threads[base + k];
    // A point that the object pushed loses its way along it too.
    let kept = select(old.xyz, mix(old.xyz, points[k], 0.6), length(pushOut(points[k]) - points[k]) > 0.0);
    threads[before + k] = vec4f(kept, threads[before + k].w);
    threads[base + k] = vec4f(points[k], old.w);
  }
  threads[base + 2u].w = min(age + 1.0, 1000.0);
  for (var k = 0u; k < POINTS - 1u; k++) {
    // Thinner towards the free end. Yarn is fainter in its last pieces, and a cord ends as a whole.
    outA[out + k] = vec4f(points[k], radius * (1.0 - 0.08 * f32(k)));
    outB[out + k] = vec4f(points[k + 1u], select(min(1.0, 1.6 - 0.14 * f32(k)), 1.0, code > 0.0));
  }
}
