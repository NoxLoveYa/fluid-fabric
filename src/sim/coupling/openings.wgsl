// The weave functions of src/contracts/weave.ts, on the GPU. No bindings, so that the parity check can run them.

fn threadHalfWidth(threadThickness: f32, strainU: f32, strainV: f32) -> f32 {
  let stretch = max(0.25, sqrt(max(0.0, strainU * strainV)));
  return min(1.0, threadThickness / (stretch * sqrt(stretch)));
}

// Distance in world units from a point to the edge of the nearest thread. Negative means on a thread.
fn openingClearance(
  tileR: f32, tileA: f32, latex: bool, fineness: f32, netSize: f32, halfWidth: f32, strainU: f32, strainV: f32,
) -> f32 {
  if (latex || tileA > 0.5) { return -0.5 * netSize; }
  return (tileR - halfWidth) * 0.5 * netSize * min(strainU, strainV) / fineness;
}
