// What one particle does to the maps in one tick: gather.wgsl says where it is, transfer.wgsl how much it leaves
// there, and deposit.wgsl draws it. One record for each particle slot, in the cell order of the last substep.

struct Record {
  uv: vec2f,
  volume: f32,    // of fluid that goes into the maps; between gather and transfer the gap to the fabric
  info: u32,      // fluid (bits 0-1), on the fabric, speck
  normal: vec3f,  // from the fabric to the side of the particle
  slot: u32,      // NONE when there is nothing to do
}

const RECORD_FLUID = 3u;
const RECORD_ON_FABRIC = 4u;
const RECORD_SPECK = 8u;
