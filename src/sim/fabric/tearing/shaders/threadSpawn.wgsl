// A new loose thread at a rim vertex, for `derive`. Needs grid.wgsl.
//
// A thread is 16 vec4: eight points, then the eight places they were at one tick before. The fourth numbers hold the
// rest of it: of the points the root vertex, the length of one piece, the age in ticks and the radius; of the places
// before, where on the grid the root lies and the direction that the thread sprouts in.
//
// The root is the vertex, or a place on one of its two forward edges: 2 * (0 along u, 1 along v) + share of the edge.

@group(0) @binding(7) var<storage, read_write> threads: array<vec4f>;

const POINTS = 8u;

fn addThread(v: u32, code: f32, root: vec3f, way: vec3f, chance: u32) {
  if (hash(v, chance) >= rule.threadShare) { return; }
  let random = vec3f(hash(v, chance + 1u), hash(v, chance + 2u), hash(v, chance + 3u)) * 2.0 - 1.0;
  // A cord carries on the way that it ran; loose yarn goes anywhere.
  let spread = select(0.9, 0.35, rule.cords.x > 0.0);
  let sprout = normalize(way / max(length(way), 1e-6) + random * spread + outward(placeOf(v)) * 0.4);
  // Most are short.
  let length_ = mix(rule.threadLength.x, rule.threadLength.y, pow(hash(v, chance + 4u), 1.7));
  let slot = (atomicAdd(&counts[THREADS], 1u) % rule.maxThreads) * 2u * POINTS;
  let extra = array<f32, 4>(
    f32(v), length_ / f32(POINTS - 1u), 0.0, rule.threadRadius * (0.75 + 0.5 * hash(v, chance + 5u)));
  let held = array<f32, 4>(code, sprout.x, sprout.y, sprout.z);
  for (var k = 0u; k < POINTS; k++) {
    threads[slot + k] = vec4f(root, select(0.0, extra[k % 4u], k < 4u));
    threads[slot + POINTS + k] = vec4f(root, select(0.0, held[k % 4u], k < 4u));
  }
}

/** Where the threads hang from the vertex: into the hole, towards the far corners of the gone cells. */
fn hangYarn(v: u32) {
  let at = placeOf(v);
  let root = position[v].xyz;
  var into = vec3f(0.0);
  for (var y = -1; y <= 0; y++) {
    for (var x = -1; x <= 0; x++) {
      if (!isDead(at + vec2i(x, y))) { continue; }
      let far = vertexAt(at + vec2i(2 * x + 1, 2 * y + 1));
      if (far >= 0) { into += position[far].xyz - root; }
    }
  }
  addThread(v, 0.0, root, into, 911u);
}

/**
 * A net shows single cords, at known places of the pattern: along both diagonals, through the corners of a
 * repeat. A thread belongs where one of them meets the torn edge, and carries it on into the hole.
 */
fn hangCords(v: u32) {
  let at = placeOf(v);
  for (var axis = 0u; axis < 2u; axis++) {
    let next = vertexAt(at + edgeStep(axis));
    if (next < 0) { continue; }
    // One side of the edge is gone and the other is not.
    let low = isDead(besideEdge(at, axis, -1));
    let high = isDead(besideEdge(at, axis, 1));
    if (low == high || !hasCell(besideEdge(at, axis, -1).y) || !hasCell(besideEdge(at, axis, 1).y)) { continue; }
    let toHole = select(-1.0, 1.0, high);
    let tail = vec2f(at) * rule.cords;
    let head = vec2f(at + edgeStep(axis)) * rule.cords;
    for (var family = 0u; family < 2u; family++) {
      let slope = select(1.0, -1.0, family == 1u);
      let s = tail.x + slope * tail.y;
      let e = head.x + slope * head.y;
      // The cord crosses the edge where the sum passes a whole number.
      if (floor(s) == floor(e)) { continue; }
      let share = clamp((floor(max(s, e)) - s) / (e - s), 0.0, 0.99);
      let root = mix(position[v].xyz, position[next].xyz, share);
      // The cord in grid steps, towards the hole.
      var run = vec2f(1.0, -slope) / rule.cords;
      let across = select(run.y, run.x, axis == 1u);
      run *= sign(across) * toHole;
      let u = vertexAt(at + vec2i(1, 0));
      let w = vertexAt(at + vec2i(0, 1));
      if (u < 0 || w < 0) { continue; }
      let way = run.x * (position[u].xyz - position[v].xyz) + run.y * (position[w].xyz - position[v].xyz);
      addThread(v, f32(2u * axis) + share, root, way, 911u + 16u * (2u * axis + family + 1u));
    }
  }
}

fn spawnThread(v: u32) {
  // Not from the rungs of a ladder.
  if (rule.maxThreads == 0u || (atomicLoad(&state[v]) & RUN) != 0u) { return; }
  if (rule.cords.x > 0.0) {
    hangCords(v);
  } else {
    hangYarn(v);
  }
}
