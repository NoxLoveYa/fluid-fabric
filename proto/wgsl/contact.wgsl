// Contact of particles with the fabric and the object: side memory, openings and the two-way impulse.

@group(0) @binding(2) var<storage, read> position: array<vec4f>;
@group(0) @binding(3) var<storage, read> previous: array<vec4f>;
@group(0) @binding(4) var<storage, read> normals: array<vec4f>;
@group(0) @binding(5) var<storage, read> rest: array<f32>;
@group(0) @binding(6) var<storage, read_write> impulse: array<atomic<i32>>;
@group(0) @binding(7) var<storage, read> fabricEnd: array<u32>;
@group(0) @binding(8) var<storage, read> fabricSorted: array<u32>;
@group(0) @binding(9) var<storage, read> particleEnd: array<u32>;
@group(0) @binding(10) var<storage, read_write> predicted: array<Particle>;
@group(0) @binding(11) var<storage, read> start: array<Particle>;
@group(0) @binding(12) var<storage, read> delta: array<vec4i>;  // fixed point: density and springs
// Nearest vertex, cell, and the position inside the cell.
@group(0) @binding(13) var<storage, read_write> contact: array<vec4u>;
@group(0) @binding(14) var<storage, read_write> sortedVelocity: array<Particle>;
@group(0) @binding(15) var sdfTexture: texture_3d<f32>;
@group(0) @binding(16) var sdfSampler: sampler;
@group(0) @binding(17) var tileTexture: texture_2d<f32>;
@group(0) @binding(18) var tileSampler: sampler;

struct Hit {
  vertex: u32,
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

fn wrapped() -> bool {
  return sim.grid.z == 1u;
}

fn cellsAround() -> vec2i {
  if (wrapped()) { return vec2i(sim.grid.xy); }
  return vec2i(sim.grid.xy) - vec2i(1);
}

fn vertexAt(at: vec2i) -> u32 {
  let size = vec2i(sim.grid.xy);
  let p = (at + size) % size;
  return u32(p.y * size.x + p.x);
}

fn triangleAt(cell: u32, local: vec2f) -> Triangle {
  let cells = cellsAround();
  let at = vec2i(i32(cell) % cells.x, i32(cell) / cells.x);
  let a = vertexAt(at);
  let c = vertexAt(at + vec2i(1, 1));
  if (local.y <= local.x) {
    let b = vertexAt(at + vec2i(1, 0));
    return Triangle(vec3u(a, b, c), vec3f(1.0 - local.x, local.x - local.y, local.y));
  }
  let d = vertexAt(at + vec2i(0, 1));
  return Triangle(vec3u(a, c, d), vec3f(1.0 - local.y, local.x, local.y - local.x));
}

fn blendPosition(t: Triangle) -> vec3f {
  return position[t.vertices.x].xyz * t.weights.x + position[t.vertices.y].xyz * t.weights.y
    + position[t.vertices.z].xyz * t.weights.z;
}

fn blendNormal(t: Triangle) -> vec3f {
  let n = normals[t.vertices.x].xyz * t.weights.x + normals[t.vertices.y].xyz * t.weights.y
    + normals[t.vertices.z].xyz * t.weights.z;
  return n / max(length(n), 1e-12);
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
  let at = vec2i(i32(vertex % sim.grid.x), i32(vertex / sim.grid.x));
  var best = Hit(vertex, 0u, vec2f(0.0), vec3f(0.0), 1e30);
  for (var dj = -1; dj <= 0; dj++) {
    for (var di = -1; di <= 0; di++) {
      var c = at + vec2i(di, dj);
      if (wrapped()) {
        c = (c + cells) % cells;
      } else if (any(c < vec2i(0)) || any(c >= cells)) {
        continue;
      }
      let a = position[vertexAt(c)].xyz;
      let far = position[vertexAt(c + vec2i(1, 1))].xyz;
      for (var part = 0; part < 2; part++) {
        var other: vec3f;
        var bary: vec3f;
        var local: vec2f;
        if (part == 0) {
          other = position[vertexAt(c + vec2i(1, 0))].xyz;
          bary = closestBary(p, a, other, far);
          local = vec2f(bary.y + bary.z, bary.z);
        } else {
          other = position[vertexAt(c + vec2i(0, 1))].xyz;
          bary = closestBary(p, a, far, other);
          local = vec2f(bary.y, bary.y + bary.z);
        }
        let point = select(a * bary.x + far * bary.y + other * bary.z, a * bary.x + other * bary.y + far * bary.z, part == 0);
        let d = p - point;
        if (dot(d, d) < best.dist2) {
          best = Hit(vertex, u32(c.y * cells.x + c.x), local, point, dot(d, d));
        }
      }
    }
  }
  return best;
}

// Walks over the grid from a known vertex to the nearest one.
fn walk(known: u32, p: vec3f) -> u32 {
  let size = vec2i(sim.grid.xy);
  var vertex = known;
  var d = position[vertex].xyz - p;
  var best = dot(d, d);
  for (var round = 0; round < 8; round++) {
    let at = vec2i(i32(vertex % sim.grid.x), i32(vertex / sim.grid.x));
    var next = vertex;
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        var to = at + vec2i(x, y);
        if (wrapped()) {
          to = (to + size) % size;
        } else if (any(to < vec2i(0)) || any(to >= size)) {
          continue;
        }
        let u = u32(to.y * size.x + to.x);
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

fn search(p: vec3f) -> u32 {
  let size = sim.trayMin.w;
  let home = vec3i(floor(p / size));
  var best = size * size;
  var vertex = NONE;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let cell = fabricHash(home + vec3i(x, y, z));
        var k = 0u;
        if (cell > 0u) { k = fabricEnd[cell - 1u]; }
        let end = fabricEnd[cell];
        for (; k < end; k++) {
          let v = fabricSorted[k];
          let d = position[v].xyz - p;
          if (dot(d, d) < best) {
            best = dot(d, d);
            vertex = v;
          }
        }
      }
    }
  }
  return vertex;
}

