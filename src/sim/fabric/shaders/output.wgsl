// Fills the render vertices, which repeat the seam, from the simulation vertices.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(2) var<storage, read> rest: array<f32>;
@group(0) @binding(3) var<storage, read_write> outPosition: array<vec4f>;  // xyz, area over rest area
@group(0) @binding(4) var<storage, read_write> outNormal: array<vec4f>;    // normal, damage
@group(0) @binding(5) var<storage, read_write> outTangent: array<vec4f>;   // tangent along +u, curl
@group(0) @binding(6) var<storage, read_write> outStrain: array<vec4f>;    // u, v, shear angle, 0

fn index(i: i32, j: i32) -> u32 {
  let size = vec2i(params.grid.xy);
  let row = select(clamp(j, 0, size.y - 1), (j + size.y) % size.y, params.grid.z == 1u);
  return u32(row * size.x + (i + size.x) % size.x);
}

fn at(i: i32, j: i32) -> vec3f {
  return position[index(i, j)].xyz;
}

fn restOf(i: i32, j: i32, family: u32) -> f32 {
  return rest[6u * index(i, j) + family];
}

// Area of a triangle from its sides.
fn heron(a: f32, b: f32, c: f32) -> f32 {
  let s = 0.5 * (a + b + c);
  return sqrt(max(s * (s - a) * (s - b) * (s - c), 0.0));
}

// Current and rest area of the cell whose lowest corner is (i, j).
fn cellArea(i: i32, j: i32) -> vec2f {
  let a = at(i, j);
  let diagonal = at(i + 1, j + 1) - a;
  let now = 0.5 * (length(cross(at(i + 1, j) - a, diagonal)) + length(cross(diagonal, at(i, j + 1) - a)));
  let d = restOf(i, j, 2u);
  let before = heron(restOf(i, j, 0u), restOf(i + 1, j, 1u), d) + heron(restOf(i, j + 1, 0u), restOf(i, j, 1u), d);
  return vec2f(now, before);
}

@compute @workgroup_size(64)
fn renderVertices(@builtin(global_invocation_id) id: vec3u) {
  let columns = params.grid.x + 1u;
  if (id.x >= columns * (params.grid.w + 1u)) { return; }
  let i = i32(id.x % columns);
  let j = i32(id.x / columns);
  let closed = params.grid.z == 1u;
  let last = i32(params.grid.w);
  let x = at(i, j);
  let du = at(i + 1, j) - at(i - 1, j);
  let dv = at(i, j + 1) - at(i, j - 1);
  let n = cross(du, dv);
  let normal = n / max(length(n), 1e-12);
  let t = du - normal * dot(normal, du);

  var along = vec2f(0.0);
  var sides = vec2f(0.0);
  along.x = distance(at(i + 1, j), x) / restOf(i, j, 0u) + distance(x, at(i - 1, j)) / restOf(i - 1, j, 0u);
  sides.x = 2.0;
  if (closed || j < last) {
    along.y += distance(at(i, j + 1), x) / restOf(i, j, 1u);
    sides.y += 1.0;
  }
  if (closed || j > 0) {
    along.y += distance(x, at(i, j - 1)) / restOf(i, j - 1, 1u);
    sides.y += 1.0;
  }

  var area = vec2f(0.0);
  for (var y = -1; y <= 0; y++) {
    if (!closed && (j + y < 0 || j + y >= last)) { continue; }
    area += cellArea(i - 1, j + y) + cellArea(i, j + y);
  }

  let cosine = dot(du, dv) / max(length(du) * length(dv), 1e-12);
  outPosition[id.x] = vec4f(x, area.x / max(area.y, 1e-12));
  outNormal[id.x] = vec4f(normal, 0.0);
  outTangent[id.x] = vec4f(t / max(length(t), 1e-12), 0.0);
  outStrain[id.x] = vec4f(along / sides, asin(clamp(cosine, -1.0, 1.0)), 0.0);
}
