// Paints a look as a small picture, on the CPU: the object in its material, the weave around it, and the fluid that is
// poured over it. It needs no graphics device, so a page of them costs no simulation, and a saved look needs no stored image.

import { FLUID_IDS, type HexColor, type Settings } from '../../../contracts/settings';
import { mirror, ROOMS, type Rgb } from './light';
import { buildShape, POINT, POUR_AT, tube, type Patch } from './shapes';
import { coverage, type Weave } from './weaves';

export const WIDTH = 320;
export const HEIGHT = 240;
/** Per pixel: position, normal, way around, way along. */
const LAYERS = POINT;
const EYE = [0.7, 0.95, 2.95] as const;
const FOCAL = HEIGHT / 2 / Math.tan((19.5 * Math.PI) / 180);
/** A real mesh would be too fine to see at this size. */
const COARSER = 1.75;

const length = Math.hypot(...EYE);
const BACK = EYE.map((value) => value / length) as unknown as Rgb;
const flat = Math.hypot(BACK[0], BACK[2]);
const RIGHT: Rgb = [BACK[2] / flat, 0, -BACK[0] / flat];
const UP: Rgb = [BACK[1] * RIGHT[2], BACK[2] * RIGHT[0] - BACK[0] * RIGHT[2], -BACK[1] * RIGHT[0]];
/** The object sits a little below the middle, which leaves room for the stream. */
const MIDDLE_Y = HEIGHT * 0.545;

const linear = (hex: HexColor): Rgb => [1, 3, 5].map((at) => (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2.2) as Rgb;
const within = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (from: number, to: number, value: number) => {
  const t = within((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** The toon style: where one tone ends and the next begins, and what a step into the shadow leaves of each channel. */
const TONES: Readonly<Record<number, readonly number[]>> = { 2: [0.54], 3: [0.58, 0.3], 4: [0.68, 0.46, 0.24], 5: [0.76, 0.58, 0.4, 0.2] };
const SHADOW: Rgb = [0.52, 0.38, 0.62];

/** Dots that grow toward the lower right. 1 is the second colour of the paper. */
const dots = (x: number, y: number) => {
  const [a, b] = [(x + 0.45 * y) / 9, (y - 0.45 * x) / 9];
  const size = 0.62 * smooth(0.35, 1.25, 0.45 * (x / WIDTH) + 0.95 * (y / HEIGHT));
  return Math.min(...[0, 0.5].map((shift) => Math.hypot(a + shift - Math.floor(a + shift) - 0.5, b + shift - Math.floor(b + shift) - 0.5))) < size ? 1 : 0;
};
/** Wedges that point at the middle. */
const rays = (x: number, y: number) => {
  const [a, b] = [x / WIDTH - 0.5, (y / HEIGHT - 0.5) * 0.85];
  const place = (Math.atan2(b, a) / (2 * Math.PI) + 0.5) * 54;
  const odd = (Math.sin(Math.floor(place) * 12.9898) * 43758.5453) % 1;
  return Math.abs(place - Math.floor(place) - 0.5) < 0.9 * (Math.hypot(a, b) - 0.34 - 0.12 * Math.abs(odd)) ? 1 : 0;
};

/** Draws a line where one part ends, or where the object passes in front of itself. */
function ink(pixels: Uint8ClampedArray, parts: Uint8Array, depth: Float32Array, wide: number, colour: HexColor): void {
  const reach = Math.ceil(wide);
  const rgb = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = y * WIDTH + x;
      let near = Infinity;
      for (let v = Math.max(0, y - reach); v <= Math.min(HEIGHT - 1, y + reach); v++) {
        for (let u = Math.max(0, x - reach); u <= Math.min(WIDTH - 1, x + reach); u++) {
          const j = v * WIDTH + u;
          if (parts[j] !== parts[i] || (parts[i] === 1 && Math.abs(depth[i]! - depth[j]!) > 0.16)) near = Math.min(near, Math.hypot(u - x, v - y));
        }
      }
      const cover = within(wide / 2 + 1 - near);
      for (let c = 0; c < 3; c++) pixels[i * 4 + c] = pixels[i * 4 + c]! * (1 - cover) + rgb[c]! * cover;
    }
  }
}

function draw(patches: readonly Patch[], pixels: Float32Array, depth: Float32Array, cover: Uint8Array): void {
  for (const [index, { rows, columns, points }] of patches.entries()) {
    const screen = new Float32Array(rows * columns * 3);
    for (let i = 0; i < rows * columns; i++) {
      const [x, y, z] = [points[i * POINT]!, points[i * POINT + 1]!, points[i * POINT + 2]!];
      const far = length - (x * BACK[0] + y * BACK[1] + z * BACK[2]);
      screen[i * 3] = WIDTH / 2 + (FOCAL * (x * RIGHT[0] + z * RIGHT[2])) / far;
      screen[i * 3 + 1] = MIDDLE_Y - (FOCAL * (x * UP[0] + y * UP[1] + z * UP[2])) / far;
      screen[i * 3 + 2] = far;
    }
    const triangle = (a: number, b: number, c: number) => {
      const [ax, ay, bx, by, cx, cy] = [screen[a * 3]!, screen[a * 3 + 1]!, screen[b * 3]!, screen[b * 3 + 1]!, screen[c * 3]!, screen[c * 3 + 1]!];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-6) return;
      const endY = Math.min(HEIGHT - 1, Math.floor(Math.max(ay, by, cy)));
      const endX = Math.min(WIDTH - 1, Math.floor(Math.max(ax, bx, cx)));
      for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy))); y <= endY; y++) {
        for (let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); x <= endX; x++) {
          const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
          const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
          if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
          const at = y * WIDTH + x;
          const far = screen[a * 3 + 2]! * (1 - u - v) + screen[b * 3 + 2]! * u + screen[c * 3 + 2]! * v;
          if (far >= depth[at]!) continue;
          depth[at] = far;
          cover[at] = index + 1;
          for (let k = 0; k < LAYERS; k++) {
            pixels[at * LAYERS + k] = points[a * POINT + k]! * (1 - u - v) + points[b * POINT + k]! * u + points[c * POINT + k]! * v;
          }
        }
      }
    };
    for (let i = 0; i < rows - 1; i++) {
      for (let j = 0; j < columns - 1; j++) {
        const a = i * columns + j;
        triangle(a, a + 1, a + columns);
        triangle(a + 1, a + columns + 1, a + columns);
      }
    }
  }
}

