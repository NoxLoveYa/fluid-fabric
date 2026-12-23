// Contact of the particles with the fabric: the side of each, the openings, the push of the threads, and friction and
// adhesion on the moving surface. Needs triangles.wgsl, openings.wgsl and impulse.wgsl.

@group(0) @binding(3) var<storage, read> vertices: array<Vertex>;
@group(0) @binding(4) var<storage, read> rest: array<f32>;
@group(0) @binding(5) var<storage, read> vertexCell: array<u32>;
@group(0) @binding(6) var<storage, read> vertexSorted: array<u32>;
@group(0) @binding(7) var<storage, read_write> contact: array<vec4u>;    // vertex or NONE, cell, place in the cell
@group(0) @binding(8) var<storage, read_write> slotNearest: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;            // of the particles
@group(0) @binding(10) var<storage, read_write> predicted: array<Particle>;  // in cell order
@group(0) @binding(11) var<storage, read> sortedPosition: array<vec4f>;  // start of the substep, mass share
@group(0) @binding(12) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(13) var<storage, read_write> sortedVelocity: array<vec4f>;    // velocity, mass share
@group(0) @binding(14) var<storage, read_write> particleVelocity: array<vec4f>;  // by slot: before this substep
@group(0) @binding(16) var tiles: texture_2d_array<f32>;
@group(0) @binding(17) var tileSampler: sampler;

fn liveCount() -> u32 {
  return cellEnd[PARTICLE_CELLS - 1u];
}

fn normalOf(t: Triangle) -> vec3f {
  let n = vertices[t.vertices.x].normal.xyz * t.weights.x + vertices[t.vertices.y].normal.xyz * t.weights.y
    + vertices[t.vertices.z].normal.xyz * t.weights.z;
  return n / max(length(n), 1e-12);
}