// A patch has an open border; a point that is beyond it does not touch the patch.
fn beyondBorder(cell: u32, local: vec2f, offset: vec3f, n: vec3f) -> bool {
  if (wrapped()) { return false; }
  let cells = cellsAround();
  let at = vec2i(i32(cell) % cells.x, i32(cell) / cells.x);
  let edge = 1e-4;
  let onBorder = (at.x == 0 && local.x < edge) || (at.y == 0 && local.y < edge)
    || (at.x == cells.x - 1 && local.x > 1.0 - edge) || (at.y == cells.y - 1 && local.y > 1.0 - edge);
  return onBorder && length(offset - n * dot(offset, n)) > 0.25 * sim.size.x;
}

// Records the side of every particle that is near the fabric, from the positions before either body moved.
@compute @workgroup_size(64)
fn assignSide(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= particleEnd[PARTICLE_CELLS - 1u]) { return; }
  let p = start[i].pos;
  let reach = sim.compliance.w * sim.compliance.w;
  var hit = Hit(NONE, 0u, vec2f(0.0), vec3f(0.0), 1e30);
  let known = start[i].flags;
  if (known != NONE) { hit = closestAround(walk(known, p), p); }
  if (hit.dist2 > reach) {
    let found = search(p);
    if (found != NONE) { hit = closestAround(found, p); }
  }
  var flags = predicted[i].flags & ~(ON_FABRIC | ON_OBJECT | NEAR_FABRIC | ADHERES);
  var side = (flags & SIDE_MASK) >> SIDE_SHIFT;
  var vertex = NONE;
  if (hit.dist2 <= reach) {
    let t = triangleAt(hit.cell, hit.local);
    let n = blendNormal(t);
    if (!beyondBorder(hit.cell, hit.local, p - hit.point, n)) {
      vertex = hit.vertex;
      if (side == 0u) { side = select(2u, 1u, dot(p - hit.point, n) >= 0.0); }
    }
  }
  if (vertex == NONE) { side = 0u; }
  predicted[i].flags = (flags & ~SIDE_MASK) | (side << SIDE_SHIFT);
  contact[i] = vec4u(vertex, hit.cell, bitcast<vec2u>(hit.local));
}

// The contact point after the fabric has moved, for the predicted particle.
@compute @workgroup_size(64)
fn findContact(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= particleEnd[PARTICLE_CELLS - 1u]) { return; }
  let vertex = contact[i].x;
  if (vertex == NONE) { return; }
  let p = predicted[i].pos;
  let hit = closestAround(walk(vertex, p), p);
  contact[i] = vec4u(hit.vertex, hit.cell, bitcast<vec2u>(hit.local));
}

// Distance from the contact point to the nearest thread edge; negative on a thread.
fn clearance(cell: u32, local: vec2f) -> f32 {
  if (sim.grid.w == 1u) { return -1.0; }
  let cells = cellsAround();
  let at = vec2i(i32(cell) % cells.x, i32(cell) / cells.x);
  let a = vertexAt(at);
  let across = vertexAt(at + vec2i(1, 0));
  let along = vertexAt(at + vec2i(0, 1));
  let strain = vec2f(
    distance(position[a].xyz, position[across].xyz) / rest[a * 6u],
    distance(position[a].xyz, position[along].xyz) / rest[a * 6u + 1u],
  );
  let uv = (vec2f(at) + local) / vec2f(cells);
  let tile = textureSampleLevel(tileTexture, tileSampler, uv * sim.weave.xy, 0.0).r;
  let halfWidth = min(1.0, sim.weave.w / sqrt(max(0.25, sqrt(max(0.0, strain.x * strain.y)))));
  return (tile - halfWidth) * 0.5 * sim.weave.z * min(strain.x, strain.y);
}

