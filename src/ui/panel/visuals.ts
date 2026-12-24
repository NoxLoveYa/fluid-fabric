// Small pictures inside the choices, so that a fabric or a pattern is chosen by its look and not by its name.

import type { SettingKey } from '../../contracts/settings';
import { el, svg } from '../dom';
import { icon, type IconName } from '../icons';

const star = 'M0-5 1.3-1.6 4.9-1.5 2 .7 3 4.2 0 2.2-3 4.2-2 .7-4.9-1.5-1.3-1.6Z';
const grid = (step: number, size: number, draw: (x: number, y: number) => string) => {
  let out = '';
  for (let y = 0; y <= size; y += step) for (let x = 0; x <= size; x += step) out += draw(x, y);
  return out;
};

/** Every swatch is 48 units square and fills its button. */
const SWATCHES: Readonly<Record<string, string>> = {
  'fabric.type.fishnet': `<path stroke-width="1.7" d="${grid(12, 48, (x, y) => `M${x - 6} ${y - 6}l12 12M${x + 6} ${y - 6}l-12 12`)}"/>`,
  'fabric.type.nylon': `<rect class="fill" width="48" height="48" opacity=".45"/><path stroke-width=".8" opacity=".8" d="${grid(3, 48, (x, y) => (y === 0 ? `M${x} 0v48` : ''))}"/><path stroke-width=".4" opacity=".7" d="${grid(3, 48, (x, y) => (x === 0 ? `M0 ${y}h48` : ''))}"/>`,
  'fabric.type.lace': `<path stroke-width=".7" opacity=".8" d="${grid(6, 48, (x, y) => `M${x} ${y - 3}l3 3-3 3-3-3Z`)}"/>${[[12, 12], [36, 36]].map(([x, y]) => `<g transform="translate(${x} ${y})">${[0, 60, 120, 180, 240, 300].map((turn) => `<ellipse class="fill" cy="-6" rx="3" ry="4.5" transform="rotate(${turn})"/>`).join('')}<circle r="2.2" style="fill:var(--surface)"/></g>`).join('')}`,
  'fabric.type.knit': `<path stroke-width="3.4" d="${grid(8, 56, (x, y) => `M${x - 3.2} ${y - 4}l3.2 6 3.2-6`)}"/>`,
  'fabric.type.latex': '<rect class="fill" width="48" height="48"/><path d="M-4 40 40-4h11L-4 51Z" style="fill:var(--surface);stroke:none" opacity=".34"/><path d="M12 48 48 12v4L16 48Z" style="fill:var(--surface);stroke:none" opacity=".6"/>',
  'decal.none': '<path d="M15 33 33 15" stroke-width="1.5" opacity=".6"/><circle cx="24" cy="24" r="12.7" stroke-width="1.5" opacity=".6"/>',
  'decal.stripes': '<path stroke-width="6" d="M-6 18 18-6M-6 34 34-6M-2 46 46-2M14 46 46 14M30 46 46 30"/>',
  'decal.dots': grid(12, 48, (x, y) => `<circle class="fill" cx="${x}" cy="${y}" r="3.4"/>`),
  'decal.stars': [[13, 13], [35, 14], [24, 25], [12, 36], [36, 37]].map(([x, y]) => `<path class="fill" transform="translate(${x} ${y}) scale(1.15)" d="${star}"/>`).join(''),
  'decal.swirl': '<path stroke-width="4" stroke-linecap="round" d="M24 24c0-3 4-3 4 .5 0 5-9 5-9-1 0-8 14-8 14 1.5 0 11-20 10-20-2C13 8 38 6 39 24"/>',
};

const OBJECTS: Readonly<Record<string, IconName>> = {
  knot: 'knot', sphere: 'sphere', vase: 'vase', balloonDog: 'balloonDog', statue: 'statue',
  dragon: 'dragon', koi: 'koi', crystals: 'crystals', seashell: 'seashell', teapot: 'teapot', star: 'star', upload: 'upload',
};

/** The picture of an option, or null when its name says enough. */
export function visualOf(key: SettingKey, option: string): Element | null {
  if (key === 'object.kind') return icon(OBJECTS[option]!);
  if (key === 'light.environment' || key === 'background.mode') {
    return el('span', { class: `scene-swatch ${option}`, 'aria-hidden': 'true' });
  }
  const content = SWATCHES[key.startsWith('decal.') ? `decal.${option}` : `${key}.${option}`];
  return content ? svg('0 0 48 48', content, 'swatch') : null;
}
