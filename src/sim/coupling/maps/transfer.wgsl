// Mass goes from the particles into the maps: a resting particle gives it up bit by bit, a hard hit throws a speck, a
// speck leaves all of its mass where it lands, and at a fine weave most of a particle soaks in and the rest comes out on
// the other side. The fabric takes it up a little off the particle (uneven.wgsl). Needs the common.wgsl of the maps,
// records.wgsl and uneven.wgsl. The flag bits are those of the fluid.

@group(0) @binding(1) var<storage, read_write> particlePosition: array<vec4f>;  // position, mass share; 0 is dead
@group(0) @binding(2) var<storage, read_write> particleVelocity: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> particleFlags: array<u32>;
@group(0) @binding(21) var<storage, read_write> records: array<Record>;
@group(0) @binding(22) var<storage, read_write> deposits: array<Record>;  // those that leave something, packed
@group(0) @binding(23) var<storage, read_write> draw: array<atomic<u32>, 4>;  // vertices of a disc, deposits

const SIDE_MASK = 12u;
const CROSSED = 256u;
const SPLATTER = 4096u;
/** Hit the fabric fast: set by the friction of the contact, cleared here. */
const HIT = 8192u;
/** Soaks through a fine weave: set by the contact, cleared here. */
const SEEPING = 16384u;
/** A particle with less than this share of its mass is gone. */
const GONE = 0.15;
/** A speck takes this share with it, the rest stays where the particle hit. */
const SPECK_MASS = 0.2;
/** Share of a particle that stays in a fine weave when it soaks through. */
const SEEP_STAYS = 0.75;
const SOAK_TICKS = 8u;

@compute @workgroup_size(64)
fn transfer(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= maps.counts.x) { return; }
  var record = records[i];
  if (record.slot == 0xffffffffu) { return; }
  let slot = record.slot;
  let gap = record.volume;
  record.volume = 0.0;
  var flags = particleFlags[slot];
  var p = particlePosition[slot];
  var mass = p.w;
  var out = 0.0;
  if (mass > 0.0 && (record.info & RECORD_ON_FABRIC) != 0u) {
    let n = record.normal;
    let radius = maps.step.w;
    let random = slot * 7919u + maps.counts.y;
    if ((flags & SPLATTER) != 0u) {
      // Not while it still flies away from the hit that threw it.
      if (dot(particleVelocity[slot].xyz, n) <= 0.05) {
        out = mass;
        mass = 0.0;
        record.info |= RECORD_SPECK;
      }
    } else if ((flags & HIT) != 0u && mass * SPECK_MASS >= GONE
        && hash(random) < maps.fluids[record.info & RECORD_FLUID].rates.w) {
      out = mass * (1.0 - SPECK_MASS);
      mass *= SPECK_MASS;
      flags |= SPLATTER;
      let turn = vec3f(hash(random + 1u), hash(random + 2u), hash(random + 3u)) - 0.5;
      let across = normalize(cross(n, turn) + vec3f(1e-6, 0.0, 0.0));
      let throwing = n * (0.25 + 0.35 * hash(random + 4u)) + across * (0.25 + 0.65 * hash(random + 5u));
      particleVelocity[slot] = vec4f(throwing, particleVelocity[slot].w);
      p = vec4f(p.xyz + n * radius, p.w);
    } else if ((flags & SEEPING) != 0u) {
      out = mass * SEEP_STAYS;
      mass -= out;
      p = vec4f(p.xyz - n * (gap + radius), p.w);
      let side = (flags & SIDE_MASK) >> 2u;
      flags = (flags & ~SIDE_MASK) | ((3u - side) << 2u) | CROSSED;
    } else if ((slot + maps.counts.y) % SOAK_TICKS == 0u) {
      out = mass * maps.step.z;
      mass -= out;
    }
    if (mass < GONE && mass > 0.0 && (flags & SPLATTER) == 0u) {
      out += mass;
      mass = 0.0;
    }
  }
  particlePosition[slot] = vec4f(p.xyz, mass);
  particleFlags[slot] = flags & ~(HIT | SEEPING);
  if (out > 0.0) {
    record.volume = out * maps.world.z;
    record.uv = uneven(record.uv);
    deposits[atomicAdd(&draw[1], 1u)] = record;
  }
}
