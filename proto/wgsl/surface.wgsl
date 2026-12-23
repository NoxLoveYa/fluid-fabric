// Fluid surface impostors: an ellipsoid for every particle and a capsule for every stretched spring.
// The fragment shaders cast a ray at the shape and write the view depth, or the length of the chord.

struct View {
  matrix: mat4x4f,
  eye: vec4f,      // eye, drawing radius of a particle
  right: vec4f,    // camera right, tangent of half the horizontal angle
  up: vec4f,       // camera up, tangent of half the vertical angle
  forward: vec4f,  // viewing direction, particle spacing
  color: vec4f,    // fluid colour, transparency
  extra: vec4f,    // gloss, width and height in pixels, 0
}

struct Particle {
  pos: vec3f,
  flags: u32,
}

struct Shape {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) @interpolate(flat) a: vec4f,  // ellipsoid: centre, radius along; capsule: end, radius
  @location(2) @interpolate(flat) b: vec4f,  // ellipsoid: axis, radius across; capsule: other end, 0
}

struct Depth {
  @builtin(frag_depth) depth: f32,
  @location(0) distance: f32,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var<storage, read> axes: array<vec4f>;
@group(0) @binding(3) var<storage, read> springs: array<vec2u>;

const ALIVE = 64u;
const GENERATION_MASK = 0xff0000u;
const HIDDEN = vec4f(2.0, 2.0, 2.0, 1.0);

const CORNERS = array<vec2f, 6>(
  vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
);

@vertex
fn ellipsoidVertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) slot: u32) -> Shape {
  var out: Shape;
  let particle = particles[slot];
  if ((particle.flags & ALIVE) == 0u) {
    out.position = HIDDEN;
    return out;
  }
  let axis = axes[slot];
  let r = view.eye.w;
  let k = axis.w;
  // A rod is longer and a little thinner, a disc is flatter and a little wider.
  var across = r * max(0.85, inverseSqrt(k));
  if (k < 1.0) { across = r * 1.2; }
  let along = r * k;
  let size = max(along, across) * 1.15;
  let at = CORNERS[corner] * size;
  out.world = particle.pos + view.right.xyz * at.x + view.up.xyz * at.y - view.forward.xyz * size;
  // The quad stands in front of the shape, so it shrinks to keep its size on screen.
  let near = dot(out.world - view.eye.xyz, view.forward.xyz);
  let far = dot(particle.pos - view.eye.xyz, view.forward.xyz);
  out.world = view.eye.xyz + (particle.pos + view.right.xyz * at.x + view.up.xyz * at.y - view.eye.xyz) * (near / far);
  out.position = view.matrix * vec4f(out.world, 1.0);
  out.a = vec4f(particle.pos, along);
  out.b = vec4f(axis.xyz, across);
  return out;
}

@vertex
fn capsuleVertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) index: u32) -> Shape {
  var out: Shape;
  out.position = HIDDEN;
  let spring = springs[index];
  if (spring.x == 0u) { return out; }
  let from_ = particles[index / 8u];
  let to = particles[spring.x & 0xffffu];
  if ((from_.flags & to.flags & ALIVE) == 0u || (to.flags & GENERATION_MASK) != (spring.x & GENERATION_MASK)) { return out; }
  let spacing = view.forward.w;
  let span = to.pos - from_.pos;
  let length_ = length(span);
  // Short springs are covered by the ellipsoids.
  if (length_ < 1.3 * spacing) { return out; }
  // A string gets thinner as it is stretched.
  let r = spacing * clamp(0.75 * sqrt(1.3 * spacing / length_), 0.3, 0.6);
  let middle = 0.5 * (from_.pos + to.pos);
  let toEye = normalize(view.eye.xyz - middle);
  var u = span - toEye * dot(span, toEye);
  if (length(u) < 1e-6) { u = view.right.xyz; }
  u = normalize(u);
  let v = cross(toEye, u);
  let at = CORNERS[corner];
  let half = 0.5 * length_ + 2.0 * r;
  out.world = middle + u * (at.x * half) + v * (at.y * 1.5 * r) + toEye * (0.5 * length_ + r);
  let near = dot(out.world - view.eye.xyz, view.forward.xyz);
  let far = dot(middle - view.eye.xyz, view.forward.xyz);
  out.world = view.eye.xyz + (middle + u * (at.x * half) + v * (at.y * 1.5 * r) - view.eye.xyz) * (near / far);
  out.position = view.matrix * vec4f(out.world, 1.0);
  out.a = vec4f(from_.pos, r);
  out.b = vec4f(to.pos, 0.0);
  return out;
}

