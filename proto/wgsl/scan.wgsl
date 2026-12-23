// Exclusive prefix sum of a table whose size is a multiple of 256, in two levels of 256 and a few super
// blocks on top. Each block is summed in workgroup memory: one thread walking it in the storage buffer
// waits for every access and costs more than any solver kernel.

@group(0) @binding(0) var<storage, read_write> data: array<u32>;
// Block sums first, then from SUPER on the sums of 256 block sums.
@group(0) @binding(1) var<storage, read_write> sums: array<u32>;

const SUPER = 512u;

var<workgroup> values: array<u32, 256>;

// Turns `values` into its exclusive prefix sum (Blelloch). Only the last lane gets the total.
fn scanValues(lane: u32) -> u32 {
  for (var step = 1u; step < 256u; step *= 2u) {
    if ((lane + 1u) % (2u * step) == 0u) { values[lane] += values[lane - step]; }
    workgroupBarrier();
  }
  var total = 0u;
  if (lane == 255u) {
    total = values[255];
    values[255] = 0u;
  }
  workgroupBarrier();
  for (var step = 128u; step > 0u; step /= 2u) {
    if ((lane + 1u) % (2u * step) == 0u) {
      let left = values[lane - step];
      values[lane - step] = values[lane];
      values[lane] += left;
    }
    workgroupBarrier();
  }
  return total;
}

@compute @workgroup_size(256)
fn scanBlocks(@builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) lane: u32) {
  let at = block.x * 256u + lane;
  values[lane] = data[at];
  workgroupBarrier();
  let total = scanValues(lane);
  data[at] = values[lane];
  if (lane == 255u) { sums[block.x] = total; }
}

@compute @workgroup_size(256)
fn scanSums(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let at = group.x * 256u + lane;
  values[lane] = sums[at];
  workgroupBarrier();
  let total = scanValues(lane);
  sums[at] = values[lane];
  if (lane == 255u) { sums[SUPER + group.x] = total; }
}

// The tables here have at most two super blocks, so their offsets are summed on the spot.
@compute @workgroup_size(256)
fn addSums(@builtin(global_invocation_id) id: vec3u) {
  var offset = sums[id.x / 256u];
  for (var g = 0u; g < id.x / 65536u; g++) { offset += sums[SUPER + g]; }
  data[id.x] += offset;
}
