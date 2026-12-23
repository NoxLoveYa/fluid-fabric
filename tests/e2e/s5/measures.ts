// Measures on one channel of a map, `width` by `height` texels. The maps wrap around, and along too when `closed`.

/**
 * For each row, how many texels the value takes to fall from 80 % to 20 % of `level` at both ends of every run of the
 * stain, sorted. A square edge gives 1.
 */
export function edgeWidths(values: Float32Array, width: number, height: number, level: number): number[] {
  const widths: number[] = [];
  for (let y = 0; y < height; y++) {
    const at = (x: number) => values[y * width + ((x + width) % width)]!;
    for (let x = 0; x < width; x++) {
      for (const way of [1, -1]) {
        // The last texel of at least 80 % before the value falls.
        if (at(x) < 0.8 * level || at(x + way) >= 0.8 * level) continue;
        let n = 1;
        while (n < width && at(x + way * n) > 0.2 * level && at(x + way * n) < 0.8 * level) n++;
        // It rose again: a dip inside the stain, not its edge.
        if (at(x + way * n) <= 0.2 * level) widths.push(n);
      }
    }
  }
  return widths.sort((a, b) => a - b);
}

/** Sizes in texels of the connected parts where the value is above `level`, the largest first. */
export function components(values: Float32Array, width: number, height: number, closed: boolean, level: number): number[] {
  const seen = new Uint8Array(values.length);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < values.length; start++) {
    if (seen[start] || values[start]! <= level) continue;
    let size = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const t = stack.pop()!;
      size++;
      const x = t % width;
      const y = (t - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const row = closed ? (y + dy + height) % height : y + dy;
        if (row < 0 || row >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const next = row * width + ((x + dx + width) % width);
          if (seen[next] || values[next]! <= level) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    sizes.push(size);
  }
  return sizes.sort((a, b) => b - a);
}

export interface SeamStep {
  /** Texels beside the seam that carry stain. */
  readonly stained: number;
  /** Largest and mean step between the two texels on either side of the seam, over the stained ones. */
  readonly worst: number;
  readonly mean: number;
  /**
   * The largest step between any other two parallel lines of the map, and the mean step across the lines next to the
   * seam, which cross the same stain.
   */
  readonly ordinaryWorst: number;
  readonly ordinaryMean: number;
}

const NEIGHBOURS = 12;
type Tally = { count: number; worst: number; sum: number };

/** The steps of the value across the seam around (`around`) and across the seam along (`along`, closed maps only). */
export function seamSteps(values: Float32Array, width: number, height: number, closed: boolean) {
  const steps = (lines: number, length: number, at: (line: number, i: number) => number): SeamStep => {
    const [seam, near] = [0, 1].map(() => ({ count: 0, worst: 0, sum: 0 })) as [Tally, Tally];
    let ordinaryWorst = 0;
    for (let line = 0; line < lines; line++) {
      // The last line, whose next is line 0, makes the pair across the seam: off 0.
      const off = ((line + 1 + lines / 2) % lines) - lines / 2;
      const of = off === 0 ? seam : Math.abs(off) <= NEIGHBOURS ? near : null;
      for (let i = 0; i < length; i++) {
        const a = at(line, i);
        const b = at((line + 1) % lines, i);
        if (a <= 0.02 && b <= 0.02) continue;
        const step = Math.abs(a - b);
        if (off !== 0) ordinaryWorst = Math.max(ordinaryWorst, step);
        if (!of) continue;
        of.count++;
        of.sum += step;
        of.worst = Math.max(of.worst, step);
      }
    }
    return {
      stained: seam.count, worst: seam.worst, mean: seam.sum / Math.max(1, seam.count),
      ordinaryWorst, ordinaryMean: near.sum / Math.max(1, near.count),
    };
  };
  return {
    around: steps(width, height, (x, y) => values[y * width + x]!),
    along: closed ? steps(height, width, (y, x) => values[y * width + x]!) : null,
  };
}
