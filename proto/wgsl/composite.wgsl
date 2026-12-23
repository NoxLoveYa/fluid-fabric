// Shades the fluid from its filtered depth and its thickness, over the image of object and fabric:
// absorption over the thickness, a refracted look-up, a reflected environment and a sharp highlight.

struct View {
  matrix: mat4x4f,
  eye: vec4f,
  right: vec4f,    // camera right, tangent of half the horizontal angle
  up: vec4f,       // camera up, tangent of half the vertical angle
  forward: vec4f,
  color: vec4f,    // fluid colour, transparency
  extra: vec4f,    // gloss, width and height in pixels, 0
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var sceneSampler: sampler;
@group(0) @binding(3) var depthTexture: texture_2d<f32>;
@group(0) @binding(4) var thicknessTexture: texture_2d<f32>;

const EMPTY = 1e5;
const LIGHT = vec3f(0.35, 0.8, 0.48);

@vertex
fn fullScreen(@builtin(vertex_index) v: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((v << 1u) & 2u), f32(v & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}

fn depthAt(at: vec2i) -> f32 {
  let size = vec2i(textureDimensions(depthTexture));
  return textureLoad(depthTexture, clamp(at, vec2i(0), size - 1), 0).r;
}

// Position in camera coordinates: right, up, away.
fn viewPosition(at: vec2i, depth: f32) -> vec3f {
  let ndc = (vec2f(at) + 0.5) / view.extra.yz * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  return vec3f(ndc.x * view.right.w, ndc.y * view.up.w, 1.0) * depth;
}

// Difference to the neighbour on whichever side is closer in depth, so edges do not bend the normal.
fn tangent(at: vec2i, here: vec3f, step: vec2i) -> vec3f {
  let a = depthAt(at + step);
  let b = depthAt(at - step);
  if (abs(a - here.z) < abs(b - here.z)) { return viewPosition(at + step, a) - here; }
  if (b < EMPTY) { return here - viewPosition(at - step, b); }
  return vec3f(vec2f(f32(step.x), f32(-step.y)) * 1e-3, 0.0);
}

// A bright sky, a warm floor and one soft window.
fn environment(d: vec3f) -> vec3f {
  let sky = mix(vec3f(0.35, 0.3, 0.27), vec3f(0.85, 0.9, 1.0), smoothstep(-0.4, 0.7, d.y));
  return sky + vec3f(1.6) * smoothstep(0.88, 0.98, dot(d, normalize(vec3f(-0.6, 0.35, 0.7))));
}

@fragment
fn compose(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  let at = vec2i(pixel.xy);
  let uv = pixel.xy / view.extra.yz;
  let behind = textureSampleLevel(scene, sceneSampler, uv, 0.0).rgb;
  let depth = depthAt(at);
  if (depth >= EMPTY) { return vec4f(behind, 1.0); }
  let here = viewPosition(at, depth);
  // Screen y runs down, so the upward tangent is the step to the row above.
  let n = normalize(cross(tangent(at, here, vec2i(0, -1)), tangent(at, here, vec2i(1, 0))));
  let normal = view.right.xyz * n.x + view.up.xyz * n.y + view.forward.xyz * n.z;
  let toEye = -normalize(view.right.xyz * here.x + view.up.xyz * here.y + view.forward.xyz * here.z);

  // A pixel with a surface holds at least one layer of particles.
  let thickness = max(textureLoad(thicknessTexture, at, 0).r, view.forward.w);
  let strength = (1.0 - view.color.w) * 110.0 + 6.0;
  let through = exp(-strength * thickness * (vec3f(1.15) - view.color.rgb));
  // How much of what is behind is hidden by the body of the fluid itself.
  let cover = 1.0 - exp(-strength * thickness * (1.0 - view.color.w));
  let bent = uv + n.xy * vec2f(-1.0, 1.0) * min(thickness, 0.06) * 0.6;
  let refracted = textureSampleLevel(scene, sceneSampler, bent, 0.0).rgb * through;
  let diffuse = view.color.rgb * (0.4 + 0.6 * max(dot(normal, LIGHT), 0.0));
  var color = mix(refracted, diffuse, cover);
  let fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(normal, toEye), 0.0), 5.0);
  color = mix(color, environment(reflect(-toEye, normal)), fresnel * view.extra.x);
  let half = normalize(LIGHT + toEye);
  color += vec3f(view.extra.x) * pow(max(dot(normal, half), 0.0), 180.0);
  return vec4f(color, 1.0);
}
