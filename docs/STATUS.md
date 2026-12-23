# Status

Updated 2026-12-23. Work is in progress.

## Done, on `main`

- Plan: [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRACTS.md](CONTRACTS.md), [WORKPLAN.md](WORKPLAN.md).
- P1: fabric, fluid and contact. Values are in `proto/results.json`. The G7 limit on fluid removed at the sides was lowered from 5% to 3% after the last run on `main`, which measured 1.7% and 1.8%.
- P2: springs, four fluids and ropes. All seven gates pass, so the fluid method stays. Details are in `proto/RESULTS.md`. High takes 1.9 ms with ink and 2.5 ms with glue. Two High and two Medium ink runs shared the GPU with another process; one of them reached 4.23 ms, above the 4.0 ms limit.
- C0: contracts, stub simulation and shell. `npm run dev`, then open `/?sim=stub`.
- S1: five objects, GLB and OBJ upload, fabric grid, distance field in a worker and five weave tiles. Known: on an open uploaded shell, such as a bowl, the fabric has jagged steps at the rim and touches the shell.
- S2: GPU base and the real fabric on every object. Without `sim=stub` the app runs it on WebGPU. The fabric takes 0.14 ms per tick on High (limit 0.45). A pull makes a broad tent, and hooked fabric is home 2 s after a release. Open: in an open bowl the fabric still enters the thin wall during a drag, up to 0.021 on Medium (1 of 16 drags) and 0.036 on Low (all 16), limit 0.005.
- S3: the real fluid, all four kinds and mixed, against the object. It still falls through the fabric. The fluid takes 0.46 to 0.91 ms per tick on High (limit 1.1). Jelly is compressed by 4.6 to 4.8% (limit 5%), a thin margin. S3b improves the nozzle, the rope and the glue strings. `tests/e2e/app.spec.ts` pours in the whole app.
- F1: stage, six environments, object material, decals and backgrounds. Shadow and object took 1.12 to 1.15 ms at 2560 x 1440 with the placeholder layers of that time, above the 1.0 ms budget. After F4 the two take about 0.46 ms on High.
- F2: the look of five fabrics, with strain, torn edges, stains, film and decal. The whole frame takes 0.79 to 0.97 ms at 2560 x 1440 with the coarse mesh of the stub; measure again with the real fabric. F3 corrected the nylon and the knit.
- F3: one smooth, glossy surface for all four fluids, sorted with the fabric at every pixel, on both backends. Its passes and the composite take 0.89 to 1.20 ms on High (limit 1.5); one run on a busy GPU took 1.60 ms. Tested with hand-made fluid, not yet with real particles.
- F4: depth of field, bloom, tone mapping, vignette, grain, cursor ring, and softer shadows that also fall from hanging fabric. Drawing takes 2.14 to 2.27 ms on High (limit 3.5). Medium takes 1.55 to 1.62 ms, above its limit of 1.5, although its passes add up to 0.84 ms; other programs used the GPU in every run. Measure again on a quiet machine. If it still misses, start with the object pass and the fabric pass.
- F5: tools, settings panel, input, shortcuts and screen states.
- F6: eight presets, randomise, share link, saves, uploads, PNG and WebM export, automatic quality. Open until S2, S3 and F3 are merged: the presets and thumbnails against the real drape and fluid, and automatic quality under real load. An upload slot keeps only its latest file, so an older save can show a newer one.
- S4, on `s4-coupling`, not merged: the fluid meets the fabric. It lands on threads, passes wide openings, sticks, moves with a pull and weighs the fabric down. The coupling takes 0.18 to 0.19 ms per tick on High with every particle alive (limit 0.3), 0.14 to 0.17 ms on Medium. Known: whole particles seep through fine weaves until S5; only the fishnet has openings that a particle passes when slightly stretched; in the whole app, ink that hangs under a strand stays there when the front of the strand is pulled, and a yank flings lifted ink off.

## Running

| Part | Worktree | Branch |
|---|---|---|
| S3b: visible rope, strings | `C:\bs\bs-projects\wt\ff-ui` | `s3b-rope` |
| S4 | `C:\bs\bs-projects\wt\ff-sim` | `s4-coupling` |
| F8 | `C:\bs\bs-projects\wt\ff-render` | `f8-toon` |

For S5: splatter specks carry a mass of 0.2 and should turn wholly into stain. They arise only on hits of the object, and the fabric gives them no friction. The added weight of wet fabric is not built; `fabricPrevious.w` is free for it, and `fabricImpulse` carries the push of the particles. Seeping is marked `shortcut:` in `contact.wgsl`.

For S8: the fluid keeps its own copy of the object distance field (16.8 MB on High); `src/sim/fabric/fabric.ts` could hand out its texture.

For the final audit: a setting that changes while a new simulation is being built reaches only the old one (`changeTier` in `src/main.ts`). Binding the stage twice to the same outputs destroys the buffers of the simulation.

For S5: `moistureMap` is `rg16float`, which a compute shader cannot write without an optional feature. Use a render pass or another format.

For S6: from 0.4 to 2.5 s after any release, `integrate` in `solver.wgsl` moves all fabric home and takes its mass away, except where fluid touched it in the last 0.25 s within 0.25 units of home. Torn flaps would be pulled back into place; limit it to undamaged fabric. The fluid also passes torn cells only once `clearance` in `src/sim/coupling/contact.wgsl` reads the torn bit. A negative `anchor.w` marks a vertex that is passing through the object: read the strength with `abs()`.

For S6: in a pull the highest edge stretch lies 0.12 to 0.24 from the grabbed point, not at the tip. It is 1.87, 2.17, 2.77 and 4.52 at pulls of 0.1, 0.2, 0.4 and 0.8.

For S7: the CPU version needs the cone guide, the way home, the pass-through mark and the two collision pushes, and for the fluid: side memory, openings, grip on a moving surface and the push on the fabric.

For F7: with depth of field, a blurred near part ends in a hard edge against a sharp part behind it (`f4/post-dof.png`, left). Faint dots show on the object near drips at 2x zoom. An export draws one extra frame, so set `post.grain` to 0 when comparing pictures. The CSS cursor ring stays for tilt and orbit, which have no hit.

For F8: `shadeFluid` in `src/render/fluid/shading.ts` is the place for the toon look of the fluid; normal, outline and thickness are there.

## Known weaknesses of the prototype, for S3, S4 and F3

- A scene holds one fluid. The app needs a fluid index per particle, and mixed fluids are untested.
- Up close, a rope has a wavy outline and a translucent rim, and ink that went through the net shows round droplets.
- The glue string is a thick neck and depends on the shape of the drop.
- Glue follows a fast drag much worse than ink: 40 to 83% stays on.
- Capsules are drawn for every spring slot. Compact the list first.
- Drawing cost is unmeasured, and Medium has about 0.2 ms left with glue.

## Decided by the owner

- The app shows abstract objects only, in every style.
- A toon style is added as part F8, after the realistic rendering. Its settings enter the contracts when F8 starts, so the running parts are not disturbed.
- The interface style of F5 is approved. Later parts continue it.
- No laptop speed test. The Medium budget on a laptop stays an estimate, and automatic quality scaling has to cover the difference.
