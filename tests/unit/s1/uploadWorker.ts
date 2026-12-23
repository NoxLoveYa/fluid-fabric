// Node cannot start the upload worker. This stands in for it: its handler, with the reply moved as a browser does it.

import { answerUpload } from '../../../src/geometry/upload/answer';

export class UploadWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror = null;

  postMessage(file: File): void {
    void answerUpload(file, (reply, transfer) => this.onmessage?.({ data: structuredClone(reply, { transfer }) } as MessageEvent));
  }

  terminate(): void {}
}
