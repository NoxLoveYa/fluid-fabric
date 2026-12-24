// On the same grid of 24 and with the same stroke as the icons of the toolbar. The faint line is the axis of a turn, and a band
// around a body is the fabric.

import { svg } from '../dom';

const ICONS = {
  // The top comes toward you.
  tip: '<path d="M2.5 12h4M17.500 12h4" opacity=".5"/><path d="M9.500 19.300c-1.500-1.600-2.300-4.300-2.300-7.300 0-5 2.100-9 4.800-9s4.800 4 4.800 9c0 2.800-.7 5.200-1.700 6.900"/><path d="m18.400 16.800-3.500 2.500-1.900-3.900"/>',
  // The front goes to the right.
  spin: '<path d="M12 2.500v4M12 17.500v4" opacity=".5"/><path d="M4.700 14.500C3.600 13.800 3 12.900 3 12c0-2.700 4-4.800 9-4.800s9 2.100 9 4.800-4 4.800-8.300 4.800"/><path d="m15.700 13.500-3.200 3.200 3.300 3.200"/>',
  // It goes over to the left.
  roll: '<circle class="solid" cx="12" cy="12" r="1.500" opacity=".5"/><path d="M19.700 15.600A8.500 8.500 0 1 0 4.200 15.400"/><path d="m1.500 12.300 2.500 3.500 3.700-2.200"/>',

  // The body with its bands, along each axis. The first one is not decided yet.
  auto: '<g transform="rotate(45 12 12)"><rect x="7.500" y="3" width="9" height="18" rx="4.500" opacity=".45"/><path d="M6 8.200c1.500 1.300 10.500 1.300 12 0M6 12.200c1.500 1.300 10.500 1.300 12 0M6 16.200c1.500 1.300 10.500 1.300 12 0"/></g>',
  y: '<rect x="7.500" y="3" width="9" height="18" rx="4.500" opacity=".45"/><path d="M6 8.200c1.500 1.300 10.500 1.300 12 0M6 12.200c1.500 1.300 10.500 1.300 12 0M6 16.200c1.500 1.300 10.500 1.300 12 0"/>',
  x: '<rect x="3" y="7.500" width="18" height="9" rx="4.500" opacity=".45"/><path d="M8 6c1.300 1.500 1.300 10.500 0 12M12 6c1.300 1.500 1.300 10.500 0 12M16 6c1.300 1.500 1.300 10.500 0 12"/>',
  z: '<circle cx="12" cy="12" r="3" opacity=".45"/><circle cx="12" cy="12" r="5.800"/><circle cx="12" cy="12" r="9"/>',
} as const;

export const importerIcon = (name: keyof typeof ICONS) => svg('0 0 24 24', ICONS[name], 'icon');

/** Bands of fabric around the place where the model will be. They spread for a file that is dragged, and run while it is read. */
export function sleeveDrawing(): SVGSVGElement {
  const wide = [40, 62, 74, 70, 54, 50, 62];
  const half = (sweep: 0 | 1) => wide.map((rx, i) => `<path class="band" style="--i:${i}" d="M${120 - rx} ${46 + i * 25}a${rx} ${rx * 0.24} 0 0 ${sweep} ${rx * 2} 0"/>`).join('');
  return svg('0 0 240 250', `<ellipse class="floor" cx="120" cy="226" rx="70" ry="9"/><g class="far">${half(1)}</g>
    <path class="body" d="M120 22c18 0 25 12 38 32 13 19 25 33 25 53 0 24-21 34-25 53-3 15 8 27 8 43 0 11-20 19-46 19s-46-8-46-19c0-16 11-28 8-43-4-19-25-29-25-53 0-20 12-34 25-53 13-20 20-32 38-32Z"/>
    <g class="near">${half(0)}</g>`, 'sleeve-drawing');
}
