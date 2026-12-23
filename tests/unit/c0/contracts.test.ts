import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  defaultSettings, FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type SettingDef, type SettingKey,
} from '../../../src/contracts/settings';
import { openingClearance, threadHalfWidth, weaveCells } from '../../../src/contracts/weave';

const root = new URL('../../../', import.meta.url);
const schema: Readonly<Record<string, SettingDef>> = SETTINGS_SCHEMA;

function problemWith(key: string, value: unknown): string | null {
  const def = schema[key]!;
  if (def.kind === 'number') {
    const inside = typeof value === 'number' && value >= def.min && value <= def.max;
    return inside ? null : `${key} = ${value} is outside ${def.min} to ${def.max}`;
  }
  if (def.kind === 'choice') return def.options.includes(value as string) ? null : `${key} = ${value} is no option`;
  return /^#[0-9a-f]{6}$/.test(String(value)) ? null : `${key} = ${value} is no colour`;
}

describe('contracts', () => {
  it('are the code blocks of the contract documents', () => {
    const doc = ['docs/CONTRACTS.md', 'docs/CONTRACTS-SIMULATION.md']
      .map((file) => readFileSync(new URL(file, root), 'utf8').replaceAll('\r\n', '\n')).join('\n');
    const blocks = [...doc.matchAll(/```ts\n(\/\/ file: (\S+)\n[\s\S]*?)```/g)];
    expect(blocks).toHaveLength(8);
    for (const [, code, file] of blocks) {
      expect(readFileSync(new URL(file!, root), 'utf8').replaceAll('\r\n', '\n'), file).toBe(code);
    }
  });

  it('have every default inside its range', () => {
    const problems = Object.entries(defaultSettings()).map(([key, value]) => problemWith(key, value));
    expect(problems.filter((problem) => problem !== null)).toEqual([]);
    expect(problems).toHaveLength(Object.keys(SETTINGS_SCHEMA).length);
  });

  it('have every fabric type patch inside its range', () => {
    const entries = Object.values(FABRIC_TYPE_PATCH).flatMap((patch) => Object.entries(patch) as [SettingKey, unknown][]);
    expect(entries.map(([key, value]) => problemWith(key, value)).filter((problem) => problem !== null)).toEqual([]);
  });
});

// The expected values were worked out by hand from the formulas in the contract.
describe('weave functions at fixed points', () => {
  it.each([
    [[0.87, 9.2], 0.085, [10, 108]],
    [[0.87, 9.2], 0.2, [4, 46]],
    [[0.3, 0.1], 0.2, [3, 3]],
  ] as const)('weaveCells(%j, %d)', (size, netSize, expected) => {
    expect(weaveCells(size, netSize)).toEqual(expected);
  });

  it.each([
    [0.11, 1, 1, 0.11],
    [0.2, 4, 4, 0.025],
    [0.1, 0, 1, 0.8],
    [0.6, 0.1, 0.1, 1],
  ])('threadHalfWidth(%d, %d, %d)', (thickness, strainU, strainV, expected) => {
    expect(threadHalfWidth(thickness, strainU, strainV)).toBeCloseTo(expected, 10);
  });

  it.each([
    [0.7, 0, 'fishnet', 0.1, 0.1, 1, 1.5, 0.03],
    [0.7, 0, 'lace', 0.1, 0.1, 1, 1.5, 0.006],
    [0.7, 0.8, 'lace', 0.1, 0.1, 1, 1.5, -0.05],
    [1, 0, 'latex', 0.05, 0.1, 2, 2, -0.025],
  ] as const)('openingClearance(%d, %d, %s, ...)', (tileR, tileA, type, netSize, halfWidth, strainU, strainV, expected) => {
    expect(openingClearance(tileR, tileA, type, netSize, halfWidth, strainU, strainV)).toBeCloseTo(expected, 10);
  });
});
