// XSPH viscosity and Akinci cohesion on the new velocities, then back to the slots.

@group(0) @binding(1) var<storage, read_write> particlePosition: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> particleVelocity: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> particleFlags: array<u32>;
@group(0) @binding(5) var<storage, read_write> predicted: array<Particle>;
@group(0) @binding(6) var<storage, read> sortedVelocity: array<vec4f>;  // velocity, mass share
@group(0) @binding(7) var<storage, read> sortedSlot: array<u32>;
@group(0) @binding(9) var<storage, read> cellEnd: array<u32>;
@group(0) @binding(10) var<storage, read> neighbours: array<u32>;

@compute @workgroup_size(64)
fn finalize(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellEnd[PARTICLE_CELLS - 1u]) { return; }
  var particle = predicted[i];
  let h = params.size.y;
  let dt = params.solve.x;
  let stride = params.counts.y;
  let kind = particle.flags & FLUID_MASK;
  let fluid = params.fluids[kind];
  let speed = sortedVelocity[i];
  var v = speed.xyz;
  var density = 1.0;
  var blend = vec3f(0.0);
  var pull = vec3f(0.0);
  let count = neighbours[i];
  for (var k = 1u; k <= count; k++) {
    let j = neighbours[k * stride + i];
    let d = particle.pos - predicted[j].pos;
    let r = length(d);
    if (r >= h || r < 1e-7) { continue; }
    let q = r / h;
    let a = 1.0 - q * q;
    let w = a * a * a;
    density += w;
    let s = (1.0 - q) * q;
    var cohesion = 64.0 * s * s * s;
    if (q <= 0.5) { cohesion = 2.0 * cohesion - 1.0; }
    var viscosity = fluid.flow.x;
    var tension = fluid.flow.y;
    let otherKind = predicted[j].flags & FLUID_MASK;
    if (otherKind != kind) {
      // Both sides of a pair take the same numbers, so the exchange keeps its momentum. The harmonic mean is close
      // to the thinner fluid, which therefore runs off the thicker one instead of sticking to it.
      let other = params.fluids[otherKind].flow;
      viscosity = 2.0 * viscosity * other.x / max(viscosity + other.x, 1e-9);
      tension = 0.5 * min(tension, other.y);
    }
    blend += (sortedVelocity[j].xyz - speed.xyz) * (w * viscosity);
    pull -= d * (cohesion * tension / r);
  }
  let slot = sortedSlot[i];
  // At a surface the contact and density corrections may turn and stop a particle freely, but add only
  // so much speed, so that a drag does not fling it. The slot still holds the velocity before them.
  // Fluid in the air is left alone, so that jelly keeps its bounce.
  if ((particle.flags & (NEAR_FABRIC | ON_OBJECT)) != 0u && (particle.flags & SPLATTER) == 0u) {
    // Adhesion is a force, not a correction: a particle at rest may still reach its speed of one substep.
    v = clampLength(v, max(length(particleVelocity[slot].xyz) + params.solve.w, fluid.flow.z * dt));
  }
  v += blend / density + clampLength(pull, 2.0 * fluid.flow.y) * dt;
  // The flags of the contacts are those of this substep only; the next one starts without them.
  particleFlags[slot] = particle.flags & ~(ON_OBJECT | ON_FABRIC | NEAR_FABRIC);
  particlePosition[slot] = vec4f(particle.pos, speed.w);
  particleVelocity[slot] = vec4f(v, density / params.size.w);
  predicted[i].flags = particle.flags | (count << COUNT_SHIFT);
}
