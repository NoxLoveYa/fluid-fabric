// The title lies on one of the two background colours, and not on their mean, which the rest of the interface follows.

import type { Settings } from '../contracts/settings';

/** The text colours of the light and the dark interface. See base.css. */
const DARK = '#1a171c';
const LIGHT = '#f3f0f4';

/** From 0 for black to 1 for white, close enough to the luminance that contrast is measured with. */
export const brightness = (hex: string): number => [1, 3, 5]
  .reduce((sum, at, i) => sum + (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2.2 * [0.21, 0.72, 0.07][i]!, 0);

/** Null over a picture of the user, where neither colour says what is behind the title. */
export function titleColour(settings: Readonly<Settings>): string | null {
  const mode = settings['background.mode'];
  if (mode === 'image') return null;
  const behind = brightness(settings[mode === 'gradient' ? 'background.colorB' : 'background.colorA']) + 0.05;
  return behind / (brightness(DARK) + 0.05) >= (brightness(LIGHT) + 0.05) / behind ? DARK : LIGHT;
}
