// Temporary probe, deleted before the commit.
import { test } from '@playwright/test';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => { server = await startProductionServer(); });
test.afterAll(async () => { await server?.close(); });

test('neighbours', async ({ page }) => {
  await page.goto(`${server.url}proto/index.html?test=1`);
  await page.waitForFunction(() => window.__proto !== undefined || window.__protoError !== undefined);
  for (const tier of ['high', 'medium'] as const) {
    const out = await page.evaluate(async (tier) => {
      const p = window.__proto!;
      await p.setup({ tier, scene: 'knot', fabric: 'fishnet', netSize: 0.085, tray: true });
      const s = tier === 'high' ? 0.0125 : 0.0155;
      p.spawn({ min: [-0.58, -1.0, -0.28], columns: [Math.floor(1.16 / s), Math.floor(0.56 / s)], count: tier === 'high' ? 65536 : 32768, aroundKnot: true });
      p.script('drag');
      await p.advance(240);
      return p.neighbourUse();
    }, tier);
    console.log(tier, JSON.stringify(out));
  }
});

test('speed and thrown', async ({ page }) => {
  await page.goto(`${server.url}proto/index.html?test=1`);
  await page.waitForFunction(() => window.__proto !== undefined || window.__protoError !== undefined);
  for (const fabric of ['fishnet', 'latex'] as const) {
    const out = await page.evaluate(async (fabric) => {
      const p = window.__proto!;
      await p.setup({ tier: 'high', scene: 'knot', fabric, netSize: 0.085 });
      await p.advance(60);
      p.script('g7');
      let top = 0;
      const speeds: number[] = [];
      for (let k = 0; k < 360; k++) {
        await p.advance(10);
        const st = await p.particles();
        for (let i = 0; i < st.flags.length; i++) {
          if (!(st.flags[i]! & 64)) continue;
          const v = Math.hypot(st.velocity[i * 4]!, st.velocity[i * 4 + 1]!, st.velocity[i * 4 + 2]!);
          top = Math.max(top, v);
          if (k % 10 === 0) speeds.push(v);
        }
      }
      const st = await p.particles();
      let thrown = 0;
      st.flags.forEach((f, i) => {
        if (!(f & 64) && Math.max(Math.abs(st.position[i * 4]!), Math.abs(st.position[i * 4 + 2]!)) > 1.6) thrown++;
      });
      speeds.sort((a, b) => a - b);
      return { top, p999: speeds[Math.floor(speeds.length * 0.999)], thrown: thrown / p.emitted(), emitted: p.emitted() };
    }, fabric);
    console.log(fabric, JSON.stringify(out));
  }
});