/** How far the fluid has run down from the place where it lands, by direction: a few long fingers and short gaps. */
function runs(angle: number, thick: number): number {
  const finger = 0.5 + 0.5 * Math.cos(angle * 5 + 1.3 * Math.sin(2 * angle + 0.6));
  return (0.26 + 0.16 * Math.sin(angle * 2 + 1)) * (0.8 + 0.5 * thick) + finger ** (3 - 1.8 * thick) * (0.6 + 0.22 * Math.sin(3 * angle + 2));
}

export function paintLook(canvas: HTMLCanvasElement, settings: Readonly<Settings>): void {
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d')!;
  const count = WIDTH * HEIGHT;
  const kind = settings['object.kind'];
  const fluid = settings['pour.fluid'];
  const own = <K extends 'color' | 'gloss' | 'transparency' | 'viscosity'>(name: K) => settings[`fluid.${fluid}.${name}`];
  const thick = own('viscosity') as number;

  // ---------- what is where ----------

  const body = { pixels: new Float32Array(count * LAYERS), depth: new Float32Array(count).fill(Infinity), cover: new Uint8Array(count) };
  const patches = buildShape(kind);
  draw(patches, body.pixels, body.depth, body.cover);
  const [px, py, pz] = POUR_AT[kind];
  const rope = 0.6 * settings['pour.radius'] + 0.022;
  const stream = { pixels: new Float32Array(count * LAYERS), depth: new Float32Array(count).fill(Infinity), cover: new Uint8Array(count) };
  const line = Array.from({ length: 40 }, (_, i) => [px, py + 1.4 * (1 - i / 39) - 0.02, pz] as const);
  // It gets thinner while it falls, and wide where it lands.
  draw([tube(line, (t) => rope * (1.25 - 0.45 * t + 2.2 * smooth(0.93, 1, t)))], stream.pixels, stream.depth, stream.cover);

  /** Height of the fluid that lies on the surface, in units of its full height. */
  const height = new Float32Array(count);
  const reach = 0.62 + 0.25 * (1 - thick);
  for (let i = 0; i < count; i++) {
    if (body.cover[i] === 0) continue;
    const [x, y, z] = [body.pixels[i * LAYERS]! - px, py - body.pixels[i * LAYERS + 1]!, body.pixels[i * LAYERS + 2]! - pz];
    const side = Math.hypot(x, z);
    if (y < -0.12) continue;
    const left = Math.min((runs(Math.atan2(z, x), thick) - y) / 0.1, (reach - side) / 0.1);
    height[i] = left <= 0 ? 0 : Math.sqrt(1 - (1 - Math.min(1, left)) ** 2);
  }

  // ---------- light ----------

  const room = ROOMS[settings['light.environment']];
  const key = room.lamps[0]!;
  const keyPeak = Math.max(...key.colour);
  const power = 0.36 * settings['light.key'];
  const ambient = settings['light.intensity'];
  const exposure = 2 ** settings['post.exposure'] * 0.92;
  const [bodyColour, fabricColour, fluidColour] = [linear(settings['object.color']), linear(settings['fabric.color']), linear(own('color') as HexColor)];
  const [backA, backB] = [linear(settings['background.colorA']), linear(settings['background.colorB'])];
  const mode = settings['background.mode'];
  const toon = settings['style.mode'] === 'toon';
  const edges = TONES[settings['style.bands']] ?? TONES[3]!;
  // A drawing has no mirror images, and so no metal.
  const metal = toon ? 0 : settings['object.metalness'];
  const weave: Omit<Weave, 'cells'> = { type: settings['fabric.type'], thread: settings['fabric.threadThickness'] };
  const net = settings['fabric.netSize'] * COARSER;
  const sheer = settings['fabric.sheerness'];
  const cells = patches.map(({ points, columns }) => Math.max(3, Math.round(points[(columns - 1) * POINT + 6]! / net)));

  const image = context.createImageData(WIDTH, HEIGHT);
  /** Paper, object or fluid. */
  const parts = new Uint8Array(count);
  const out: Rgb = [0, 0, 0];
  const shine: Rgb = [0, 0, 0];

  /** Light on a matt surface with this normal, for one colour channel. */
  const matt = (nx: number, ny: number, nz: number, c: number, shade: number) => {
    const turned = nx * key.at[0] + ny * key.at[1] + nz * key.at[2];
    if (toon) return SHADOW[c]! ** (edges.filter((edge) => turned * 0.5 + 0.5 < edge).length * (1.8 / edges.length) ** 0.5);
    const facing = Math.max(0, turned);
    const sky = room.above[c]! * (0.5 + 0.5 * ny) + room.below[c]! * (0.5 - 0.5 * ny) + 0.35 * room.level[c]!;
    return power * shade * facing * (key.colour[c]! / keyPeak) + ambient * sky * (0.55 + 0.45 * shade);
  };

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = y * WIDTH + x;

      // The paper, with the soft shadow of the object where the floor begins.
      const t = mode === 'gradient' || mode === 'image' ? y / HEIGHT : 0;
      const under = Math.exp(-(((x - WIDTH * 0.54) / 92) ** 2) - ((y - HEIGHT * 0.955) / 15) ** 2);
      const print = mode === 'grid' ? (x % 20 < 1.4 || y % 20 < 1.4 ? 0.8 : 0) : mode === 'halftone' ? dots(x, y) : mode === 'speedLines' ? rays(x, y) : 0;
      const centre = 1.06 - 0.24 * (((x - WIDTH * 0.4) / WIDTH) ** 2 + ((y - HEIGHT * 0.35) / HEIGHT) ** 2);
      for (let c = 0; c < 3; c++) {
        const paper = backA[c]! + (backB[c]! - backA[c]!) * Math.max(t, print);
        out[c] = toon ? paper * (under > 0.45 && mode !== 'speedLines' ? SHADOW[c]! : 1) : paper * room.wall[c]! * (1 - 0.42 * under) * centre;
      }

      const toEyeOf = (from: Float32Array): Rgb => {
        const [ex, ey, ez] = [EYE[0] - from[i * LAYERS]!, EYE[1] - from[i * LAYERS + 1]!, EYE[2] - from[i * LAYERS + 2]!];
        const far = Math.hypot(ex, ey, ez);
        return [ex / far, ey / far, ez / far];
      };
      /** Adds what a smooth layer mirrors. Returns how much light the layer lets through. */
      const gloss = (nx: number, ny: number, nz: number, eye: Rgb, roughness: number, base: number, strength: number) => {
        const facing = Math.max(0, nx * eye[0] + ny * eye[1] + nz * eye[2]);
        if (toon) {
          // One hard white shape where the lamp is.
          shine.fill(1);
          const towards = [0, 1, 2].reduce((sum, k) => sum + (2 * facing * [nx, ny, nz][k]! - eye[k]!) * key.at[k]!, 0);
          return strength > 0.25 && towards > 0.94 ? 1 : 0;
        }
        const share = strength * (base + (1 - base) * (1 - facing) ** 5 * (1 - 0.6 * roughness));
        shine[0] = shine[1] = shine[2] = 0;
        mirror(room, 2 * facing * nx - eye[0], 2 * facing * ny - eye[1], 2 * facing * nz - eye[2], roughness, 1, shine);
        return share;
      };
      /** Lays fluid with this normal over what is there. `depth` is 0 for a thin film and 1 for a full body. */
      const lay = (nx: number, ny: number, nz: number, eye: Rgb, depth: number, cover: number) => {
        const clear = (own('transparency') as number) ** 0.8;
        const share = gloss(nx, ny, nz, eye, 0.04 + 0.5 * (1 - (own('gloss') as number)), 0.06, 0.35 + 0.65 * (own('gloss') as number));
        const rim = 1 - Math.max(0, nx * eye[0] + ny * eye[1] + nz * eye[2]);
        for (let c = 0; c < 3; c++) {
          const milk = fluidColour[c]! * matt(nx, ny, nz, c, 1);
          // Clear fluid darkens at its border, and gathers light on the side away from the lamp.
          const through = out[c]! * fluidColour[c]! ** (0.25 + 0.9 * depth) * (1 - 0.5 * rim * rim) + fluidColour[c]! * 0.16 * depth * rim * power;
          const wet = (milk * (1 - clear) + through * clear) * (1 - share) + shine[c]! * share;
          out[c] = out[c]! + (wet - out[c]!) * cover;
        }
      };

      if (body.cover[i] !== 0) {
        const p = body.pixels;
        const o = i * LAYERS;
        const eye = toEyeOf(p);
        const size = Math.hypot(p[o + 3]!, p[o + 4]!, p[o + 5]!) || 1;
        const [nx, ny, nz] = [p[o + 3]! / size, p[o + 4]! / size, p[o + 5]! / size];
        const facing = Math.max(0.02, nx * eye[0] + ny * eye[1] + nz * eye[2]);
        // Closer to the floor and to the middle there is less light.
        const shade = 0.62 + 0.38 * smooth(-0.95, 0.35, p[o + 1]!);
        const around = cells[body.cover[i]! - 1]!;
        const patch = patches[body.cover[i]! - 1]!;
        const whole = patch.points[(patch.columns - 1) * POINT + 6]!;
        const pixel = body.depth[i]! / FOCAL / (whole / around) / Math.max(0.3, facing);
        const of = { ...weave, cells: [around, around / whole] as const };
        const [u, v] = [p[o + 6]! / whole, p[o + 7]!];
        const thread = coverage(of, u, v, pixel);
        const underThread = weave.type === 'latex' ? 0 : coverage(of, u + 0.16 / around, v + (0.2 * whole) / around, pixel);

        // Object: matt or metal, and a clear coat over it.
        const rough = settings['object.roughness'];
        const inShade = shade * (1 - 0.5 * underThread * (1 - sheer));
        const share = gloss(nx, ny, nz, eye, rough, 0.045, 1 - 0.7 * rough);
        for (let c = 0; c < 3; c++) {
          const own = bodyColour[c]!;
          const plain = own * matt(nx, ny, nz, c, inShade) * (1 - share) + shine[c]! * share;
          const metallic = shine[c]! * (own + (1 - own) * (1 - facing) ** 5) * inShade * (0.75 + 0.35 * ambient);
          out[c] = plain + (metallic - plain) * metal;
        }
        const coat = settings['object.clearcoat'];
        if (coat > 0) {
          const over = gloss(nx, ny, nz, eye, 0.05, 0.05, coat);
          for (let c = 0; c < 3; c++) out[c] = out[c]! * (1 - over) + shine[c]! * over;
        }

        // Fabric: sheer cloth closes toward the outline, where one looks along it.
        const solid = weave.type === 'nylon' ? within((1 - sheer) * 0.62 + 0.5 * (1 - facing) ** 1.6 + 0.12)
          : weave.type === 'fishnet' ? 1 : 1 - 0.75 * sheer;
        const cloth = thread * solid;
        const sheen = settings['fabric.sheen'];
        const satin = weave.type === 'latex' ? gloss(nx, ny, nz, eye, 0.12, 0.06, sheen) : gloss(nx, ny, nz, eye, 0.55, 0.03, sheen);
        const relief = weave.type === 'knit' ? 0.5 + 0.5 * within((thread - 0.45) / 0.55) : 1;
        for (let c = 0; c < 3; c++) {
          const lit = fabricColour[c]! * matt(nx, ny, nz, c, shade) * relief * (1 - satin) + shine[c]! * satin
            + 0.12 * sheen * fabricColour[c]! * (1 - facing) ** 2;
          out[c] = out[c]! + (lit - out[c]!) * cloth;
        }

        // Fluid that lies on it: the border is round, so the normal leans away from the slope of the height.
        const h = height[i]!;
        if (h > 0) {
          const slope = (a: number, b: number) => (body.cover[a] && body.cover[b] ? (height[a]! - height[b]!) * 0.75 : 0);
          const right = slope(Math.max(0, i - 1), Math.min(count - 1, i + 1));
          const up = slope(Math.min(count - 1, i + WIDTH), Math.max(0, i - WIDTH));
          const lean = [0, 1, 2].map((k) => [nx, ny, nz][k]! + RIGHT[k]! * right * 1.6 + UP[k]! * up * 1.6);
          const n = Math.hypot(lean[0]!, lean[1]!, lean[2]!);
          lay(lean[0]! / n, lean[1]! / n, lean[2]! / n, eye, 0.35 + 0.5 * h * (0.4 + 0.6 * thick), within(h * 2.2));
        }
      }
      parts[i] = body.cover[i] === 0 ? 0 : height[i]! > 0 ? 2 : 1;
      if (stream.cover[i] !== 0 && stream.depth[i]! < body.depth[i]! + 0.02) {
        parts[i] = 2;
        const p = stream.pixels;
        const o = i * LAYERS;
        lay(p[o + 3]!, p[o + 4]!, p[o + 5]!, toEyeOf(p), 0.7, 1);
      }

      for (let c = 0; c < 3; c++) {
        // Up to 0.76 colours stay as they are. Above it they bend toward white.
        const value = out[c]! * exposure;
        const shown = toon ? Math.min(1, out[c]!) : value < 0.76 ? value : 1 - 0.0576 / (value - 0.76 + 0.24);
        image.data[i * 4 + c] = 255 * shown ** (1 / 2.2);
      }
      image.data[i * 4 + 3] = 255;
    }
  }
  if (toon) ink(image.data, parts, body.depth, settings['style.outline'] * 3.4, settings['style.outlineColor']);
  context.putImageData(image, 0, 0);
}

/** One picture shows one fluid, so only these settings can change it. */
export const showsIn = (key: string) => !/^(quality|tool|world)\./.test(key) && !FLUID_IDS.some((id) => key.startsWith(`fluid.${id}.st`));
