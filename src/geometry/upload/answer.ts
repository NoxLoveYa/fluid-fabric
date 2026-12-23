// The worker side of reading an upload, apart from the worker itself so that the unit tests can run it.

import { ObjectLoadError, type ObjectLoadErrorCode, type ObjectMeshData } from '../../contracts/geometry';
import { buildUpload } from './upload';

/** A refused file keeps its code, which a copy of the error to the main thread would lose. */
export type UploadReply =
  | { readonly object: ObjectMeshData }
  | { readonly error: string; readonly code?: ObjectLoadErrorCode };

export async function answerUpload(file: File, post: (reply: UploadReply, transfer: ArrayBuffer[]) => void): Promise<void> {
  try {
    const object = await buildUpload(file);
    const { positions, normals, indices } = object;
    post({ object }, [positions, normals, indices].map((array) => array.buffer as ArrayBuffer));
  } catch (error) {
    post({
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof ObjectLoadError ? error.code : undefined,
    }, []);
  }
}
