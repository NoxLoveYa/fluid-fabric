// The worker that the CPU simulation runs in.

import { createHost } from './host';
import type { ToWorker } from './protocol';

const handle = createHost((message, transfer) => postMessage(message, { transfer }));
onmessage = ({ data }: MessageEvent<ToWorker>) => handle(data);
