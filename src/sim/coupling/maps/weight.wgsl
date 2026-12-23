// The added weight of wet fabric: what the fibres and the film hold at each vertex, in the fourth number of
// fabricPrevious, which the integration of the fabric adds to gravity. Needs the common.wgsl of the maps.

@group(0) @binding(2) var<storage, read_write> previous: array<vec4f>;  // position, wet mass
@group(0) @binding(11) var film: texture_2d<f32>;
@group(0) @binding(12) var moisture: texture_2d<f32>;
@group(0) @binding(13) var mapSampler: sampler;

/** A soaked vertex with a thick film weighs this much more. */
const WET_WEIGHT = 0.8;
/** The share of that which the film makes up: it is a thin residue, much lighter than the water the fibres hold. */
const FILM_SHARE = 0.1;
const HEAVY_FILM = 0.004;

@compute @workgroup_size(64)
fn weigh(@builtin(global_invocation_id) id: vec3u) {
  let cells = maps.size.xy / maps.size.z;
  let rows = select(cells.y + 1u, cells.y, maps.size.w == 1u);
  let v = id.x;
  if (v >= cells.x * rows) { return; }
  let at = vec2f(f32(v % cells.x), f32(v / cells.x));
  var wet = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let off = vec2f(f32(k & 1u), f32(k >> 1u)) * 0.6 - 0.3;
    let uv = (at + off) / vec2f(cells);
    wet += mix(
      textureSampleLevel(moisture, mapSampler, uv, 0.0).r,
      min(textureSampleLevel(film, mapSampler, uv, 0.0).a / HEAVY_FILM, 1.0),
      FILM_SHARE,
    );
  }
  previous[v] = vec4f(previous[v].xyz, WET_WEIGHT * min(0.25 * wet, 1.0));
}
