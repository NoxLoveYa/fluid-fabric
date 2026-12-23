// The passes over whole rows of the maps: the copy that the next one reads, the spreading and drying, and the eraser.
// Needs the common.wgsl of the maps.

@group(0) @binding(1) var<storage, read> position: array<vec4f>;  // of the fabric
@group(0) @binding(10) var stainIn: texture_2d<f32>;
@group(0) @binding(11) var filmIn: texture_2d<f32>;
@group(0) @binding(12) var moistureIn: texture_2d<f32>;

struct Maps3 {
  @location(0) stain: vec4f,
  @location(1) film: vec4f,
  @location(2) moisture: vec2f,
}

struct Texel {
  stain: vec4f,
  film: vec4f,
  moisture: vec2f,
}

/** A film thinner than this stays where it is. */
const HOLDS = 0.0013;
/** Share of the film above that which creeps to the next texel in one update, when it hangs straight down. */
const CREEP = 0.22;

@vertex
fn whole(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
  return vec4f(f32((vertex << 1u) & 2u) * 2.0 - 1.0, f32(vertex & 2u) * 2.0 - 1.0, 0.0, 1.0);
}

fn texelAt(p: vec2i) -> Texel {
  return Texel(textureLoad(stainIn, p, 0), textureLoad(filmIn, p, 0), textureLoad(moistureIn, p, 0).rg);
}

@fragment
fn keep(@builtin(position) at: vec4f) -> Maps3 {
  let t = texelAt(vec2i(at.xy));
  return Maps3(t.stain, t.film, t.moisture);
}

fn wrapped(p: vec2i) -> vec2i {
  let size = vec2i(maps.size.xy);
  return vec2i((p.x + size.x) % size.x, select(p.y, (p.y + size.y) % size.y, maps.size.w == 1u));
}

fn lattice(x: i32, y: i32, salt: u32) -> f32 {
  return hash((u32(x) * 73856093u) ^ (u32(y) * 19349663u) ^ salt);
}

// Smooth noise with cells of `cell` texels, which have to divide the size of the maps so that it has no seam.
fn noise(at: vec2f, cell: vec2i, salt: u32) -> f32 {
  let q = at / vec2f(cell);
  let base = vec2i(floor(q));
  let f = smoothstep(vec2f(0.0), vec2f(1.0), q - floor(q));
  let count = vec2i(maps.size.xy) / cell;
  let x0 = (base.x + count.x) % count.x;
  let x1 = (base.x + 1 + count.x) % count.x;
  let y0 = (base.y + count.y) % count.y;
  let y1 = (base.y + 1 + count.y) % count.y;
  return mix(
    mix(lattice(x0, y0, salt), lattice(x1, y0, salt), f.x),
    mix(lattice(x0, y1, salt), lattice(x1, y1, salt), f.x),
    f.y,
  );
}

// How well the fibres between two texels carry water. Fibres run along the threads, so it comes in streaks along them,
// which is what makes the edge of a stain ragged.
fn conductance(middle: vec2f, step: vec2i) -> f32 {
  var streak: f32;
  if (step.y == 0) {
    streak = noise(middle, vec2i(16, 4), 11u);
  } else if (step.x == 0) {
    streak = noise(middle, vec2i(4, 16), 23u);
  } else {
    streak = noise(middle, vec2i(8, 8), 37u);
  }
  let blotch = noise(middle, vec2i(32, 32), 41u);
  return clamp(2.4 * streak * streak + 0.6 * blotch - 0.25, 0.03, 1.0);
}

// The edge of the fabric grid that starts at `cell` and runs along `step`.
fn edge(cell: vec2i, step: vec2i) -> vec3f {
  let cells = vec2i(maps.size.xy / maps.size.z);
  let closed = maps.size.w == 1u;
  let rows = select(cells.y + 1, cells.y, closed);
  let last = cells.y - 1;
  let c = vec2i((cell.x + cells.x) % cells.x, select(clamp(cell.y, 0, last), (cell.y + cells.y) % cells.y, closed));
  let next = c + step;
  return position[u32((next.y % rows) * cells.x + next.x % cells.x)].xyz - position[u32(c.y * cells.x + c.x)].xyz;
}