// Entry and exit of a ray with the unit sphere after the given stretch; x above y when it misses.
fn roots(a: f32, b: f32, c: f32) -> vec2f {
  let inside = b * b - a * c;
  if (inside < 0.0) { return vec2f(1.0, -1.0); }
  return (vec2f(-b) + vec2f(-1.0, 1.0) * sqrt(inside)) / a;
}

fn ellipsoidHit(input: Shape, direction: vec3f) -> vec2f {
  let axis = input.b.xyz;
  let squash = 1.0 / input.a.w - 1.0 / input.b.w;
  let o = view.eye.xyz - input.a.xyz;
  let origin = o / input.b.w + axis * (dot(axis, o) * squash);
  let ray = direction / input.b.w + axis * (dot(axis, direction) * squash);
  return roots(dot(ray, ray), dot(origin, ray), dot(origin, origin) - 1.0);
}

// The nearer and farther surface of a capsule: the cylinder between the ends and a ball at each.
fn capsuleHit(input: Shape, direction: vec3f) -> vec2f {
  let r = input.a.w;
  var hit = vec2f(1e9, -1e9);
  for (var end = 0; end < 2; end++) {
    let o = view.eye.xyz - select(input.a.xyz, input.b.xyz, end == 1);
    let t = roots(dot(direction, direction), dot(o, direction), dot(o, o) - r * r);
    if (t.x <= t.y) { hit = vec2f(min(hit.x, t.x), max(hit.y, t.y)); }
  }
  let span = input.b.xyz - input.a.xyz;
  let along = span / length(span);
  let o = view.eye.xyz - input.a.xyz;
  let op = o - along * dot(o, along);
  let dp = direction - along * dot(direction, along);
  let t = roots(dot(dp, dp), dot(op, dp), dot(op, op) - r * r);
  if (t.x <= t.y) {
    for (var k = 0; k < 2; k++) {
      let s = dot(o + direction * t[k], along);
      if (s >= 0.0 && s <= length(span)) { hit = vec2f(min(hit.x, t[k]), max(hit.y, t[k])); }
    }
  }
  return hit;
}

fn depthAt(t: f32, direction: vec3f) -> Depth {
  let point = view.eye.xyz + direction * t;
  let clip = view.matrix * vec4f(point, 1.0);
  return Depth(clip.z / clip.w, dot(point - view.eye.xyz, view.forward.xyz));
}

@fragment
fn ellipsoidDepth(input: Shape) -> Depth {
  let direction = normalize(input.world - view.eye.xyz);
  let t = ellipsoidHit(input, direction);
  if (t.x > t.y) { discard; }
  return depthAt(t.x, direction);
}

@fragment
fn capsuleDepth(input: Shape) -> Depth {
  let direction = normalize(input.world - view.eye.xyz);
  let t = capsuleHit(input, direction);
  if (t.x > t.y) { discard; }
  return depthAt(t.x, direction);
}

// Neighbouring shapes overlap, so each adds only a part of its chord.
@fragment
fn ellipsoidThickness(input: Shape) -> @location(0) f32 {
  let t = ellipsoidHit(input, normalize(input.world - view.eye.xyz));
  if (t.x > t.y) { discard; }
  return 0.35 * (t.y - t.x);
}

@fragment
fn capsuleThickness(input: Shape) -> @location(0) f32 {
  let t = capsuleHit(input, normalize(input.world - view.eye.xyz));
  if (t.x > t.y) { discard; }
  return 0.2 * (t.y - t.x);
}
