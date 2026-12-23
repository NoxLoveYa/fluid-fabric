// Plain drawing of the object and the fabric, as lines or (latex) as a surface. Fluid is in surface.wgsl.

struct View {
  matrix: mat4x4f,
  // camera right, unused
  right: vec4f,
  // camera up, 0
  up: vec4f,
  // vertices around and along, 1 when both axes wrap, 0
  grid: vec4u,
}

struct Shaded {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> fabric: array<vec4f>;
@group(0) @binding(2) var<storage, read> normals: array<vec4f>;

const LIGHT = vec3f(0.35, 0.8, 0.48);

@vertex
fn objectVertex(@location(0) position: vec3f, @location(1) normal: vec3f) -> Shaded {
  let light = 0.45 + 0.55 * max(dot(normal, LIGHT), 0.0);
  return Shaded(view.matrix * vec4f(position, 1.0), vec3f(0.62, 0.6, 0.57) * light);
}

@vertex
fn latexVertex(@builtin(vertex_index) v: u32) -> Shaded {
  let n = normals[v].xyz;
  let light = 0.35 + 0.65 * abs(dot(n, LIGHT));
  return Shaded(view.matrix * vec4f(fabric[v].xyz, 1.0), vec3f(0.34, 0.11, 0.16) * light);
}

fn gridPoint(at: vec2u) -> vec3f {
  var p = at;
  if (view.grid.z == 1u) { p %= view.grid.xy; } else { p = min(p, view.grid.xy - vec2u(1u)); }
  let v = p.y * view.grid.x + p.x;
  return fabric[v].xyz + normals[v].xyz * 0.002;
}

// A thread vertex is given in grid cells, so it follows the fabric.
@vertex
fn netVertex(@location(0) uv: vec2f) -> Shaded {
  let cell = vec2u(floor(uv));
  let f = fract(uv);
  let low = mix(gridPoint(cell), gridPoint(cell + vec2u(1u, 0u)), f.x);
  let high = mix(gridPoint(cell + vec2u(0u, 1u)), gridPoint(cell + vec2u(1u, 1u)), f.x);
  return Shaded(view.matrix * vec4f(mix(low, high, f.y), 1.0), vec3f(0.06, 0.05, 0.07));
}

@fragment
fn paint(input: Shaded) -> @location(0) vec4f {
  return vec4f(input.color, 1.0);
}
