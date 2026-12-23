// Exclusive prefix sum of a power-of-two table in three levels of 256. One thread sums one block,
// which needs no workgroup memory. The block sums run 32 to a group, so that they fill the lanes of a GPU.

@group(0) @binding(0) var<storage, read_write> data: array<u32>;
// Block sums first, then from SUPER on the sums of 256 block sums.
@group(0) @binding(1) var<storage, read_write> sums: array<u32>;

const SUPER = 512u;

@compute @workgroup_size(32)
fn scanBlocks(@builtin(global_invocation_id) block: vec3u) {
  if (block.x >= arrayLength(&data) / 256u) { return; }
  let first = block.x * 256u;
  var total = 0u;
  for (var i = first; i < first + 256u; i++) {
    let value = data[i];
    data[i] = total;
    total += value;
  }
  sums[block.x] = total;
}

@compute @workgroup_size(1)
fn scanSums(@builtin(workgroup_id) group: vec3u) {
  let blocks = arrayLength(&data) / 256u;
  let first = group.x * 256u;
  var total = 0u;
  for (var i = first; i < min(first + 256u, blocks); i++) {
    let value = sums[i];
    sums[i] = total;
    total += value;
  }
  sums[SUPER + group.x] = total;
}

// Turns the super sums into offsets and adds them to the block sums.
@compute @workgroup_size(1)
fn spreadSums() {
  let blocks = arrayLength(&data) / 256u;
  var total = 0u;
  for (var g = 0u; g * 256u < blocks; g++) {
    for (var i = g * 256u; i < min((g + 1u) * 256u, blocks); i++) {
      sums[i] += total;
    }
    total += sums[SUPER + g];
  }
}

@compute @workgroup_size(256)
fn addSums(@builtin(global_invocation_id) id: vec3u) {
  data[id.x] += sums[id.x / 256u];
}
