// Reads an uploaded model off the main thread: a large file takes seconds.

import { answerUpload } from './answer';

addEventListener('message', ({ data }: MessageEvent<File>) =>
  answerUpload(data, (reply, transfer) => postMessage(reply, { transfer })));
