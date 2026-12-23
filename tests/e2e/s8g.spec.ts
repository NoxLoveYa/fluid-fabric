// Part S8g: the trace on the sphere does not end on a straight line on either backend, and both make the same noise.

import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { addNoise } from '../../src/simCpu/coupling/objectFilm';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(() => server?.close());

/** Radius of the sphere (src/geometry/objects/sphere.ts). */
const RADIUS = 0.82;

/** Pours from left to right over the front of the sphere and measures the two sides of the trace on the object. */
async function pourAndMeasure(page: Page) {
  return page.evaluate(async (radius) => {
    const app = window.__fluidFabric!;
    await app.ready;
    app.patchSettings({ 'object.kind': 'sphere' });
    await app.advance(2);
    app.simulation.dispatch({ type: 'reset', scope: 'all' });
    await app.advance(40);
    app.setTool('pour');
    const at = (share: number) => ({ x: 0.34 + 0.32 * share, y: 0.3 - 0.03 * share });
    app.pointer({ phase: 'down', ...at(0) });
    for (let i = 1; i <= 120; i++) {
      app.pointer({ phase: 'move', ...at(i / 120) });
      await app.advance(1);
    }
    app.pointer({ phase: 'up', ...at(1) });
    await app.advance(200);

    const film = await app.simulation.readback('objectFilm');
    const size = Math.round(Math.cbrt(film.length / 4));
    const amount = (point: number[]) => {
      const q = point.map((c) => ((c + 1.6) / 3.2) * size - 0.5);
      const base = q.map(Math.floor);
      let sum = 0;
      for (let k = 0; k < 8; k++) {
        const corner = [k & 1, (k >> 1) & 1, k >> 2];
        const weight = corner.reduce((w, up, axis) => w * (up ? q[axis]! - base[axis]! : 1 - q[axis]! + base[axis]!), 1);
        const [x, y, z] = base.map((b, axis) => b + corner[axis]!) as [number, number, number];
        sum += weight * film[((z * size + y) * size + x) * 4 + 3]!;
      }
      return sum;
    };
    // Rows of latitude, and around each one the longitude, counted from the far side so that the front is in the middle.
    const [around, rows] = [512, 96];
    const sides: [number[], number[]] = [[], []];
    for (let row = 0; row < rows; row++) {
      const latitude = ((row + 0.5) / rows - 0.5) * (2 * Math.PI) / 3;
      let first = -1, last = -1, run = 0;
      for (let i = 0; i < around; i++) {
        const longitude = (i / around - 0.5) * 2 * Math.PI;
        const r = radius * Math.cos(latitude);
        const point = [r * Math.sin(longitude), radius * Math.sin(latitude), r * Math.cos(longitude)];
        // Specks do not count: the trace starts at a run of this many marked places.
        run = amount(point) > 0.09 ? run + 1 : 0;
        if (run < 4) continue;
        if (first < 0) first = i - 3;
        last = i;
      }
      if (first < 0) continue;
      sides[0].push(first);
      sides[1].push(last);
    }
    // How far the sides of the middle rows are from the straight line through them, root mean square, in world units.
    const rough = sides.map((edge) => {
      const middle = edge.slice(edge.length >> 2, (3 * edge.length) >> 2);
      const n = middle.length;
      const meanRow = (n - 1) / 2;
      const mean = middle.reduce((sum, x) => sum + x, 0) / n;
      const slope = middle.reduce((sum, x, y) => sum + (y - meanRow) * (x - mean), 0)
        / middle.reduce((sum, _, y) => sum + (y - meanRow) ** 2, 0);
      const squares = middle.reduce((sum, x, y) => sum + (x - mean - slope * (y - meanRow)) ** 2, 0);
      return Math.sqrt(squares / n) * (2 * Math.PI * radius / around);
    });
    return { rows: sides[0].length / rows, left: rough[0]!, right: rough[1]! };
  }, RADIUS);
}

for (const [name, query] of [['WebGPU', '?test=1&tier=high'], ['WebGL2', '?test=1&backend=webgl2']] as const) {
  test(`the trace on the object has a ragged outline (${name})`, async ({ page }) => {
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    await page.goto(`${server.url}${query}`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    const result = await pourAndMeasure(page);
    console.log(`trace ${name} ${JSON.stringify(result)}`);
    expect(errors).toEqual([]);
    expect(result.rows, 'the trace runs down the sphere').toBeGreaterThan(0.4);
    // Both sides: a single stray patch makes one of them look ragged without that.
    expect(Math.min(result.left, result.right), 'distance of a side from a straight line').toBeGreaterThan(0.015);
  });
}

test('the GPU and the CPU make the same noise', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=high`);
  const code = readFileSync(new URL('../../src/sim/coupling/objectFilm.wgsl', import.meta.url), 'utf8');
  const functions = /fn scramble[\s\S]*?(?=\n\/\*\* The point of the surface)/.exec(code)![0];
  const points = [[0.3, 0.7, 0.1], [4.25, 9.5, 17.75], [12.9, 3.1, 8.6], [39, 0.5, 26.01]];
  const gpu = await page.evaluate(async ([functions, points]) => {
    const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
    const module = device.createShaderModule({
      code: `${functions}
        @group(0) @binding(0) var<storage, read_write> data: array<vec4f>;
        @compute @workgroup_size(1)
        fn main(@builtin(global_invocation_id) id: vec3u) { data[id.x] = vec4f(noise(data[id.x].xyz, 71u), 0.0); }`,
    });
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
    const bytes = points.length * 16;
    const data = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(data, 0, new Float32Array(points.flatMap((p) => [...p, 0])));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: data } }],
    }));
    pass.dispatchWorkgroups(points.length);
    pass.end();
    encoder.copyBufferToBuffer(data, 0, read, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const out = Array.from(new Float32Array(read.getMappedRange()));
    device.destroy();
    return out;
  }, [functions, points] as const);
  points.forEach(([x, y, z], i) => {
    const cpu = new Float64Array(3);
    addNoise(x!, y!, z!, 71, 1, cpu);
    for (let axis = 0; axis < 3; axis++) expect(gpu[i * 4 + axis]).toBeCloseTo(cpu[axis]!, 4);
  });
  expect(errors).toEqual([]);
});
