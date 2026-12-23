// The nearest point of the fabric: two triangles to a cell, and a walk over the grid from a vertex that is near.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;

struct Hit {
  cell: u32,
  local: vec2f,
  point: vec3f,
  dist2: f32,
}

// The three corners and weights of the triangle that holds a point of a cell.
struct Triangle {
  vertices: vec3u,
  weights: vec3f,
}

fn cellAt(cell: u32) -> vec2i {
  return vec2i(i32(cell) % cellsAround().x, i32(cell) / cellsAround().x);
}

fn triangleAt(cell: u32, local: vec2f) -> Triangle {
  let at = cellAt(cell);
  let a = vertexAt(at);
  let c = vertexAt(at + vec2i(1, 1));
  if (local.y <= local.x) {
    let b = vertexAt(at + vec2i(1, 0));
    return Triangle(vec3u(a, b, c), vec3f(1.0 - local.x, local.x - local.y, local.y));
  }
  let d = vertexAt(at + vec2i(0, 1));
  return Triangle(vec3u(a, c, d), vec3f(1.0 - local.y, local.x, local.y - local.x));
}

fn pointOf(t: Triangle) -> vec3f {
  return position[t.vertices.x].xyz * t.weights.x + position[t.vertices.y].xyz * t.weights.y
    + position[t.vertices.z].xyz * t.weights.z;
}

// Barycentric coordinates of the closest point of a triangle (Ericson, Real-Time Collision Detection 5.1.5).
fn closestBary(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
  let ab = b - a;
  let ac = c - a;
  let ap = p - a;
  let d1 = dot(ab, ap);
  let d2 = dot(ac, ap);
  if (d1 <= 0.0 && d2 <= 0.0) { return vec3f(1.0, 0.0, 0.0); }
  let bp = p - b;
  let d3 = dot(ab, bp);
  let d4 = dot(ac, bp);
  if (d3 >= 0.0 && d4 <= d3) { return vec3f(0.0, 1.0, 0.0); }
  let vc = d1 * d4 - d3 * d2;
  if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
    let v = d1 / (d1 - d3);
    return vec3f(1.0 - v, v, 0.0);
  }
  let cp = p - c;
  let d5 = dot(ab, cp);
  let d6 = dot(ac, cp);
  if (d6 >= 0.0 && d5 <= d6) { return vec3f(0.0, 0.0, 1.0); }
  let vb = d5 * d2 - d1 * d6;
  if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
    let w = d2 / (d2 - d6);
    return vec3f(1.0 - w, 0.0, w);
  }
  let va = d3 * d6 - d5 * d4;
  if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
    let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return vec3f(0.0, 1.0 - w, w);
  }
  let denominator = 1.0 / (va + vb + vc);
  let v = vb * denominator;
  let w = vc * denominator;
  return vec3f(1.0 - v - w, v, w);
}

// The eight triangles of the four cells around a vertex.
fn closestAround(vertex: u32, p: vec3f) -> Hit {
  let cells = cellsAround();
  let at = vec2i(i32(vertex % coupling.grid.x), i32(vertex / coupling.grid.x));
  var best = Hit(0u, vec2f(0.0), vec3f(0.0), 1e30);
  for (var dj = -1; dj <= 0; dj++) {
    for (var di = -1; di <= 0; di++) {
      var c = at + vec2i(di, dj);
      c.x = (c.x + cells.x) % cells.x;
      if (closedRows()) {
        c.y = (c.y + cells.y) % cells.y;
      } else if (c.y < 0 || c.y >= cells.y) {
        continue;
      }
      let a = position[vertexAt(c)].xyz;
      let far = position[vertexAt(c + vec2i(1, 1))].xyz;
      for (var part = 0; part < 2; part++) {
        let other = position[vertexAt(c + select(vec2i(0, 1), vec2i(1, 0), part == 0))].xyz;
        var bary: vec3f;
        var local: vec2f;
        var point: vec3f;
        if (part == 0) {
          bary = closestBary(p, a, other, far);
          local = vec2f(bary.y + bary.z, bary.z);
          point = a * bary.x + other * bary.y + far * bary.z;
        } else {
          bary = closestBary(p, a, far, other);
          local = vec2f(bary.y, bary.y + bary.z);
          point = a * bary.x + far * bary.y + other * bary.z;
        }
        let d = p - point;
        if (dot(d, d) < best.dist2) {
          best = Hit(u32(c.y * cells.x + c.x), local, point, dot(d, d));
        }
      }
    }
  }
  return best;
}

// Walks over the grid from a known vertex to the nearest one.
fn walk(known: u32, p: vec3f) -> u32 {
  let size = vec2i(coupling.grid.xy);
  var vertex = known;
  var d = position[vertex].xyz - p;
  var best = dot(d, d);
  for (var round = 0; round < 8; round++) {
    let at = vec2i(i32(vertex % coupling.grid.x), i32(vertex / coupling.grid.x));
    var next = vertex;
    for (var y = -1; y <= 1; y++) {
      if (!closedRows() && (at.y + y < 0 || at.y + y >= size.y)) { continue; }
      for (var x = -1; x <= 1; x++) {
        let u = vertexAt(at + vec2i(x, y));
        d = position[u].xyz - p;
        if (dot(d, d) < best) {
          best = dot(d, d);
          next = u;
        }
      }
    }
    if (next == vertex) { break; }
    vertex = next;
  }
  return vertex;
}

// A torn cell is a hole. describeVertices marks it, as the contact kernel has no room for one more storage buffer.
fn holeAt(cell: u32) -> bool {
  return vertices[vertexAt(cellAt(cell))].normal.w > 0.5;
}
