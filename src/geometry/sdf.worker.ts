// Builds the distance field and the fabric grid of an object off the main thread.

import type { RestStateReply, RestStateRequest } from './restState';
import { buildDistanceField } from './distanceField';
import { buildFabricGrid } from './fabricGrid';
import { outerSurface } from './mesh/outer';

addEventListener('message', ({ data: { object, cells, resolution } }: MessageEvent<RestStateRequest>) => {
  let reply: RestStateReply;
  const transfer: ArrayBuffer[] = [];
  try {
    const started = performance.now();
    const surface = outerSurface(object);
    const field = buildDistanceField(object, resolution, surface);
    const fieldDone = performance.now();
    const grid = buildFabricGrid(object, field, cells, surface);
    const milliseconds = { field: fieldDone - started, grid: performance.now() - fieldDone };
    reply = { state: { field, grid, milliseconds } };
    transfer.push(field.data.buffer as ArrayBuffer, grid.positions.buffer, grid.rest.buffer);
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  postMessage(reply, { transfer });
});
