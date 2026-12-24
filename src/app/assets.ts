// The user's own files. They are checked and decoded here, kept in this browser, and never sent anywhere.

import {
  ObjectLoadError, UPLOAD_FORMATS, UPLOAD_MAX_BYTES, UPLOAD_MAX_TRIANGLES, type ModelPlacement, type ObjectLoadErrorCode,
} from '../contracts/geometry';
import type { AssetSlot } from '../contracts/persistence';
import { cleanPlacement } from './placement';

export type ImageSlot = Exclude<AssetSlot, 'objectModel'>;
export const SLOTS: readonly AssetSlot[] = ['objectModel', 'backgroundImage', 'objectDecal', 'fabricDecal'];
/** A photo from a phone has up to 12,000 pixels on a side, and more than this shows no difference on the screen. */
const IMAGE_SIDE = 4096;
const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/gif'];
export const ACCEPT: Readonly<Record<'model' | 'image', string>> = {
  model: UPLOAD_FORMATS.map((format) => `.${format}`).join(), image: IMAGE_TYPES.join(),
};
/** As it is said in a sentence. */
export const FORMAT_LIST = new Intl.ListFormat('en-GB', { type: 'disjunction' }).format(UPLOAD_FORMATS.map((format) => format.toUpperCase()));

/** A file that cannot be used. The message is for the user. */
export class FileProblem extends Error {}

export function kindOf({ name, type }: Pick<File, 'name' | 'type'>): 'model' | 'image' | null {
  if (UPLOAD_FORMATS.some((format) => name.toLowerCase().endsWith(`.${format}`))) return 'model';
  return IMAGE_TYPES.includes(type) ? 'image' : null;
}

/** Turns down what cannot fit the place, before anything is read. */
export function checkFile(slot: AssetSlot, file: Pick<File, 'name' | 'type' | 'size'>): void {
  const wanted = slot === 'objectModel' ? 'model' : 'image';
  if (kindOf(file) !== wanted) {
    throw new FileProblem(wanted === 'model'
      ? `This is not a model the app can read. Use ${FORMAT_LIST}.`
      : 'This is not a picture the app can read. Use PNG, JPEG, WebP, AVIF or GIF.');
  }
  if (file.size === 0) throw new FileProblem('This file is empty.');
  if (file.size > UPLOAD_MAX_BYTES) {
    throw new FileProblem(`This file has ${Math.ceil(file.size / 2 ** 20)} MB. The limit is ${UPLOAD_MAX_BYTES / 2 ** 20} MB.`);
  }
}

const MODEL_PROBLEMS: Readonly<Record<ObjectLoadErrorCode, string>> = {
  'unsupported-format': 'The app cannot read this kind of file. An FBX file has to be version 7.0 or newer. Export the model as a GLB file instead.',
  'too-large': `This model is too large. The limit is ${UPLOAD_MAX_BYTES / 2 ** 20} MB, or 100 MB for a text FBX file, and its data must not unpack to much more.`,
  'too-many-triangles': `This model has too many triangles. Simplify it to ${UPLOAD_MAX_TRIANGLES.toLocaleString('en')} or fewer in a 3D program first.`,
  empty: 'This file holds no surface that the fabric could cover. Points alone are not enough.',
  'parse-failed': 'This model could not be read. It is damaged, or it needs other files beside it. Export it again as one GLB file with everything inside.',
};
export function describeFileProblem(error: unknown): string {
  if (error instanceof ObjectLoadError) return MODEL_PROBLEMS[error.code];
  return error instanceof Error ? error.message : String(error);
}

export async function readImage(file: Blob): Promise<ImageBitmap> {
  let bitmap: ImageBitmap;
  try {
    // Premultiplied, or the black of transparent pixels would be mixed into the edges around them.
    bitmap = await createImageBitmap(file, { premultiplyAlpha: 'premultiply' });
  } catch {
    throw new FileProblem('This picture is damaged, or too large to open.');
  }
  const scale = IMAGE_SIDE / Math.max(bitmap.width, bitmap.height);
  if (scale >= 1) return bitmap;
  const smaller = await createImageBitmap(bitmap, {
    resizeWidth: Math.max(1, Math.round(bitmap.width * scale)), resizeHeight: Math.max(1, Math.round(bitmap.height * scale)), resizeQuality: 'high',
    premultiplyAlpha: 'premultiply',
  });
  bitmap.close();
  return smaller;
}

// ---------- the store ----------

const OPEN_MS = 2000;

/** One file for each place, in memory, and in IndexedDB for the next visit where the browser allows it. */
export class AssetFiles {
  private readonly files = new Map<AssetSlot, File>();
  private placed: ModelPlacement | undefined;
  private database: Promise<IDBDatabase> | null = null;

  get(slot: AssetSlot): File | undefined {
    return this.files.get(slot);
  }
  /** How the user put the model. A model that an older version kept has none. */
  get placement(): ModelPlacement | undefined {
    return this.placed;
  }

  /** Brings back the files of the last visit. Without storage there are none. */
  async restore(): Promise<void> {
    try {
      const found = await Promise.all(SLOTS.map((slot) => this.request<unknown>('readonly', (store) => store.get(slot))));
      // A file that was chosen in the meantime is newer.
      found.forEach((kept, i) => {
        const slot = SLOTS[i]!;
        const { file, placement } = kept instanceof File ? { file: kept, placement: undefined } : (kept ?? {}) as Record<string, unknown>;
        if (!(file instanceof File) || this.files.has(slot)) return;
        this.files.set(slot, file);
        if (slot === 'objectModel') this.placed = cleanPlacement(placement);
      });
    } catch {
      // Private windows and strict settings block the storage. The app works without it.
    }
  }

  /** False when the file will be gone after a reload. */
  async put(slot: AssetSlot, file: File, placement?: ModelPlacement): Promise<boolean> {
    this.files.set(slot, file);
    if (slot === 'objectModel') this.placed = placement;
    try {
      await this.request('readwrite', (store) => store.put(placement ? { file, placement } : file, slot));
      return true;
    } catch {
      return false;
    }
  }

  async remove(slot: AssetSlot): Promise<void> {
    this.files.delete(slot);
    if (slot === 'objectModel') this.placed = undefined;
    await this.request('readwrite', (store) => store.delete(slot)).catch(() => {});
  }

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open('fluid-fabric', 1);
      // Blocked storage can leave the request without any answer, and the start waits for it.
      const late = setTimeout(() => {
        // The next use asks again, in case it was only slow.
        this.database = null;
        reject(new Error('The storage does not answer'));
      }, OPEN_MS);
      const settled = (settle: () => void) => () => {
        clearTimeout(late);
        settle();
      };
      opening.onupgradeneeded = () => opening.result.createObjectStore('assets');
      opening.onsuccess = settled(() => resolve(opening.result));
      opening.onerror = settled(() => reject(opening.error));
    });
  }

  private async request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    this.database ??= this.open();
    const transaction = (await this.database).transaction('assets', mode);
    const request = run(transaction.objectStore('assets'));
    return new Promise((resolve, reject) => {
      // The disk can be full at the very end, so a write counts only when its transaction is complete.
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  }
}
