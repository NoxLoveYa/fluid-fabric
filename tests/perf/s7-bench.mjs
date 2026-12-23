// Part S7: the worker's world of the CPU simulation in Node, on a fixed, seeded scene: the knot under a thick rope of ink
// until the particle budget is full. Prints the median and the 10th percentile of every pass per tick. A busy machine
// moves the medians, so compare the 10th percentiles and their ratio.
//
//   node tests/perf/s7-bench.mjs [--old <checkout>] [--fabric fishnet] [--fluid ink] [--frames 600]
//
// --old takes a checkout to compare with (a detached worktree of main); both then run in turns in this process.
// `node --cpu-prof tests/perf/s7-bench.mjs` profiles the code of this checkout.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'rolldown';

const { values } = parseArgs({
  options: {
    old: { type: 'string' }, fabric: { type: 'string', default: 'fishnet' }, fluid: { type: 'string', default: 'ink' },
    frames: { type: 'string', default: '600' },
  },
});
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FRAMES = Number(values.frames);
const BLOCK = 20;
const FILL_FRAMES = 900;

/** The passes, by the path from the world to the object that holds the method. A path that is absent is skipped. */
const PASSES = [
  'fluid.begin', 'fluid.solve', 'fluid.neighbours.sort', 'fluid.neighbours.find', 'fluid.springs.update',
  'fluid.springs.solve', 'fluid.springs.step', 'fluid.springs.join', 'fluid.density.solve', 'fluid.object.apply', 'fluid.object.velocity', 'fluid.finalize.run',
  'fluid.output.update', 'fluid.output.write', 'contact.start', 'contact.find', 'contact.apply', 'contact.velocity',
  'fabric.step', 'tearing.step', 'traces.tick', 'traces.film.tick', 'traces.spread.tick', 'traces.maps.wipe',
  'traces.maps.deposit', 'traces.settle', 'traces.write', 'surface.write',
];

async function load(root, scratch, name) {
  const at = (file) => JSON.stringify(path.join(root, file).replaceAll('\\', '/'));
  const entry = path.join(scratch, `${name}.entry.ts`);
  await writeFile(entry, `
    export { TIER_SPECS } from ${at('src/contracts/quality.ts')};
    export { defaultSettings } from ${at('src/contracts/settings.ts')};
    export { buildDistanceField } from ${at('src/geometry/distanceField.ts')};
    export { buildFabricGrid } from ${at('src/geometry/fabricGrid.ts')};
    export { buildObject } from ${at('src/geometry/index.ts')};
    export { CpuWorld } from ${at('src/simCpu/world.ts')};
    export { createFluidArrays } from ${at('src/simCpu/fluid/output.ts')};
  `);
  const file = path.join(scratch, `${name}.mjs`);
  await build({
    input: entry, platform: 'node', logLevel: 'silent', resolve: { modules: [path.join(here, 'node_modules'), 'node_modules'] },
    output: { file, format: 'esm', codeSplitting: false },
  });
  return import(pathToFileURL(file).href);
}

