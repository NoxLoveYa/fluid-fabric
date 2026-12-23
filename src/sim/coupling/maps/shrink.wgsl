// The drawn size of a particle follows the mass that it has left, down to nothing when it is gone. Specks keep theirs:
// the fluid already draws them small. In the cell order of the outputs.

struct Particle {
  pos: vec3f,
  flags: u32,
}

@group(0) @binding(1) var<storage, read> particlePosition: array<vec4f>;  // by slot: position, mass share
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read> predicted: array<Particle>;
@group(0) @binding(12) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(22) var<storage, read_write> outPosition: array<vec4f>;  // centre, radius

const PARTICLE_CELLS = 131072u;
const SPLATTER = 4096u;

@compute @workgroup_size(64)
fn shrink(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  let slot = sortedSlot[i];
  let mass = particlePosition[slot].w;
  var size = 0.0;
  if (mass > 0.0) {
    size = 1.0;
    if ((predicted[i].flags & SPLATTER) == 0u) {
      size = pow(min(mass, 1.0), 1.0 / 3.0) * smoothstep(0.15, 0.4, mass);
    }
  }
  outPosition[i].w *= size;
}
