// Shared by the passes of the maps. Maps is filled by params.ts. The maps are textures over the grid of the fabric:
// `stain` is premultiplied pigment in the fibres, `film` premultiplied colour and thickness on top, and `moisture` the
// water in the fibres and the gloss of the film.

struct MapFluid {
  color: vec4f,  // linear, stain strength
  rates: vec4f,  // drying speed, viscosity, gloss, chance to throw a speck
}

struct Maps {
  size: vec4u,           // texels around and along, texels per cell, 1 when the rows close on themselves
  world: vec4f,          // texel size around and along, volume of a particle, radius that it wets
  step: vec4f,           // tick dt, dt between two updates of a texel, share of its mass that a particle soaks, contact radius
  gravity: vec4f,        // direction, 0 without gravity
  counts: vec4u,         // particle slots, tick, stripe of this tick, fluid that is being poured
  fabric: vec4f,         // absorbed thickness per second, wicking, 1 for latex, 1 for a net of diagonal cords
  wipeOrigin: vec4f,     // w: radius, 0 without a wipe
  wipeDirection: vec4f,  // w: farthest distance along the ray
  fluids: array<MapFluid, 4>,
  wipeFrom: vec4f,       // the ray of the brush at the last tick
}

@group(0) @binding(20) var<uniform> maps: Maps;

// Distance of a place from the wipe brush, `away` from its origin: from the ray next to it, on the way from where it
// pointed at the last tick to where it points now (wipeDistance in src/sim/fluid/params.ts).
fn wipeDistance(away: vec3f) -> f32 {
  let last = maps.wipeFrom.xyz;
  let swept = maps.wipeDirection.xyz - last;
  let toward = away / max(length(away), 1e-6) - last;
  let ray = normalize(last + swept * clamp(dot(toward, swept) / max(dot(swept, swept), 1e-12), 0.0, 1.0));
  return length(away - ray * clamp(dot(away, ray), 0.0, maps.wipeDirection.w));
}

/** Film of this thickness, soaked in by a fluid of full stain strength, leaves a full stain. */
const STAIN_FULL = 0.005;
/** Film of this thickness fills dry fibres with moisture. */
const FIBRE_FULL = 0.0016;

// The fluid whose colour is nearest: the maps do not store the fluid.
fn fluidOf(color: vec3f) -> MapFluid {
  var best = 0;
  var nearest = 1e9;
  for (var i = 0; i < 4; i++) {
    let off = maps.fluids[i].color.rgb - color;
    if (dot(off, off) < nearest) {
      nearest = dot(off, off);
      best = i;
    }
  }
  return maps.fluids[best];
}

fn hash(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967295.0;
}