// Cosine between gravity and the step from one texel to the next on the fabric. It is blended between the two nearest
// edges along the step, so that it passes through zero at a ridge: taken from one cell, a ridge on a cell boundary
// drains a line of texels to both sides.
fn slope(middle: vec2f, step: vec2i) -> f32 {
  let at = middle / f32(maps.size.z) - 0.5 * vec2f(step);
  let cell = vec2i(floor(at));
  let along = mix(edge(cell, step), edge(cell + step, step), dot(fract(at), vec2f(step)));
  return dot(along / max(length(along), 1e-9), maps.gravity.xyz) * maps.gravity.w;
}

// What moves from texel `first` to texel `second` in one update. Both compute the same from the same numbers, so what
// one loses the other gains.
fn flux(first: Texel, second: Texel, middle: vec2f, step: vec2i) -> Texel {
  var moved = Texel(vec4f(0.0), vec4f(0.0), vec2f(0.0));
  let diagonal = step.x != 0 && step.y != 0;

  // Water creeps from wet fibres into drier ones, as long as there is enough of it.
  let forward = first.moisture.x >= second.moisture.x;
  var wet = second;
  var dry = first;
  if (forward) {
    wet = first;
    dry = second;
  }
  let drive = wet.moisture.x - dry.moisture.x - 0.05;
  if (drive > 0.0 && wet.moisture.x > 0.3 && maps.fabric.y > 0.0) {
    // Along the threads: around and along for a weave, diagonally for a net.
    let threads = select(select(1.0, 0.3, diagonal), select(0.35, 1.0, diagonal), maps.fabric.w == 1.0);
    let water = maps.fabric.y * threads * conductance(middle, step) * drive;
    // Pigment travels with the water, and stays behind where the water stops.
    let pigment = min(
      water * wet.stain.a / max(wet.moisture.x, 0.05),
      min(0.1 * wet.stain.a, 0.1 * max(1.0 - dry.stain.a, 0.0)),
    );
    let sign = select(-1.0, 1.0, forward);
    moved.moisture.x = sign * water;
    if (pigment > 0.001) { moved.stain = sign * pigment / max(wet.stain.a, 1e-4) * wet.stain; }
  }

  // The film creeps downhill.
  if (!diagonal) {
    let down = slope(middle, step);
    var source = second.film;
    if (down > 0.0) { source = first.film; }
    let thickness = CREEP * (1.0 - 0.85 * fluidOf(source.rgb / max(source.a, 1e-6)).rates.y) * max(source.a - HOLDS, 0.0) * down;
    if (abs(thickness) > 0.00002) { moved.film = thickness / source.a * source; }
  }
  return moved;
}

// The nearest number that a half float holds. The hardware may cut off instead of rounding, which would lose a little
// pigment at every update.
fn half(v: vec4f) -> vec4f {
  let step = exp2(max(floor(log2(max(abs(v), vec4f(1e-20)))), vec4f(-14.0)) - 10.0);
  return round(v / step) * step;
}