async function scene(code) {
  const spec = code.TIER_SPECS.lite;
  const mesh = await code.buildObject({ kind: 'knot' });
  const field = code.buildDistanceField(mesh, spec.sdfResolution);
  const grid = code.buildFabricGrid(mesh, field, spec.tubeGrid);
  const settings = {
    ...code.defaultSettings(), 'fabric.type': values.fabric, 'pour.fluid': values.fluid, 'pour.radius': 0.06,
  };
  const world = new code.CpuWorld({ field, grid, milliseconds: { field: 0, grid: 0 } }, settings, 'lite', 1);
  const [cu, cv] = grid.cells;
  const vectors = () => new Float32Array((cu + 1) * (cv + 1) * 4);
  const texels = cu * cv * spec.texelsPerCell ** 2;
  const out = {
    position: vectors(), normal: vectors(), tangent: vectors(), strain: vectors(), cellMap: new Uint8Array(cu * cv * 4),
    stainMap: new Uint16Array(texels * 4), filmMap: new Uint16Array(texels * 4), moistureMap: new Uint16Array(texels * 2),
    objectFilm: new Uint8Array(48 ** 3 * 4), ...code.createFluidArrays(spec.maxParticles),
  };

  // Self time of each pass in the present frame.
  const spent = new Map();
  let inner = 0;
  const wrap = (name) => {
    const keys = name.split('.');
    const method = keys.pop();
    const holder = keys.reduce((object, key) => object?.[key], world);
    const real = holder?.[method];
    if (typeof real !== 'function') return;
    spent.set(name, 0);
    holder[method] = function (...args) {
      const before = inner;
      inner = 0;
      const start = performance.now();
      const result = real.apply(this, args);
      const took = performance.now() - start;
      spent.set(name, spent.get(name) + took - inner);
      inner = before + took;
      return result;
    };
  };
  PASSES.forEach(wrap);

  const samples = new Map([...spent.keys(), 'other', 'tick'].map((name) => [name, []]));
  let frames = 0;
  const run = (measure) => {
    const phase = frames++ === 0 ? 'down' : 'move';
    for (const name of spent.keys()) spent.set(name, 0);
    const start = performance.now();
    const result = world.frame({
      ticks: 2, seconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: [0, 0, -1], iterations: 1,
      pointers: [{ pointerId: 1, tool: 'pour', phase, pressure: 1, origin: [0.1, 0.7, 3], direction: [0, 0, -1] }],
    });
    world.write(out);
    const took = performance.now() - start;
    if (!measure) return result;
    let rest = took;
    for (const [name, time] of spent) {
      samples.get(name).push(time / 2);
      rest -= time;
    }
    samples.get('other').push(rest / 2);
    samples.get('tick').push(took / 2);
    return result;
  };
  return { run, samples };
}

const scratch = await mkdtemp(path.join(os.tmpdir(), 'fabric-bench-'));
try {
  const roots = [...(values.old ? [['old', path.resolve(values.old)]] : []), ['new', here]];
  const scenes = [];
  for (const [name, root] of roots) scenes.push({ name, ...await scene(await load(root, scratch, name)) });
  const inTurns = (frames, measure) => {
    let last;
    for (let done = 0; done < frames; done += BLOCK) {
      for (const one of scenes) for (let i = 0; i < BLOCK; i++) last = one.live = one.run(measure).liveParticles;
    }
    return last;
  };
  inTurns(FILL_FRAMES, false);
  const before = os.cpus().map((cpu) => cpu.times);
  inTurns(FRAMES, true);
  const busy = os.cpus().reduce((sum, { times }, i) => {
    const all = (t) => t.user + t.nice + t.sys + t.irq + t.idle;
    const total = all(times) - all(before[i]);
    return sum + (total - (times.idle - before[i].idle)) / total;
  }, 0) / before.length;

  const share = (list, q) => [...list].sort((a, b) => a - b)[Math.floor(list.length * q)];
  const names = [...new Set(scenes.flatMap((one) => [...one.samples.keys()]))];
  const rows = names.map((name) => {
    const row = { pass: name };
    for (const one of scenes) {
      const list = one.samples.get(name);
      row[`${one.name} p10`] = list ? Number(share(list, 0.1).toFixed(3)) : '-';
      row[`${one.name} p50`] = list ? Number(share(list, 0.5).toFixed(3)) : '-';
    }
    return row;
  });
  console.log(`ms per tick, ${values.fabric}, ${values.fluid}, ${FRAMES} frames of 2 ticks each, `
    + `${scenes.map((one) => `${one.name}: ${one.live} particles`).join(', ')}, machine load ${Math.round(busy * 100)}%`);
  console.table(rows);
  if (values.old) {
    const [old, now] = scenes.map((one) => one.samples.get('tick'));
    console.log(`new/old: p10 ${(share(now, 0.1) / share(old, 0.1)).toFixed(2)}, median ${(share(now, 0.5) / share(old, 0.5)).toFixed(2)}`);
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
