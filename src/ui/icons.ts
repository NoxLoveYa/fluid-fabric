// All icons are drawn for this app on a grid of 24 with one stroke. The tools share one idea: a line is the fabric.

import type { UiTool } from '../contracts/testHook';
import { svg } from './dom';

const ICONS = {
  // A tipped beaker, and the drop that leaves it.
  pour: '<path d="M10.2 3.2 19.8 8.7M18.4 7.9l-4 6.9a2.6 2.6 0 0 1-3.6 1l-3.3-1.9a2.6 2.6 0 0 1-1-3.6l4-6.9"/><path d="M7.4 9.6l9 5.2" opacity=".5"/><path class="solid" d="M4.6 14.6c1.2 1.7 2 2.9 2 4a2 2 0 0 1-4 0c0-1.1.8-2.3 2-4Z"/>',
  // The fabric is pulled up to a point. No round shape above it, which would look like a figure.
  grab: '<path d="M2 20.5h2.6c4.2 0 5.4-3.2 7.4-9.5 2 6.3 3.2 9.5 7.4 9.5H22"/><path d="M12 7.5V2.5M9 5.3l3-3 3 3"/>',
  // A ball sinks into the fabric.
  poke: '<path d="M2 8.5h1.8c2.7 0 2.2 11.5 8.2 11.5s5.5-11.5 8.2-11.5H22"/><circle class="solid" cx="12" cy="11.3" r="5"/>',
  cut: '<circle cx="6" cy="6.5" r="2.7"/><circle cx="6" cy="17.5" r="2.7"/><path d="M8.3 8 20.5 16.5M8.3 16 20.5 7.5"/>',
  blow: '<path d="M2.5 9h10.7a2.9 2.9 0 1 0-2.7-4"/><path d="M2.5 13h16a2.7 2.7 0 1 1-2.5 3.7"/><path d="M2.5 17h7.2a2.1 2.1 0 1 1-2 2.8"/>',
  // An eraser on its clean streak.
  wipe: '<path d="m9.2 19.5-5-5a1.7 1.7 0 0 1 0-2.4l8.3-8.3a1.7 1.7 0 0 1 2.4 0l5.3 5.3a1.7 1.7 0 0 1 0 2.4l-8 8Z"/><path class="solid" d="m8.3 8 7.7 7.7 4.2-4.2a1.7 1.7 0 0 0 0-2.4l-5.3-5.3a1.7 1.7 0 0 0-2.4 0Z"/><path d="M4 21.5h16.5" opacity=".5"/>',
  // A plate off its level, with a ball about to roll.
  tilt: '<path d="M2.5 20.5h19" opacity=".5"/><path d="M2.5 17.8 21 9.2"/><circle class="solid" cx="10.2" cy="8.8" r="4.2"/>',
  // A path around a body. It passes behind.
  orbit: '<circle class="solid" cx="12" cy="12" r="4.6"/><path d="M18.2 6.3c2-.4 3.3-.2 3.6.6.7 1.7-3.2 5.1-8.6 7.5s-10.3 2.9-11 1.2c-.4-.9.6-2.3 2.5-3.8"/>',

  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.4"/>',
  play: '<path class="solid" d="M8 5.3v13.4c0 .6.6.9 1.1.6l10-6.7c.5-.3.5-.9 0-1.2l-10-6.7C8.6 4.4 8 4.7 8 5.3Z"/>',
  // A ring that comes apart into single moments.
  slow: '<path d="M12 3.5a8.5 8.5 0 0 1 0 17"/><path d="M12 20.5a8.5 8.5 0 0 1 0-17" stroke-dasharray="0.1 3.7"/><path d="M12 7.8V12l2.8 2"/>',
  undo: '<path d="M4 9.5h10.5a5 5 0 0 1 0 10H9"/><path d="M8 5 3.6 9.5 8 14"/>',
  reset: '<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5l2.2 2"/><path d="M19.7 3.8v4.9h-4.9"/>',
  settings: '<path d="M3.5 7.5h9M18.5 7.5h2M3.5 16.5h2M11.5 16.5h9"/><circle cx="15.5" cy="7.5" r="2.6"/><circle cx="8.5" cy="16.5" r="2.6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',

  // Objects.
  knot: '<path d="M9.2 14.7C6 13.6 3.4 11.3 3.9 8.3c.6-3.3 4.8-4.3 8-1.7 3.3 2.7 4.5 7.6 2.6 10.9-1.7 2.9-5.5 3.1-7.5.7-1.2-1.5-1.3-3.5-.5-5.4M8.7 10.2c1.1-2.3 3-4.3 5.3-5.1 3.1-1 6 .4 6.2 3.2.2 3-2.9 5.7-6.9 6.5"/>',
  sphere: '<circle cx="12" cy="12" r="8.5"/><path d="M7.5 9.5c.6-1.3 1.6-2.2 3-2.6" opacity=".6"/>',
  vase: '<path d="M9 3.5h6M9.8 3.5c0 3.5-4.3 5-4.3 9.7 0 3.8 2.3 5.8 3.5 7.3h6c1.2-1.5 3.5-3.5 3.5-7.3 0-4.7-4.3-6.2-4.3-9.7"/>',
  balloonDog: '<ellipse cx="12.5" cy="12" rx="4.5" ry="2"/><ellipse cx="7.3" cy="16.7" rx="1.5" ry="3"/><ellipse cx="17" cy="16.7" rx="1.5" ry="3"/><ellipse cx="7.3" cy="8.5" rx="1.4" ry="2.5"/><ellipse cx="4.3" cy="6.3" rx="2.2" ry="1.3"/><ellipse cx="8.6" cy="4.2" rx="1" ry="1.7"/><ellipse cx="18.7" cy="8.3" rx="1" ry="2.5"/>',
  statue: '<path d="M7.5 20.5C7.5 15 16.5 14.5 16.5 9.5 16.5 6 12.8 5.8 12.8 3.3M16.5 20.5C16.5 15 7.5 14.5 7.5 9.5 7.5 6 11.2 5.8 11.2 3.3"/><path d="M5 20.5h14"/>',
  dragon: '<path d="M11 8.3c1.7-.8 3.3-.6 4.7.3 1.3.8 2.8.4 4.2.9 1.5.5 2.2 1.7 1.8 3.2-2 1.2-4.7 1.3-7.4 1.2 1.3 1.5 3.2 2 5.2 1.8-.7 2.1-3.3 3-6.3 2.5-.3 1.1-.2 2 .2 3"/><path d="M11 8.3C8.3 7.6 6.4 5.6 6.2 2.5M14.2 7.6c-1.9-.9-3-2.4-3.2-4.6M8.2 7.8C5.4 8.3 3.5 9.8 2.5 11.9c1.7-.5 3-.4 4.2.2-1.8 1-2.9 2.5-3.2 4.7 1.5-1 2.7-1.3 4-1-.8 1.6-1 3.4-.6 5.4"/><circle class="solid" cx="13.9" cy="11.2" r=".5"/>',
  koi: '<path d="M21.7 13.9c-1.9-3.3-5.3-5-9-4.8-2.7.2-4.9 1.3-6.5 3L2.3 7.5c.7 3.2.6 6.4-.6 9.7l4.5-2.8c1.9 1.7 4.3 2.5 7 2.4 3.4-.1 6.5-1.1 8.5-2.9Z"/><path d="M8.7 10C9.3 6.7 11.8 5.2 15.7 5.9c-.9.9-1.2 2-.9 3.3M13.2 16.8c-1 1.7-2.5 2.5-4.5 2.5.5-1 .6-2 .4-3.1M16.3 10c-1.1 2-1.1 4.2 0 6.3M20 15.4c.4 1.4 0 2.5-1.1 3.3"/><circle class="solid" cx="18.6" cy="12.8" r=".5"/>',
  crystals: '<path d="M8.8 17.6V7.2L12 2.8l3.2 4.4v10.4M8.8 7.2 12 8.8l3.2-1.6M12 8.8v8.8M8.8 17.6l-5-5.4.2-3.3 3.2.6 1.6 1.7M15.2 17.6l5-6-.3-3-3 .5-1.7 2"/><path d="M4 21l2.2-3.4h11.6L20 21Z"/>',
  seashell: '<path d="M11 2.5c-1.2.8-1.7 1.7-1.6 2.7-1.5.5-2.2 1.4-2.2 2.4-1.6.6-2.6 1.7-2.6 3.1.3 3.9 4 6.7 5.8 10.8 1.6-2.6 9.6-3.9 9.6-9 0-2.8-2.6-4.5-5.7-4.5-.1-1.3-.7-2.3-1.8-2.8.1-1.1-.4-2-1.5-2.7Z"/><path d="M9.4 5.2c1 .5 2.1.5 3.1 0M7.2 7.6c2.3 1.1 4.9 1.2 7.1.4M4.6 10.7c3.2 1.6 6.7 1.7 10 .3M14.3 8c.9 4.3-1.4 8.4-3.9 13.5"/>',
  teapot: '<path d="M6.2 13.6c0-3.2 2.4-5.4 5.4-5.4s5.4 2.2 5.4 5.4c0 2.6-1.5 4.4-3 5.4H9.2c-1.5-1-3-2.8-3-5.4ZM8.6 21h6M8.6 8.7c.6-1.4 1.6-2 3-2s2.4.6 3 2"/><circle cx="11.6" cy="5" r="1.5"/><path d="M16.5 16.3c3.1-.5 2.3-5.1 5.5-7.3l-1.7-1.1c-2.3.8-2.5 2.7-3.8 3.5M7 10.8C4.8 8.5 2 9.3 2 12c0 2.5 2.4 4.3 4.8 4.3"/>',
  star: '<path d="M12.9 4.3L14.5 7.2Q15.1 8.3 16.4 8.6L19.6 9.2Q21.5 9.5 20.2 10.9L17.9 13.3Q17 14.2 17.2 15.5L17.6 18.8Q17.9 20.7 16.1 19.9L13.2 18.5Q12 17.9 10.8 18.5L7.9 19.9Q6.1 20.7 6.4 18.8L6.8 15.5Q7 14.2 6.1 13.3L3.8 10.9Q2.5 9.5 4.4 9.2L7.6 8.6Q8.9 8.3 9.5 7.2L11.1 4.3Q12 2.6 12.9 4.3Z"/><path d="M12 12.6V7.5M12 12.6 16.8 11M12 12.6 15 16.7M12 12.6 9 16.7M12 12.6 7.2 11" opacity=".5"/>',
  upload: '<path d="M12 15.5V4M7.5 8.5 12 4l4.5 4.5M4.5 15v4.5h15V15"/>',
} as const;
export type IconName = keyof typeof ICONS;

export const icon = (name: IconName) => svg('0 0 24 24', ICONS[name], 'icon');

export interface ToolInfo {
  readonly id: UiTool;
  readonly label: string;
  readonly tip: string;
}
/** In the order of the toolbar and of the keys 1 to 8. */
export const TOOLS: readonly ToolInfo[] = [
  { id: 'pour', label: 'Pour', tip: 'Hold to pour the chosen fluid' },
  { id: 'grab', label: 'Grab', tip: 'Pull the fabric. Pull far enough and it tears' },
  { id: 'poke', label: 'Poke', tip: 'Press a ball into the fabric' },
  { id: 'cut', label: 'Cut', tip: 'Draw a line to slice the fabric' },
  { id: 'blow', label: 'Blow', tip: 'Push fluid and fabric with air' },
  { id: 'wipe', label: 'Wipe', tip: 'Rub fluid and stains away' },
  { id: 'tilt', label: 'Tilt', tip: 'Drag to change which way is down' },
  { id: 'orbit', label: 'Orbit', tip: 'Drag to look around. The right mouse button always does this' },
];