// The nearest vertex within the reach of the side memory, over the 27 hash cells around the point.
fn search(p: vec3f) -> u32 {
  let size = coupling.size.w;
  let home = vec3i(floor(p / size));
  var best = size * size;
  var vertex = NONE;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let cell = hashCell(home + vec3i(x, y, z));
        var k = 0u;
        if (cell > 0u) { k = vertexCell[cell - 1u]; }
        let end = vertexCell[cell];
        for (; k < end; k++) {
          let v = vertexSorted[k];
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

// Where each particle is against the fabric at the start of the substep, before either body moved.
@compute @workgroup_size(64)
fn locate(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let p = sortedPosition[i].xyz;
  let reach = coupling.size.z * coupling.size.z;
  var found = vec4u(NONE, 0u, 0u, 0u);
  let known = slotNearest[sortedSlot[i]];
  if (known != NONE) {
    let vertex = walk(known % vertexCount(), p);
    let hit = closestAround(vertex, p);
    if (hit.dist2 <= reach) { found = vec4u(vertex, hit.cell, bitcast<vec2u>(hit.local)); }
  }
  if (found.x == NONE) {
    let vertex = search(p);
    if (vertex != NONE) {
      let hit = closestAround(vertex, p);
      if (hit.dist2 <= reach) { found = vec4u(vertex, hit.cell, bitcast<vec2u>(hit.local)); }
    }
  }
  contact[i] = found;
}

// A sleeve has an open border; a point that is beyond it does not touch the sleeve.
fn beyondBorder(cell: u32, local: vec2f, offset: vec3f, n: vec3f) -> bool {
  if (closedRows()) { return false; }
  let row = cellAt(cell).y;
  let onBorder = (row == 0 && local.y < 1e-4) || (row == cellsAround().y - 1 && local.y > 1.0 - 1e-4);
  return onBorder && length(offset - n * dot(offset, n)) > coupling.size.x;
}

// The side of the fabric that a particle is on. It is kept while the particle stays near, and only an opening changes it.
@compute @workgroup_size(64)
fn assignSide(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let found = contact[i];
  let flags = predicted[i].flags & ~(ON_FABRIC | NEAR_FABRIC);
  var side = (flags & SIDE_MASK) >> SIDE_SHIFT;
  if (found.x == NONE) {
    side = 0u;
  } else {
    let t = triangleAt(found.y, bitcast<vec2f>(found.zw));
    let n = normalOf(t);
    let offset = sortedPosition[i].xyz - pointOf(t);
    if (beyondBorder(found.y, bitcast<vec2f>(found.zw), offset, n)) {
      side = 0u;
      contact[i].x = NONE;
    } else if (side == 0u) {
      side = select(2u, 1u, dot(offset, n) >= 0.0);
    }
  }
  predicted[i].flags = (flags & ~SIDE_MASK) | (side << SIDE_SHIFT);
}

// The contact point after the fabric has moved, for the predicted particle.
@compute @workgroup_size(64)
fn findContact(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  var nearest = contact[i].x;
  if (nearest != NONE) {
    let p = predicted[i].pos;
    nearest = walk(nearest, p);
    let hit = closestAround(nearest, p);
    contact[i] = vec4u(nearest, hit.cell, bitcast<vec2u>(hit.local));
  }
  slotNearest[sortedSlot[i]] = nearest;
}

// Distance from the contact point to the nearest thread edge; negative on a thread.
fn clearance(cell: u32, local: vec2f) -> f32 {
  if (coupling.tile.y == 1.0) { return -1.0; }
  let at = cellAt(cell);
  let a = vertexAt(at);
  let strain = vec2f(
    distance(position[a].xyz, position[vertexAt(at + vec2i(1, 0))].xyz) / rest[a * 6u],
    distance(position[a].xyz, position[vertexAt(at + vec2i(0, 1))].xyz) / rest[a * 6u + 1u],
  );
  let uv = (vec2f(at) + local) / vec2f(cellsAround());
  let texel = textureSampleLevel(tiles, tileSampler, uv * coupling.weave.xy, i32(coupling.tile.z), 0.0);
  let half = threadHalfWidth(coupling.weave.w, strain.x, strain.y);
  return openingClearance(texel.r, texel.a, false, coupling.tile.x, coupling.weave.z, half, strain.x, strain.y);
}

// A number from 0 to 1 that differs from particle to particle and substep to substep.
fn chance(x: vec3f, i: u32) -> f32 {
  var n = (bitcast<u32>(x.x) ^ (bitcast<u32>(x.y) * 2654435761u) ^ (bitcast<u32>(x.z) * 40503u) ^ i) * 747796405u + 2891336453u;
  n = ((n >> ((n >> 28u) + 4u)) ^ n) * 277803737u;
  return f32((n >> 22u) ^ n) / 4294967295.0;
}

// Static friction of an elastic fluid: the share of its sliding over the moving fabric that is taken back. A surface
// that is flung about shears it off, as in `friction`.
fn held(x: vec3f, i: u32, t: Triangle, n: vec3f, kind: u32) -> vec3f {
  let share = coupling.hold[kind].x;
  if (share <= 0.0) { return x; }
  let surface = vertices[t.vertices.x].velocity.xyz * t.weights.x + vertices[t.vertices.y].velocity.xyz * t.weights.y
    + vertices[t.vertices.z].velocity.xyz * t.weights.z;
  let shear = coupling.fluids[kind].film.w;
  let slid = x - sortedPosition[i].xyz - surface * coupling.time.x;
  return x - (slid - n * dot(slid, n)) * (share * (1.0 - smoothstep(shear, shear + 1.0, length(surface))));
}

// After the object: the fabric has the last word on the side.
@compute @workgroup_size(64)
fn applyContact(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let found = contact[i];
  if (found.x == NONE) { return; }
  var particle = predicted[i];
  var flags = particle.flags;
  var side = (flags & SIDE_MASK) >> SIDE_SHIFT;
  if (side == 0u) { return; }
  var x = particle.pos;
  let local = bitcast<vec2f>(found.zw);
  let t = triangleAt(found.y, local);
  let point = pointOf(t);
  let n = normalOf(t);
  var s = select(-1.0, 1.0, side == 1u);
  var gap = s * dot(x - point, n);
  let radius = coupling.size.x;
  if (gap >= coupling.size.y || beyondBorder(found.y, local, x - point, n)) { return; }
  // Nothing is pushed at a hole, and a particle that has passed it is on the other side from then on.
  if (holeAt(found.y)) {
    if (gap < 0.0) { predicted[i].flags = (flags & ~SIDE_MASK) | ((3u - side) << SIDE_SHIFT) | CROSSED; }
    return;
  }
  flags |= NEAR_FABRIC;
  if (gap >= radius) {
    // Friction holds through the whole contact layer: on a steep side the threads push a particle only now and then.
    if (gap < 1.5 * radius) {
      flags |= ON_FABRIC;
      if ((flags & SPLATTER) == 0u) { predicted[i].pos = held(x, i, t, n, flags & FLUID_MASK); }
    }
    predicted[i].flags = flags;
    return;
  }

  let fluid = coupling.fluids[flags & FLUID_MASK];
  let open = clearance(found.y, local);
  // The threads push all the way out. An opening that the particle fits through holds only a weak film, which a
  // moving or a heavy particle pushes through, and which breaks by itself after a short while.
  var share = 1.0;
  var through = false;
  if (open > fluid.stick.z) {
    share = fluid.film.x;
    through = gap < -radius * (1.0 + coupling.hold[flags & FLUID_MASK].y) || chance(x, i) < fluid.film.y;
  } else if (open > 0.0 && chance(x, i) < coupling.time.z) {
    // A fine weave soaks through slowly: the maps take most of the particle and put the rest behind it.
    flags |= SEEPING;
  }
  if (through) {
    side = 3u - side;
    s = -s;
    gap = -gap;
    flags |= CROSSED;
    // A particle that was not yet behind the fabric is put there.
    if (gap > 0.0) { x += n * s * max(radius - gap, 0.0); }
  } else {
    let push = n * s * ((radius - gap) * share);
    x += push;
    if ((flags & SPLATTER) == 0u) { x = held(x, i, t, n, flags & FLUID_MASK); }
    flags |= ON_FABRIC | TOUCHED_FABRIC;
    // The reaction on the fabric. A particle that is put back from far behind pushes no harder.
    let reaction = -push * min(1.0, radius / max(length(push), 1e-9)) * fluid.stick.w * sortedPosition[i].w;
    addImpulse(t, reaction);
  }
  predicted[i] = Particle(x, (flags & ~SIDE_MASK) | (side << SIDE_SHIFT));
}

// Friction and adhesion against the moving fabric, on the velocity that the object has already had its part of.
@compute @workgroup_size(64)
fn friction(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= liveCount()) { return; }
  let found = contact[i];
  let flags = predicted[i].flags;
  if (found.x == NONE || (flags & NEAR_FABRIC) == 0u || (flags & SPLATTER) != 0u) { return; }
  let t = triangleAt(found.y, bitcast<vec2f>(found.zw));
  let n = normalOf(t);
  let s = select(-1.0, 1.0, ((flags & SIDE_MASK) >> SIDE_SHIFT) == 1u);
  let surface = vertices[t.vertices.x].velocity.xyz * t.weights.x + vertices[t.vertices.y].velocity.xyz * t.weights.y
    + vertices[t.vertices.z].velocity.xyz * t.weights.z;
  let fluid = coupling.fluids[flags & FLUID_MASK];
  let speed = sortedVelocity[i];
  let dt = coupling.time.x;
  var v = speed.xyz;
  let relative = v - surface;
  let away = s * dot(relative, n);
  // A pulled surface drags the film along with it. A surface that is flung about shears it off instead, or the fluid
  // would fly off with it.
  let pace = length(surface);
  let grip = mix(fluid.stick.y, fluid.film.z, smoothstep(0.05, 0.3, pace) * (1.0 - smoothstep(fluid.film.w, fluid.film.w + 1.0, pace)));
  if ((flags & ON_FABRIC) != 0u) { v -= (relative - n * dot(relative, n)) * grip; }
  // What is sticky does not lift off as fast as it arrived, nor when the surface is pulled out from under it.
  if (away > 0.0) { v -= n * (s * away * grip); }
  let pull = n * (s * fluid.stick.x * dt);
  v -= pull;
  // The threads are pulled towards the particle as hard as it is towards them.
  addImpulse(t, pull * dt * fluid.stick.w * speed.w);
  sortedVelocity[i] = vec4f(v, speed.w);
  let slot = sortedSlot[i];
  // A fall onto the fabric throws specks, which the maps decide (maps/transfer.wgsl). The fabric's own speed is left
  // out, so that a release does not.
  var hit = 0u;
  if ((flags & ON_FABRIC) != 0u && -s * dot(particleVelocity[slot].xyz, n) > SPLASH_SPEED) { hit = HIT; }
  predicted[i].flags = flags | ADHERES | hit;
  // The fluid limits how much speed a particle at a surface gains over its old one (finalize). A surface that moves
  // may give it its own speed.
  if (length(surface) > length(particleVelocity[slot].xyz)) {
    particleVelocity[slot] = vec4f(surface, particleVelocity[slot].w);
  }
}
