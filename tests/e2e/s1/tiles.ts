// The weave tiles as the fabric shows them: dark thread on a light ground at each type's own thickness, two repeats
// each way above, and one repeat shaded by thread height below.

import { FABRIC_TYPE_PATCH, FABRIC_TYPES, type FabricType } from '../../../src/contracts/settings';
import { threadHalfWidth, WEAVE_TILE_SIZE, type WeaveTile } from '../../../src/contracts/weave';
import { buildWeaveTile } from '../../../src/geometry/weaveTile';

const PANEL = 244;

export function drawTiles(): string {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#17161a';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = '18px system-ui';
  context.textAlign = 'center';
  FABRIC_TYPES.forEach((type, column) => {
    const tile = buildWeaveTile(type);
    const x = 10 + column * (PANEL + 10);
    context.fillStyle = '#f2eee6';
    context.fillText(type, x + PANEL / 2, 70);
    context.putImageData(appearance(tile, type, 2), x, 100);
    context.putImageData(appearance(tile, type, 1), x, 100 + PANEL + 24);
  });
  return canvas.toDataURL('image/png');
}

function appearance(tile: WeaveTile, type: FabricType, repeats: number): ImageData {
  const half = threadHalfWidth(FABRIC_TYPE_PATCH[type]['fabric.threadThickness']!, 1, 1);
  const image = new ImageData(PANEL, PANEL);
  const soft = (2 * repeats) / PANEL;
  for (let y = 0; y < PANEL; y++) {
    for (let x = 0; x < PANEL; x++) {
      // Two by two samples per pixel.
      const sum = [0, 0, 0];
      for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const) {
        // v runs upward, as on the fabric.
        const u = ((x + dx) / PANEL) * repeats;
        const v = (1 - (y + dy) / PANEL) * repeats;
        const r = sample(tile, u, v, 0);
        const cover = Math.min(1, Math.max(0, 0.5 + (half - r) / soft));
        const height = sample(tile, u, v, 1);
        const filled = sample(tile, u, v, 3);
        // Round yarn: lighter along its middle.
        const round = Math.max(0, 1 - (r / half) ** 2);
        const thread = type === 'latex' ? 40 + 90 * height : 14 + 45 * height + 45 * round * (1 - filled) + filled * (10 + 90 * height);
        const ground = [222, 212, 198];
        ground.forEach((value, k) => (sum[k]! += (value * (1 - cover) + (thread + k * 2) * cover) / 4));
      }
      image.data.set([...sum, 255], (y * PANEL + x) * 4);
    }
  }
  return image;
}

/** Bilinear and repeating, as the texture is sampled. */
function sample({ data }: WeaveTile, u: number, v: number, channel: number): number {
  const size = WEAVE_TILE_SIZE;
  const x = u * size - 0.5;
  const y = v * size - 0.5;
  const at = (i: number, j: number) => data[((((j % size) + size) % size) * size + (((i % size) + size) % size)) * 4 + channel]! / 255;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
}