@fragment
fn spread(@builtin(position) at: vec4f) -> Maps3 {
  let p = vec2i(at.xy);
  var t = texelAt(p);
  let around = texelAt(wrapped(p + vec2i(1, 0)));
  var busy = t.moisture.x + t.film.a + around.moisture.x;
  var sum = t;
  var steps = array<vec2i, 8>(
    vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, 1), vec2i(-1, -1), vec2i(-1, 1), vec2i(1, -1),
  );
  for (var k = 0; k < 8; k++) {
    let step = steps[k];
    let q = wrapped(p + step);
    if (q.y < 0 || q.y >= i32(maps.size.y)) { continue; }
    let other = texelAt(q);
    if (t.moisture.x + other.moisture.x + t.film.a + other.film.a <= 0.0) { continue; }
    // Every pair is worked out from the same end.
    let ahead = step.y > 0 || (step.y == 0 && step.x > 0);
    var moved: Texel;
    if (ahead) {
      moved = flux(t, other, vec2f(p) + 0.5 + 0.5 * vec2f(step), step);
    } else {
      moved = flux(other, t, vec2f(q) + 0.5 - 0.5 * vec2f(step), -step);
    }
    let sign = select(1.0, -1.0, ahead);
    sum.stain += sign * moved.stain;
    sum.film += sign * moved.film;
    sum.moisture.x += sign * moved.moisture.x;
  }
  var stain = sum.stain;
  var film = max(sum.film, vec4f(0.0));
  var water = max(sum.moisture.x, 0.0);
  var gloss = min(sum.moisture.y, 1.0);
  let dt = maps.step.y;

  var color = stain.rgb / max(stain.a, 1e-4);
  if (film.a > 0.0) { color = film.rgb / max(film.a, 1e-9); }
  // Water without pigment tells nothing about its fluid: the one being poured is the likeliest.
  var fluid = maps.fluids[maps.counts.w];
  if (film.a > 0.0 || stain.a > 0.002) { fluid = fluidOf(color); }
  if (film.a > 0.0 || water > 0.0) {
    let grain = noise(at.xy, vec2i(4, 4), 53u);
    let taken = min(min(film.a, maps.fabric.x * dt * (0.4 + 1.2 * grain)), max(1.0 - water, 0.0) * FIBRE_FULL);
    let drying = fluid.rates.x * dt;
    let evaporated = min(film.a - taken, (0.12 * film.a + 0.00003) * drying);
    let gone = taken + evaporated;
    if (gone > 0.0) {
      // What leaves the film leaves its pigment in the fibres, or on a surface that takes nothing.
      let amount = min(gone * fluid.color.a / STAIN_FULL, max(1.0 - stain.a, 0.0));
      stain += vec4f(color * amount, amount);
      film *= 1.0 - gone / film.a;
    }
    water += taken / FIBRE_FULL;
    if (film.a < 0.0004) { water -= (0.13 * water + 0.01) * drying; }
    if (film.a < 0.00002) { film = vec4f(0.0); }
    water = select(clamp(water, 0.0, 1.0), 0.0, water < 0.004);
  }
  if (film.a < 0.0004) { gloss = max(gloss - 0.6 * dt, 0.0); }
  if (stain.a > 1.0) { stain /= stain.a; }
  let rounded = half(vec4f(water, gloss, 0.0, 0.0));
  return Maps3(half(stain), half(film), rounded.xy);
}

// Multiplied onto the maps: what is left under the brush. Film and water go, the stain fades.
@fragment
fn erase(@builtin(position) at: vec4f) -> Maps3 {
  let cells = vec2i(maps.size.xy / maps.size.z);
  let rows = select(cells.y + 1, cells.y, maps.size.w == 1u);
  let grid = at.xy / f32(maps.size.z);
  let c = vec2i(grid);
  let f = fract(grid);
  let right = (c.x + 1) % cells.x;
  let next = (c.y + 1) % rows;
  let a = mix(position[u32(c.y * cells.x + c.x)].xyz, position[u32(c.y * cells.x + right)].xyz, f.x);
  let b = mix(position[u32(next * cells.x + c.x)].xyz, position[u32(next * cells.x + right)].xyz, f.x);
  let away = mix(a, b, f.y) - maps.wipeOrigin.xyz;
  let along = clamp(dot(away, maps.wipeDirection.xyz), 0.0, maps.wipeDirection.w);
  let distance_ = length(away - maps.wipeDirection.xyz * along);
  let under = 1.0 - smoothstep(0.6, 1.0, distance_ / max(maps.wipeOrigin.w, 1e-6));
  let stays = 1.0 - 0.25 * under;
  return Maps3(vec4f(1.0 - 0.05 * under), vec4f(stays), vec2f(stays));
}
