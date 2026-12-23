// The link: `#s=1.<payload>`, where the payload is the JSON of the differences, deflated and in base64url.

import { SHARE_VERSION } from '../contracts/persistence';
import type { Settings, SettingsPatch } from '../contracts/settings';
import { cleanPatch, differences } from './persistence';

const PREFIX = `#s=${SHARE_VERSION}.`;
/** All settings at once need about 2,500 characters. A link beyond these limits was not made here. */
const MAX_PAYLOAD = 16_384;
const MAX_JSON_BYTES = 65_536;

/** The part of the address from the # on. */
export async function encodeLink(settings: Readonly<Settings>): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(differences(settings)));
  const packed = await collect(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw')));
  return PREFIX + btoa(String.fromCharCode(...packed)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Null when the address holds no look at all, and 'damaged' when it holds one that cannot be read. */
export async function decodeLink(hash: string): Promise<SettingsPatch | 'damaged' | null> {
  if (!hash.startsWith('#s=')) return null;
  const payload = hash.slice(PREFIX.length);
  if (!hash.startsWith(PREFIX) || payload.length > MAX_PAYLOAD) return 'damaged';
  try {
    const packed = Uint8Array.from(atob(payload.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
    const json = await collect(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')), MAX_JSON_BYTES);
    const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
    return typeof input === 'object' && input !== null && !Array.isArray(input) ? cleanPatch(input) : 'damaged';
  } catch {
    return 'damaged';
  }
}

/** Stops at the limit, so that a small link cannot unpack into something huge. */
async function collect(stream: ReadableStream<Uint8Array>, limit = Infinity): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new RangeError('The link unpacks into too much');
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
