// The built app carries the licence of every library in it: Vite lists what the main bundle uses, third-party.txt the rest.

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const text = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const notice = text('public/third-party.txt');

it.each(Object.keys(JSON.parse(text('package.json')).dependencies).filter((name) => name !== 'three'))(
  'ships the licence of %s, which may be in a worker only',
  (name) => expect(notice).toContain(text(`node_modules/${name}/LICENSE`).trim()),
);

it.each(['meshoptimizer', 'fflate', 'Draco', 'earcut'])('ships the licence of %s from inside three.js', (name) => {
  expect(notice).toContain(`== ${name}`);
});
