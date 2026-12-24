// The main thread side of reading an upload. The loaders are large, and only the worker has them.

import { ObjectLoadError, type ObjectMeshData } from '../../contracts/geometry';
import { askWorker } from '../askWorker';
import type { UploadReply } from './answer';

export async function readUpload(file: File, signal?: AbortSignal): Promise<ObjectMeshData> {
  const worker = new Worker(new URL('./upload.worker.ts', import.meta.url), { type: 'module' });
  const reply = await askWorker<UploadReply>(worker, file, signal);
  if ('object' in reply) return reply.object;
  throw reply.code ? new ObjectLoadError(reply.code, reply.error) : new Error(reply.error);
}
