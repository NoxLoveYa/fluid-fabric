// Fills the render vertices, which repeat the seam, from the simulation vertices.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;
@group(0) @binding(2) var<storage, read> rest: array<f32>;
@group(0) @binding(3) var<storage, read_write> outPosition: array<vec4f>;  // xyz, area over rest area
@group(0) @binding(4) var<storage, read_write> outNormal: array<vec4f>;    // normal, damage
@group(0) @binding(5) var<storage, read_write> outTangent: array<vec4f>;   // tangent along +u, curl
@group(0) @binding(6) var<storage, read_write> outStrain: array<vec4f>;    // u, v, shear angle, 0
@group(0) @binding(7) var<storage, read> fabricState: array<u32>;
@group(0) @binding(8) var cellMap: texture_storage_2d<rgba8unorm, write>;  // alive, damage

const HAIRLINE = 0.25;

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

fn broken(i: i32, j: i32, family: u32) -> bool {
  return (fabricState[index(i, j)] & (1u << family)) != 0u;
}

// Current and rest area of the cell whose lowest corner is (i, j); nothing for a dead one.
fn cellArea(i: i32, j: i32) -> vec2f {
  if ((fabricState[index(i, j)] & DEAD) != 0u) { return vec2f(0.0); }
  let a = at(i, j);
  let diagonal = at(i + 1, j + 1) - a;
  let now = 0.5 * (length(cross(at(i + 1, j) - a, diagonal)) + length(cross(diagonal, at(i, j + 1) - a)));
  let d = restOf(i, j, 2u);
  let before = heron(restOf(i, j, 0u), restOf(i + 1, j, 1u), d) + heron(restOf(i, j + 1, 0u), restOf(i, j, 1u), d);
  return vec2f(now, before);
}

// A dead cell between a free piece and what stays is stretched as far as the piece has fallen.
fn bridge(i: i32, j: i32) -> bool {
  if (params.grid.z != 1u && (j < 0 || j >= i32(params.grid.w))) { return false; }
  let word = fabricState[index(i, j)];
  let others = (fabricState[index(i + 1, j)] ^ word) | (fabricState[index(i, j + 1)] ^ word) | (fabricState[index(i + 1, j + 1)] ^ word);
  return (word & DEAD) != 0u && (others & FREE) != 0u;
}

// The renderer draws a ragged fringe some way into a dead neighbour of a live cell. Beside a bridge that fringe would
// be a long streak, so cellMap calls the live cell there gone too, and the fringe stays inside it.
fn besideBridge(i: i32, j: i32) -> bool {
  let open = fabricState[index(i, j)] | fabricState[index(i + 1, j)] | fabricState[index(i, j + 1)] | fabricState[index(i + 1, j + 1)];
  if ((open & OPEN) == 0u) { return false; }
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      if (bridge(i + x, j + y)) { return true; }
    }
  }
  return false;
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
  // Across a broken thread lies the other side of a hole, which says nothing about the shape here.
  let east = !broken(i, j, 0u);
  let west = !broken(i - 1, j, 0u);
  let north = !broken(i, j, 1u) && (closed || j < last);
  let south = !broken(i, j - 1, 1u) && (closed || j > 0);
  let du = at(i + i32(east), j) - at(i - i32(west), j);
  let dv = at(i, j + i32(north)) - at(i, j - i32(south));
  let n = cross(du, dv);
  // A vertex with both threads of a direction gone takes the normal of its rest side.
  let normal = select(n / max(length(n), 1e-12), vec3f(0.0, 0.0, 1.0), length(n) < 1e-12);
  let t = du - normal * dot(normal, du);

  var along = vec2f(0.0);
  var sides = vec2f(0.0);
  if (east) {
    along.x += distance(at(i + 1, j), x) / restOf(i, j, 0u);
    sides.x += 1.0;
  }
  if (west) {
    along.x += distance(x, at(i - 1, j)) / restOf(i - 1, j, 0u);
    sides.x += 1.0;
  }
  if (north) {
    along.y += distance(at(i, j + 1), x) / restOf(i, j, 1u);
    sides.y += 1.0;
  }
  if (south) {
    along.y += distance(x, at(i, j - 1)) / restOf(i, j - 1, 1u);
    sides.y += 1.0;
  }

  var area = vec2f(0.0);
  for (var y = -1; y <= 0; y++) {
    if (!closed && (j + y < 0 || j + y >= last)) { continue; }
    area += cellArea(i - 1, j + y) + cellArea(i, j + y);
  }

  let cosine = dot(du, dv) / max(length(du) * length(dv), 1e-12);
  let word = fabricState[index(i, j)];
  let damage = f32((word >> 8u) & 255u) / 255.0;
  outPosition[id.x] = vec4f(x, select(1.0, area.x / max(area.y, 1e-12), area.y > 0.0));
  outNormal[id.x] = vec4f(normal, damage);
  let age = f32((word & CURL) >> 16u) / 63.0;
  outTangent[id.x] = vec4f(t / max(length(t), 1e-12), age);
  outStrain[id.x] = vec4f(select(vec2f(1.0), along / max(sides, vec2f(1.0)), sides > vec2f(0.0)), asin(clamp(cosine, -1.0, 1.0)), 0.0);
  if (i < i32(params.grid.x) && j < last) {
    var alive = select(1.0, 0.0, (word & DEAD) != 0u || besideBridge(i, j));
    // A fresh cut is a hairline: the renderer draws less of a gone cell that is not quite gone.
    if ((word & (DEAD | YOUNG)) == (DEAD | YOUNG)) { alive = HAIRLINE * max(0.0, 1.0 - 2.0 * age); }
    textureStore(cellMap, vec2i(i, j), vec4f(alive, damage, 0.0, 1.0));
  }
}
