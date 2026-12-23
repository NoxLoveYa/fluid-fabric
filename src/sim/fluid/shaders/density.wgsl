// Neighbour lists and the density constraint (PBF). The particles of all fluids take part alike.

@group(0) @binding(5) var<storage, read> predicted: array<Particle>;  // in cell order
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read_write> neighbours: array<u32>;
@group(0) @binding(11) var<storage, read_write> lambda: array<f32>;
@group(0) @binding(12) var<storage, read_write> delta: array<vec4i>;  // fixed point; the springs add to it

// Spiky gradient over the poly6 weight that is 1 at distance 0: 45 * 64 / 315.
const GRADIENT = 9.142857;
// Particles closer than this share of the spacing push apart. The density constraint cannot do it in a thin stream,
// whose particles have too few neighbours to count as dense, and cohesion would squeeze the stream to a hair.
const CLOSEST = 0.85;

fn liveCount() -> u32 {
  return cellEnd[PARTICLE_CELLS - 1u];
}

@compute @workgroup_size(64)
fn findNeighbours(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = predicted[i].pos;
  let home = cellOf(p);
  let reach = params.size.y * params.size.y;
  let stride = params.counts.y;
  var count = 0u;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let cell = particleHash(home + vec3i(x, y, z));
        var j = 0u;
        if (cell > 0u) { j = cellEnd[cell - 1u]; }
        let end = cellEnd[cell];
        for (; j < end && count < NEIGHBOUR_ROWS - 1u; j++) {
          let d = predicted[j].pos - p;
          if (j != i && dot(d, d) < reach) {
            count++;
            neighbours[count * stride + i] = j;
          }
        }
      }
    }
  }
  neighbours[i] = count;
}

// Only compression is corrected; cohesion holds the fluid together.
@compute @workgroup_size(64)
fn computeLambda(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = predicted[i].pos;
  let h = params.size.y;
  let stride = params.counts.y;
  var density = 1.0;
  var own = vec3f(0.0);
  var others = 0.0;
  for (var k = 1u; k <= neighbours[i]; k++) {
    let d = p - predicted[neighbours[k * stride + i]].pos;
    let r = length(d);
    if (r >= h) { continue; }
    let q = r / h;
    let a = 1.0 - q * q;
    density += a * a * a;
    if (r > 1e-7) {
      let g = d * (GRADIENT / h * (1.0 - q) * (1.0 - q) / r);
      own += g;
      others += dot(g, g);
    }
  }
  let rho = params.size.w;
  let c = max(density / rho - 1.0, 0.0);
  lambda[i] = -c / ((dot(own, own) + others) / (rho * rho) + params.solve.z);
}

@compute @workgroup_size(64)
fn computeDelta(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = predicted[i].pos;
  let h = params.size.y;
  let stride = params.counts.y;
  let closest = CLOSEST * params.size.x;
  var sum = vec3f(0.0);
  var part = vec3f(0.0);
  var close = 0.0;
  for (var k = 1u; k <= neighbours[i]; k++) {
    let j = neighbours[k * stride + i];
    let d = p - predicted[j].pos;
    let r = length(d);
    if (r >= h) { continue; }
    let q = r / h;
    var direction = vec3f(0.0, select(-1.0, 1.0, i > j), 0.0);  // particles in one place part vertically
    if (r > 1e-7) { direction = d / r; }
    sum -= direction * ((lambda[i] + lambda[j]) * GRADIENT / h * (1.0 - q) * (1.0 - q));
    if (r < closest) {
      part += direction * (0.5 * (closest - r));
      close += 1.0;
    }
  }
  let correction = sum / params.size.w + part / max(close, 1.0);
  delta[i] = vec4i(vec3i(round(clampLength(correction, 0.5 * params.size.x) * FIXED_SCALE)), 0);
}
