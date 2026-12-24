// One request to a worker of its own. Uploaded files are untrusted, so the worker is ended when it takes too long.

/** A model that takes longer than this to read or to prepare is turned down. */
const LIMIT_MS = 30_000;

export function askWorker<Reply>(worker: Worker, request: unknown, signal?: AbortSignal): Promise<Reply> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<Reply>((resolve, reject) => {
    // Thrown here, it rejects, and the worker is ended without having had the request.
    signal?.throwIfAborted();
    signal?.addEventListener('abort', () => reject(signal.reason));
    timer = setTimeout(() => reject(new Error('This model is too complex. Simplify it or join its parts.')), LIMIT_MS);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => resolve(data);
    worker.onerror = (event) => reject(new Error(event.message || 'the geometry worker failed'));
    worker.postMessage(request);
  }).finally(() => {
    clearTimeout(timer);
    worker.terminate();
  });
}
