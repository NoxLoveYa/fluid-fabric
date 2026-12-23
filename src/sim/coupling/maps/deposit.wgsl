// Draws the deposits as small soft discs, added into all three maps at once. A disc that reaches over an edge that wraps
// is drawn again on the other side. Needs the common.wgsl of the maps and records.wgsl.

@group(0) @binding(21) var<storage, read> records: array<Record>;

/** Radius that the speck of a hit wets. */
const SPECK_RADIUS = 0.0065;

struct Disc {
  @builtin(position) position: vec4f,
  @location(0) place: vec2f,                        // in radii from the centre
  @location(1) @interpolate(flat) volume: f32,
  @location(2) @interpolate(flat) radius: vec2f,    // in world units, around and along
  @location(3) @interpolate(flat) info: u32,
}

struct Maps3 {
  @location(0) stain: vec4f,
  @location(1) film: vec4f,
  @location(2) moisture: vec2f,
}

@vertex
fn disc(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Disc {
  let record = records[instance];
  var out = Disc(vec4f(2.0, 2.0, 2.0, 1.0), vec2f(0.0), 0.0, vec2f(1.0), 0u);
  let size = vec2f(maps.size.xy);
  let radius = select(maps.world.w, SPECK_RADIUS, (record.info & RECORD_SPECK) != 0u);
  // At least two texels, so that no disc is a square.
  let texels = max(vec2f(radius) / maps.world.xy, vec2f(2.0));
  let extent = texels / size;
  var centre = record.uv;
  let copy = vec2u((vertex / 6u) & 1u, (vertex / 12u) & 1u);
  if (copy.x == 1u) {
    if (centre.x >= extent.x && centre.x <= 1.0 - extent.x) { return out; }
    centre.x += select(-1.0, 1.0, centre.x < 0.5);
  }
  if (copy.y == 1u) {
    if (maps.size.w == 0u || (centre.y >= extent.y && centre.y <= 1.0 - extent.y)) { return out; }
    centre.y += select(-1.0, 1.0, centre.y < 0.5);
  }
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
  );
  let corner = corners[vertex % 6u];
  let uv = centre + corner * extent;
  out.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  out.place = corner;
  out.volume = record.volume;
  out.radius = texels * maps.world.xy;
  out.info = record.info;
  return out;
}

@fragment
fn leave(in: Disc) -> Maps3 {
  let d = dot(in.place, in.place);
  if (d >= 1.0) { discard; }
  // (1 - r^2)^2 sums to a third of the area of the disc.
  let thickness = in.volume * (1.0 - d) * (1.0 - d) * 3.0 / (3.14159265 * in.radius.x * in.radius.y);
  let fluid = maps.fluids[in.info & RECORD_FLUID];
  let latex = maps.fabric.z == 1.0;
  var out = Maps3(vec4f(0.0), vec4f(0.0), vec2f(0.0));
  if ((in.info & RECORD_SPECK) != 0u && !latex) {
    let amount = min(thickness * fluid.color.a / STAIN_FULL, 1.0);
    out.stain = vec4f(fluid.color.rgb * amount, amount);
  } else {
    out.film = vec4f(fluid.color.rgb * thickness, thickness);
  }
  if (!latex) {
    out.moisture = vec2f(0.3 * thickness / FIBRE_FULL, fluid.rates.z * thickness / 0.0004);
  }
  return out;
}
