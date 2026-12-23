// What the CPU asks of the torn fabric: a cut, the release of pieces that nothing holds, and mending before an undo.
// Needs grid.wgsl.

@group(0) @binding(1) var<storage, read_write> position: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> previous: array<vec4f>;
@group(0) @binding(3) var<storage, read> anchor: array<vec4f>;
@group(0) @binding(7) var<storage, read> list: array<u32>;      // the count, then the cells to cut
@group(0) @binding(8) var<storage, read> freeMask: array<u32>;  // 1 per vertex of a free piece

@compute @workgroup_size(64)
fn cut(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= list[0]) { return; }
  let v = list[1u + id.x];
  if ((atomicOr(&state[v], DEAD) & DEAD) != 0u) { return; }
  // The hole shows at once, as a line; the threads across it give way over the next half second.
  atomicAnd(&state[v], ~CURL);
  atomicOr(&state[v], YOUNG);
  atomicAdd(&counts[BROKEN], 1u);
  countDeath(position[v].xyz);
}

@compute @workgroup_size(64)
fn release(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount() || freeMask[v] == 0u) { return; }
  let word = atomicLoad(&state[v]);
  // Its age starts at 0, in the bits that held how near a tear it was.
  if ((word & FREE) == 0u) { atomicStore(&state[v], (word & 0x01ffffffu) | FREE); }
}

// Torn fabric goes back to its rest place, so that the restored threads do not yank it there.
@compute @workgroup_size(64)
fn mend(@builtin(global_invocation_id) id: vec3u) {
  let v = id.x;
  if (v >= vertexCount()) { return; }
  let word = atomicLoad(&state[v]);
  if ((word & (OPEN | FREE)) == 0u && (word >> 25u) == 0u) { return; }
  let home = anchor[v].xyz;
  position[v] = vec4f(home, position[v].w);
  previous[v] = vec4f(home, 0.0);
}
