import type { HexColor } from '../../contracts/settings';

/** Hue 0 to 360, saturation and value 0 to 1. */
export interface Hsv {
  readonly h: number;
  readonly s: number;
  readonly v: number;
}

export function toHsv(hex: HexColor): Hsv {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
  const v = Math.max(r, g, b);
  const range = v - Math.min(r, g, b);
  if (range === 0) return { h: 0, s: 0, v };
  const sixth = v === r ? (g - b) / range : v === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return { h: (sixth * 60 + 360) % 360, s: range / v, v };
}

export function toHex({ h, s, v }: Hsv): HexColor {
  const channel = (offset: number) => {
    const k = (offset + h / 60) % 6;
    const value = v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

/** Reads '#abc', 'aabbcc' and the like. Null when it is no colour. */
export function parseHex(text: string): HexColor | null {
  const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1]?.toLowerCase();
  if (!digits) return null;
  return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits}`;
}
