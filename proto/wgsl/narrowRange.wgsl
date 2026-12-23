// One direction of the narrow-range filter. A sample far in front of the centre is left out together
// with its mirror, so that a nearer strand is never blended in; a sample far behind counts as lying just
// behind the centre, so that edges round off without bleeding into what is behind.

struct Filter {
  radius: f32,         // particle radius in world units
  pixelsPerUnit: f32,  // at distance 1
  empty: f32,          // depth of pixels without fluid
  fine: f32,           // 1: sample every pixel, which removes the pattern of the wide passes
  step: vec2i,
}

@group(0) @binding(0) var<uniform> options: Filter;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var target_: texture_storage_2d<r32float, write>;

// Samples to either side. A wider kernel, as in a close view, is first sampled every few pixels.
const WIDEST = 32;

@compute @workgroup_size(8, 8)
fn filterDepth(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(source));
  let at = vec2i(id.xy);
  if (any(at >= size)) { return; }
  let centre = textureLoad(source, at, 0).r;
  if (centre >= options.empty) {
    textureStore(target_, at, vec4f(centre));
    return;
  }
  // The kernel covers about two particle radii on screen.
  let sigma = max(1.0, options.radius * options.pixelsPerUnit / centre);
  let stride = select(i32(ceil(2.0 * sigma / f32(WIDEST))), 1, options.fine > 0.0);
  let reach = min(WIDEST, i32(ceil(2.0 * sigma)) / stride);
  let range = 4.0 * options.radius;
  var sum = centre;
  var total = 1.0;
  for (var k = 1; k <= reach; k++) {
    let a = textureLoad(source, clamp(at + options.step * (k * stride), vec2i(0), size - 1), 0).r;
    let b = textureLoad(source, clamp(at - options.step * (k * stride), vec2i(0), size - 1), 0).r;
    if (a >= options.empty || b >= options.empty || a < centre - range || b < centre - range) { continue; }
    let w = exp(-f32(k * k * stride * stride) / (2.0 * sigma * sigma));
    let behind = centre + options.radius;
    sum += w * (select(a, behind, a > centre + range) + select(b, behind, b > centre + range));
    total += 2.0 * w;
  }
  textureStore(target_, at, vec4f(sum / total));
}
