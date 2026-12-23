// Small pictures of the four fluids, lit pixel by pixel from the colour, gloss and transparency that the user has set.

import type { FluidId, Settings } from '../contracts/settings';

type Rgb = readonly [number, number, number];
interface Shape {
  /** Signed distance to the outline, negative inside. x and y run from -1 to 1, with y down. */
  readonly distance: (x: number, y: number) => number;
  /** Distance from the outline at which the surface has reached its full height. */
  readonly round: number;
  readonly height: number;
}

const circle = (x: number, y: number, r: number) => Math.hypot(x, y) - r;
function blend(a: number, b: number, k: number): number {
  const h = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}
/** A round-ended line from the top end to the bottom end, with a radius of its own at each end. */
function taper(x: number, y: number, top: number, bottom: number, topRadius: number, bottomRadius: number): number {
  const t = Math.min(1, Math.max(0, (y - top) / (bottom - top)));
  return Math.hypot(x, y - top - t * (bottom - top)) - (topRadius + (bottomRadius - topRadius) * t ** 1.6);
}

const SHAPES: Readonly<Record<FluidId, Shape>> = {
  // A falling drop.
  ink: { distance: (x, y) => taper(x, y, -0.88, 0.24, 0.02, 0.62), round: 0.62, height: 0.62 },
  // A bead that lies flat, with a smaller one beside it.
  water: {
    distance: (x, y) => Math.min(circle(x + 0.08, (y - 0.12) * 1.12, 0.7), circle(x - 0.66, y + 0.6, 0.2)),
    round: 0.58, height: 0.6,
  },
  // A heavy blob that hangs on its string.
  glue: { distance: (x, y) => blend(taper(x, y, -1.3, 0.1, 0.1, 0.12), circle(x, y - 0.36, 0.52), 0.55), round: 0.42, height: 0.5 },
  // A soft block, narrower at the top.
  jelly: {
    distance: (x, y) => {
      const wide = 0.3 + 0.13 * (y + 0.3);
      const [dx, dy] = [Math.abs(x) - wide, Math.abs(y - 0.1) - 0.24];
      return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - 0.4;
    },
    round: 0.58, height: 0.6,
  },
};

const LIGHT = unit(-0.5, -0.68, 0.62);

function unit(x: number, y: number, z: number): Rgb {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}
const smooth = (from: number, to: number, value: number) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const linear = (hex: string, at: number) => (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2.2;
const rgb = (hex: string): Rgb => [linear(hex, 1), linear(hex, 3), linear(hex, 5)];

/** Paints the fluid on a square canvas, as it would look on `surface`. */
export function paintDrop(canvas: HTMLCanvasElement, fluid: FluidId, settings: Readonly<Settings>, surface: string): void {
  const size = canvas.width;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  const { distance, round, height } = SHAPES[fluid];
  const colour = rgb(settings[`fluid.${fluid}.color`]);
  // As if lit from behind a little, or a clear drop would be a dark hole on a dark surface.
  const behind = rgb(surface).map((value) => 0.45 + 0.55 * value);
  const gloss = settings[`fluid.${fluid}.gloss`];
  const clear = settings[`fluid.${fluid}.transparency`];

  const heightAt = (x: number, y: number) => {
    const t = Math.min(1, Math.max(0, -distance(x, y) / round));
    return height * Math.sqrt(1 - (1 - t) ** 2);
  };
  const pixel = 2 / size;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * pixel - 1;
      const y = (j + 0.5) * pixel - 1;
      const cover = smooth(pixel, -pixel, distance(x, y));
      if (cover === 0) continue;
      const step = pixel;
      const [nx, ny, nz] = unit(
        (heightAt(x - step, y) - heightAt(x + step, y)) / (2 * step),
        (heightAt(x, y - step) - heightAt(x, y + step)) / (2 * step), 1,
      );
      const thick = heightAt(x, y) / height;
      const facing = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
      const lit = 0.38 + 0.75 * Math.max(0, facing);
      // Light that has crossed the drop gathers on the side away from the lamp.
      const gathered = smooth(0.1, 0.75, nx * -LIGHT[0] + ny * -LIGHT[1]) * thick;
      const edge = (1 - nz) ** 2;
      // The lamp is a softbox: a bright window with a clear border when the surface is glossy.
      const [rx, ry] = [2 * nz * nx, 2 * nz * ny];
      const border = 0.05 + 0.5 * (1 - gloss);
      const lamp = smooth(0.24 + border, 0.24 - border, Math.max(Math.abs(rx + 0.55), Math.abs(ry + 0.62) * 0.9))
        * smooth(0.5, 0.8, thick);
      const shine = lamp * (0.2 + 0.8 * gloss) + 0.22 * gloss * smooth(0.75, 0.98, ry) * edge;

      for (let c = 0; c < 3; c++) {
        const body = colour[c]! * lit;
        const through = (behind[c]! * 0.96) * colour[c]! ** (0.35 + 1.5 * thick * (1 - 0.6 * clear)) * (1 - 0.62 * edge);
        const glow = clear * gathered * (0.55 * colour[c]! + 0.12);
        const value = body + (through - body) * clear ** 0.8 + glow;
        image.data[(j * size + i) * 4 + c] = 255 * Math.min(1, value + (1 - value) * Math.min(1, shine)) ** (1 / 2.2);
      }
      image.data[(j * size + i) * 4 + 3] = 255 * cover;
    }
  }
  context.putImageData(image, 0, 0);
}