fn addImpulse(vertex: u32, value: vec3f) {
  let fixed = vec3i(round(value * IMPULSE_SCALE));
  atomicAdd(&impulse[vertex * 4u], fixed.x);
  atomicAdd(&impulse[vertex * 4u + 1u], fixed.y);
  atomicAdd(&impulse[vertex * 4u + 2u], fixed.z);
}

// Density correction, then the object, then the fabric, which has the last word on the side.
@compute @workgroup_size(64)
fn applyContact(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= particleEnd[PARTICLE_CELLS - 1u]) { return; }
  var particle = predicted[i];
  var x = particle.pos + clampLength(vec3f(delta[i].xyz) / IMPULSE_SCALE, 0.5 * sim.size.x);
  var flags = particle.flags;

  let field = textureSampleLevel(sdfTexture, sdfSampler, (x - sim.sdf.xyz) / sim.sdf.w, 0.0);
  let objectRadius = sim.size.w;
  if (field.w < objectRadius + 0.25 * sim.size.x) {
    flags |= ON_OBJECT;
    x += field.xyz / max(length(field.xyz), 1e-6) * max(objectRadius - field.w, 0.0);
  }
  if (sim.counts.z == 1u) {
    x = vec3f(
      clamp(x.x, sim.trayMin.x, sim.trayMax.x),
      max(x.y, sim.trayMin.y),
      clamp(x.z, sim.trayMin.z, sim.trayMax.z),
    );
  }

  let found = contact[i];
  var side = (flags & SIDE_MASK) >> SIDE_SHIFT;
  if (found.x != NONE && side != 0u) {
    let local = bitcast<vec2f>(found.zw);
    let t = triangleAt(found.y, local);
    let point = blendPosition(t);
    let n = blendNormal(t);
    let s = select(-1.0, 1.0, side == 1u);
    let gap = s * dot(x - point, n);
    let radius = sim.size.z;
    // Adhesion reaches two spacings, about the kernel radius. Contact alone is too narrow: springs pull the
    // bottom layer out of it, and a hanging drop of glue lets go of the cloth whole.
    if (gap < 4.0 * radius && !beyondBorder(found.y, local, x - point, n)) {
      if (clearance(found.y, local) > sim.solve.w) {
        if (gap < 0.0) {
          side = 3u - side;
          flags |= CROSSED;
        }
      } else {
        flags |= ADHERES;
        if (gap < 2.0 * radius) { flags |= NEAR_FABRIC; }
        if (gap < radius) {
          let push = n * s * (radius - gap);
          x += push;
          flags |= ON_FABRIC | TOUCHED_FABRIC;
          // The reaction on the fabric. A particle that is put back from far behind pushes no harder.
          let reaction = -push * min(1.0, radius / max(length(push), 1e-9)) * sim.solve.z;
          addImpulse(t.vertices.x, reaction * t.weights.x);
          addImpulse(t.vertices.y, reaction * t.weights.y);
          addImpulse(t.vertices.z, reaction * t.weights.z);
        }
      }
    }
  }
  predicted[i] = Particle(x, (flags & ~SIDE_MASK) | (side << SIDE_SHIFT));
}

// Velocity from the movement, then friction and adhesion against whatever the particle touches.
@compute @workgroup_size(64)
fn computeVelocity(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= particleEnd[PARTICLE_CELLS - 1u]) { return; }
  let particle = predicted[i];
  let dt = sim.time.x;
  var v = (particle.pos - start[i].pos) / dt;
  v *= min(1.0, sim.time.w / max(length(v) * dt, 1e-9));
  let found = contact[i];
  if ((particle.flags & ADHERES) != 0u) {
    let t = triangleAt(found.y, bitcast<vec2f>(found.zw));
    let n = blendNormal(t);
    let side = (particle.flags & SIDE_MASK) >> SIDE_SHIFT;
    let s = select(-1.0, 1.0, side == 1u);
    if ((particle.flags & ON_FABRIC) != 0u) {
      var surface = vec3f(0.0);
      for (var k = 0; k < 3; k++) {
        surface += (position[t.vertices[k]].xyz - previous[t.vertices[k]].xyz) * t.weights[k];
      }
      surface /= sim.time.y;
      let relative = v - surface;
      v -= (relative - n * dot(relative, n)) * sim.material.w;
    }
    v -= n * s * sim.material.z * dt;
  }
  if ((particle.flags & ON_OBJECT) != 0u) {
    let field = textureSampleLevel(sdfTexture, sdfSampler, (particle.pos - sim.sdf.xyz) / sim.sdf.w, 0.0);
    // The fabric may have pushed the particle away again, so only the final position counts as a touch.
    if (field.w < sim.size.w + 0.25 * sim.size.x) {
      predicted[i].flags = particle.flags | REACHED_OBJECT;
      let n = field.xyz / max(length(field.xyz), 1e-6);
      v -= (v - n * dot(v, n)) * sim.material.w;
      v -= n * sim.material.z * dt;
    }
  }
  sortedVelocity[i] = Particle(v, found.x);
}
