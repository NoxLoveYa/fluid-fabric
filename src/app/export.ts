// Pictures and videos of the canvas, without the interface.

/** Where a browser can write WebM, that comes first. Safari knows only MP4. */
const VIDEO_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'] as const;
const VIDEO_BITS_PER_SECOND = 16_000_000;
/** The video waits in memory until it is complete, about 2 MB for each second. */
export const VIDEO_MAX_SECONDS = 180;

/** `draw` renders the canvas, which can be read only in the task that drew it. */
export function photograph(canvas: HTMLCanvasElement, draw: () => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    draw();
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be written.'))), 'image/png');
  });
}

export interface Video {
  readonly blob: Blob;
  readonly seconds: number;
}

export class Recording {
  private readonly recorder: MediaRecorder;
  private readonly started = performance.now();
  /** Resolves when the recording has ended, for whatever reason. */
  readonly done: Promise<Video>;

  /** Throws when the browser cannot record. */
  constructor(canvas: HTMLCanvasElement) {
    const mimeType = VIDEO_TYPES.find((type) => globalThis.MediaRecorder?.isTypeSupported(type));
    if (!mimeType) throw new Error('This browser cannot record video.');
    const stream = canvas.captureStream(60);
    this.recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: VIDEO_BITS_PER_SECOND });
    const parts: Blob[] = [];
    this.recorder.addEventListener('dataavailable', ({ data }) => parts.push(data));
    this.done = new Promise((resolve, reject) => {
      this.recorder.addEventListener('stop', () => {
        const { seconds } = this;
        for (const track of stream.getTracks()) track.stop();
        const type = mimeType.split(';')[0]!;
        finish(new Blob(parts, { type }), seconds).then((blob) => resolve({ blob, seconds }), reject);
      });
    });
    this.recorder.start(1000);
  }

  get seconds(): number {
    return (performance.now() - this.started) / 1000;
  }

  stop(): void {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
  }
}

/** The recorder writes the file while it runs, so the length is missing at its start. Players need it to jump around. */
async function finish(blob: Blob, seconds: number): Promise<Blob> {
  if (blob.type !== 'video/webm') return blob;
  const head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
  const { start, end, bytes } = durationPatch(head, seconds * 1000) ?? { start: 0, end: 0, bytes: new Uint8Array() };
  return new Blob([blob.slice(0, start), bytes, blob.slice(end)], { type: blob.type });
}

/**
 * The new `Info` element of a WebM file, and which bytes it replaces. Null when the file already has a length or is
 * built in another way. The times in the file are in milliseconds.
 */
export function durationPatch(head: Uint8Array, milliseconds: number): { start: number; end: number; bytes: Uint8Array<ArrayBuffer> } | null {
  const start = head.findIndex((_, i) => head[i] === 0x15 && head[i + 1] === 0x49 && head[i + 2] === 0xa9 && head[i + 3] === 0x66);
  if (start < 0) return null;
  // The size of an element is a number whose leading zeros tell how many bytes it has.
  const first = head[start + 4]!;
  const width = Math.clz32(first) - 23;
  if (width > 8) return null;
  let size = first & (0xff >> width);
  for (let i = 1; i < width; i++) size = size * 256 + head[start + 4 + i]!;
  const from = start + 4 + width;
  const end = from + size;
  if (end > head.length) return null;
  for (let at = from; at < end;) {
    const idWidth = Math.clz32(head[at]!) - 23;
    const sizeWidth = Math.clz32(head[at + idWidth]!) - 23;
    if (sizeWidth !== 1) return null;
    if (head[at] === 0x44 && head[at + 1] === 0x89) return null;
    at += idWidth + 1 + (head[at + idWidth]! & 0x7f);
  }
  const bytes = new Uint8Array(4 + 4 + size + 11);
  const view = new DataView(bytes.buffer);
  bytes.set(head.subarray(start, start + 4));
  view.setUint32(4, 0x10000000 | (size + 11));
  bytes.set(head.subarray(from, end), 8);
  bytes.set([0x44, 0x89, 0x88], 8 + size);
  view.setFloat64(8 + size + 3, milliseconds);
  return { start, end, bytes };
}

export function download(blob: Blob, extension: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
  link.download = `fluid-fabric-${now.toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '')}.${extension}`;
  link.click();
  // The browser needs the address until it has started to write.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
