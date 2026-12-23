// Builds the weave tile of every fabric type off the main thread: together they take 0.3 s, mostly the lace.

import { FABRIC_TYPES } from '../../contracts/settings';
import { buildWeaveTile } from '../../geometry/weaveTile';

const layers = FABRIC_TYPES.map((type) => new Uint8Array(buildWeaveTile(type).data));
postMessage(layers, { transfer: layers.map((layer) => layer.buffer) });
