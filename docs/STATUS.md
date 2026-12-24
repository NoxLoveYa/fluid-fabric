# Status

Updated 2026-12-24. Every planned part, one audit and one round of fixes are on `main`. After them: six more objects, the model importer, the wrapping rule, the WebGL2 net over sharp edges, and the public page under GPL-3.0 (see the last lines of the list below).

## Done, on `main`

- Plan: [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRACTS.md](CONTRACTS.md), [WORKPLAN.md](WORKPLAN.md).
- P1: fabric, fluid and contact. Values are in `proto/results.json`. The G7 limit on fluid removed at the sides was lowered from 5% to 3% after the last run on `main`, which measured 1.7% and 1.8%.
- P2: springs, four fluids and ropes. All seven gates pass, so the fluid method stays. Details are in `proto/RESULTS.md`. High takes 1.9 ms with ink and 2.5 ms with glue. Two High and two Medium ink runs shared the GPU with another process; one of them reached 4.23 ms, above the 4.0 ms limit.
- C0: contracts, stub simulation and shell. `npm run dev`, then open `/?sim=stub`.
- S1: five objects and GLB and OBJ upload at the time (now eleven objects and six formats), fabric grid, distance field in a worker and five weave tiles. Known: on an open uploaded shell, such as a bowl, the fabric has jagged steps at the rim and touches the shell.
- S2: GPU base and the real fabric on every object. Without `sim=stub` the app runs it on WebGPU. The fabric takes 0.14 ms per tick on High (limit 0.45). A pull makes a broad tent, and hooked fabric is home 2 s after a release. Open: in an open bowl the fabric still enters the thin wall during a drag, up to 0.021 on Medium (1 of 16 drags) and 0.036 on Low (all 16), limit 0.005.
- S3: the real fluid, all four kinds and mixed, against the object. It still falls through the fabric. The fluid takes 0.46 to 0.91 ms per tick on High (limit 1.1). `tests/e2e/app.spec.ts` pours in the whole app.
- S3b: the stream falls along an arc onto the pointed place, and the rope is round and thins. 89 to 99% of the visible places get a fall of at least 0.3; steep undersides get the short pour along the ray. Fluid 0.45 to 0.76 ms per tick on High. Jelly is compressed by 3.3 to 3.5%. Known: a drag over the knot misses by more than 0.1 in 4 to 8% of the frames while the arc changes, and the arc search takes up to 0.44 ms when cold.
- F1: stage, six environments, object material, decals and backgrounds. Shadow and object took 1.12 to 1.15 ms at 2560 x 1440 with the placeholder layers of that time, above the 1.0 ms budget. After F4 the two take about 0.46 ms on High.
- F2: the look of five fabrics, with strain, torn edges, stains, film and decal. The whole frame takes 0.79 to 0.97 ms at 2560 x 1440 with the coarse mesh of the stub; measure again with the real fabric. F3 corrected the nylon and the knit.
- F3: one smooth, glossy surface for all four fluids, sorted with the fabric at every pixel, on both backends. Its passes and the composite take 0.89 to 1.20 ms on High (limit 1.5); one run on a busy GPU took 1.60 ms. Tested with hand-made fluid, not yet with real particles.
- F4: depth of field, bloom, tone mapping, vignette, grain, cursor ring, and softer shadows that also fall from hanging fabric. Drawing takes 2.14 to 2.27 ms on High (limit 3.5). Medium takes 1.55 to 1.62 ms, above its limit of 1.5, although its passes add up to 0.84 ms; other programs used the GPU in every run. Measure again on a quiet machine. If it still misses, start with the object pass and the fabric pass.
- F5: tools, settings panel, input, shortcuts and screen states.
- F6: presets, randomise, share link, saves, uploads, PNG and WebM export, automatic quality. Open until S2, S3 and F3 are merged: the presets and thumbnails against the real drape and fluid, and automatic quality under real load. An upload slot keeps only its latest file, so an older save can show a newer one.
- F8: a toon style next to the realistic one, the backgrounds `halftone` and `speedLines`, and three presets. On High it takes 0.27 to 0.44 ms less than realistic. Randomise never changes the style. Fluid was tuned with hand-made scenes, and tears with the stand-in only.
- S4: the fluid meets the fabric. It lands on threads, passes wide openings, sticks, moves with a pull and weighs the fabric down. The coupling takes 0.18 to 0.19 ms per tick on High with every particle alive (limit 0.3), 0.14 to 0.17 ms on Medium. Known: whole particles seep through fine weaves until S5; only the fishnet has openings that a particle passes when slightly stretched; in the whole app, ink that hangs under a strand stays there when the front of the strand is pulled, and a yank flings lifted ink off.
- S3c: glue hangs in long thin threads that last about 1.5 s. The sag follows a fixed curve and the strand is only drawn: it does not collide or stain. A thread from fabric that moves stays where it began.
- F3b: a smooth fluid surface on real particles. Its GPU time is not confirmed: 1.04 to 1.34 ms on a quiet GPU in early versions, above the limit of 1.5 on a busy one, as before.
- S5: fluid soaks into the fabric, stains it, creeps, dries, weighs it down, throws specks and leaves a film on the object. The maps take 0.15 to 0.17 ms per tick on High (limit 0.25).
- S6, first half: rips, cuts and undo. Fabric with tearing takes 0.19 ms per tick on High during a rip (limit 0.45).
- S7a: the fabric on the CPU for WebGL2, with its tools, tearing and undo. A tick takes 1.0 to 2.35 ms of worker time (limit 2.5). At rest the cloth
  stands off as far as on the GPU.
- S7b: the fluid on the CPU, all four kinds, with its contact with object and fabric. A tick with 3,900 particles and the fabric took 6.45 ms on a machine at 73% load (limit 6): measure again on a quiet one. Known: more ink stays on top of a net than on the GPU, water is hard to see, and small squares show near jelly.
- S6b: loose threads, a nylon ladder, cuts that open over about 0.5 s, and rips that hardly depend on the frame rate. Fabric with tearing takes 0.19 to 0.22 ms per tick on High (limit 0.45).
- F9: wet cloth, stain rims, ink on nylon, the film on the object, torn edges, borders between fluids and glue necks, in both styles. It costs about 0.04 ms. Known: the fluid took 1.56 to 2.43 ms on a busy GPU (limit 1.5), so repeat it on an idle one.
- S7c: the ripping rules of S6b on the CPU, without loose threads, and tests of all tools and objects. Known: the nylon ladder is coarser than on High; a latex rip varies with the frame rate (31, 21 and
  30 cells).
- S8a: a rip starts and runs on the side that faces the camera and leaves a clear hole, and ink stays on a net that is flung about. Known: a cut gapes about the same on tight and loose fabric; a fast net drag can still vary 1.4 times between frame rates.
- S7d: stain, moisture and film maps, wet weight, the film on the object and Wipe on the CPU. Known: a tick with a full pour takes 6.95 to 9.45 ms on a machine at 91 to 94% load (limit 6; the version before the maps took 7.5 to 8.35).
- F10: smooth loose threads, cone-shaped glue strands, solid specks, clean ink at a flat angle, soft near blur, clean edges of film and latex, steady toon lines, and a focus frame for the keyboard only. It adds about 0.04 ms; the fluid takes 1.36 to 1.44 ms on High (limit 1.5). Known: drawing on Medium took 2.12 to 2.66 ms on a busy GPU (limit 1.5; the version before took 1.49 to 2.32).
- S7e: the net stays over the ears and feet of the balloon dog on the CPU. Known: a small point of thread sticks out beside one ear, and after a poke one spot stays 0.04 from home.
- S7g: the CPU tick went from 8.3 to 7.6 ms (10th percentile, machine at 96% load), so the limit of 6 is still missed under load; an earlier state of this part took 5.0 (median 5.7) at 57%.
- S7f: the rules of S8a on the CPU: a rip leaves a clear hole that faces the camera, and ink holds on a flung net. Known: the size of a hole varies with the exact place of the grab; at some places a flick takes a quarter of the ink off; holes in net, knit and lace are wider than on the GPU, where the same pull hardly tears knit.
- S7h: the CPU worker lowers its own number of particles when it falls behind, its net holds ink and water about as long as on the GPU (10 s after the start of a pour 49% of the ink is under the net, GPU 47%), and a wipe leaves no gaps and clears the film on the object on both backends. Known: a quick flick thins a trace but does not remove it; the budget is tested with a simulated clock only; the time of the wipe pass on the GPU is not measured.
- F7a: water that shows, reworked presets, rules for random looks, real pictures in the library (`node scripts/look-pictures.mjs [id]` after changing a preset or how a layer is drawn), and an opening: the view glides in, and on a first visit the app pours once by itself (`src/app/openingPour.ts`).
- S8b and S8c: jelly lands as one lump, stays on the strand (92 to 97% after 4 s), quivers after a pull and dents under a poke; the tiers pour the same volume; the simulation takes about 1.7 ms of a frame on High, 1.4 on Medium and 0.8 on Low with a jelly pour of ordinary size (limits 4.5, 2.0, 1.0; `tests/perf/s8.spec.ts` counted one of the two ticks of a frame until S8d, so these are its numbers doubled). Known: the quiver is drawn only, and nothing collides with it; a poke dents softly; other objects, other places and cutting a quivering lump are not tested.
- F7c: a frame is one submit to the GPU, so drawing takes 0.87 ms on Medium at 1920x1080 (limit 1.5; 2.07 before, GPU 40 to 44% busy) and 1.94 on High at 2560x1440 (lowest quarter; limit 3.5). Water with a dark rim and a stronger lens, a clean edge for the trace on the object, smooth borders between jelly strands, rules that keep the poured colour of a random look away from the fabric. Known: on WebGL2 one level cut stays where two jelly strands overlap, already in the depth of the particles; water in the Rain on Chrome picture is hard to see; seed 11 is the weakest random look.
- S8e: stains and wet cloth have ragged outlines on both backends.
- S8f: on the CPU, jelly lands as one lump, stays on the strand (99 to 100% after 4 s, before 0 to 2%), quivers and dents. Known: about half of a large pour slides off; on lace and knit two thirds are gone by 10 s; particles in a resting lump keep moving (0.24 to 0.45 units/s), not looked at in motion; some seeds reach 1.72 times the density (test scene 1.54, limit 1.7); without jelly a tick is 1 to 3% slower.
- S8g: the trace on the object ends in an irregular outline on both backends. Known: on the sphere its top still looks much like a waterline; the trace may lie up to 0.15 from the fluid that left it.
- S8d: one distance field texture for fabric, fluid and film; a new tier gets the settings that changed while it was built; replaced simulations are freed, also in the renderer; ten simulated minutes on WebGPU and three on WebGL2 without a fault (`S8D_SOAK=1`, `S8D_MINUTES`); a rip on Low shows its hole. With every particle alive the simulation takes 1.74 ms of a frame on Medium (limit 2.0) and 0.84 on Low (1.0), with the GPU 95% busy. High takes 2.9 (limit 4.5, 95th percentile about 4.2) with the GPU at most about 25% busy with other work. Known: Low forms no drips to the strand below; one of ten hard pulls on Low drags the net off part of the knot; the heap grew 1.2 MB in ten minutes.
- S8h: the parts of a simulation are built side by side; first drawn frame with a cold cache, High 4.0 to 2.7 s and Medium 3.7 to 2.6 s; a tier change is 0.3 to 0.4 s faster (`npm run perf -- s8h`). Known: the first cold frame still waits about 1.1 s for the pipelines of the renderer; an object change takes about 1.7 s, mostly the distance field; WebGL2 is unchanged.

- F7b: one audit in four areas (simulation, CPU, renderer, app), about 60 findings, and one round of fixes. One finding was refused, because its case cannot happen. The fixes had no second audit.
- Objects: six more built-in shapes, with triangles and build time: dragon 59,104 (130 to 230 ms), koi 49,720 (about 170 ms), crystals 2,868 (13 ms), seashell 59,024 (37 ms), teapot 55,296 (25 ms) and star 56,320 (20 ms). Known: opaque fabrics hide most of the dragon and the koi, and thick ones hide the teapot; ink runs through the fishnet onto the crystals.
- Importer: a window for a model file in GLB, glTF, OBJ, STL, PLY or FBX, up to 150 MB, with Draco and Meshopt compression. Above 500,000 triangles the model is simplified; above 3,000,000 it is refused. The window has a 3D preview, quarter turns and the direction of the fabric. Stop ends the worker, and the scene stands still while the window is open. A 1,000,000-triangle STL is shown after 6 to 8 s. Known: untested with very detailed models near the limit; a model can hit the 30 s limit; its own colours are not used; only one is kept.
- Wrapping: a triangle of the object now counts as hidden only when all of it is. Before, the net tangled at the corners of a box.
- WebGL2 net: where a thread crosses a sharp edge, the net rests farther out. Cost 2.3 to 4.7% of a CPU frame. Deepest place under the surface: an imported cube 0.018 to 0.002, dragon 0.022 to 0.018, koi 0.021 to 0.016. Known: the dragon's front claws, some horn and mane tips, and the koi's back fin still show through; between its points the net cuts a corner of the crystals by 0.004.
- Publishing: under GPL-3.0. `.github/workflows/pages.yml` runs the type check, the unit tests and the build at every push to main, and a second job, the only one that may publish, puts the page online. Every build holds the licence texts (`LICENSE.txt`, `OFL.txt`, `licences.md`, `third-party.txt`), and the settings end with links to them and to the source.
- Audit before publishing: 21 findings, one round of fixes, no second audit. A model file's sizes and counts are now checked before a loader takes memory for them.

## Last checks

On `98b9a69`, the audit fixes:

- Type check, build and 614 unit tests pass.
- Full browser set on both backends, in four shards at once: 306 passed, 1 failed, 22 not run after it, 4 skipped (two long sessions and two comparisons that need `F8_BEFORE`). The failure was `s3.spec.ts` G5 "a falling rope, ink": ripple 0.055, limit 0.05. That file run alone: 25 of 25 pass, the 22 among them.
- Known: that ripple differs from run to run on one commit, 0.026 to 0.049 in six runs alone; the cause is not looked into. Under four runs at once `98b9a69` passed 6 of 6 (0.031 to 0.041), and `c2b305b` failed 18 of 18 (0.082 to 0.101).
- The Pages workflow has not run on GitHub.

Measured on `7b4c372` and not repeated:

- Long session, two simulated minutes on each backend: no resource left behind, no fault.
- Speed, with another program using about 95% of the GPU: 12 of 13 checks passed, and the last one, a full scene on High, passed when repeated: 2.9 to 3.0 ms of a frame (limit 4.5), 95th percentile up to 3.5 (limit 5.5). In the first run its 95th percentile was 7.1 to 7.5; the code from before the first audit's fixes had 7.8 to 8.6 under the same load.
- The WebGL2 version opens 0.1 to 0.4 s slower than before those fixes (three pairs of runs; cold 2.7 to 3.2 s, limit 5). The cause is not looked into.

## Known after the fixes

- On the CPU, holes in latex are about twice as large as on the GPU, and in nylon 1.3 times.
- The pick of a triangle on drivers that round differently (not NVIDIA) is fixed, but not tested on such a driver.
- Running out of graphics memory is tested with a fake only.
- On two CPU cores under Linux the unit tests take about 11 minutes; the slowest, a CPU map test, took 50 s of its 90 s.
- A chosen picture with transparency is filtered in sRGB, so its fine detail may look slightly darker.
- On AZERTY and German layouts, `+` and `-` zoom only while the keyboard has focused the scene.
- Not tested: phones, pen, trackpad pinch, Firefox, Safari, screen readers, any GPU but the RTX 5080.

## Notes for later parts

Binding the stage twice to the same outputs destroys the buffers of the simulation. When nothing of a fluid is left, `outputs.fluid.count` is 0: do not divide by it.

Browser tests on automatic quality may get fewer CPU particles on a loaded machine, because the worker does not see `tier=` or `test=1`.

Faint dots show on the object near drips at 2x zoom. An export draws one extra frame, so set `post.grain` to 0 when comparing pictures. The CSS cursor ring stays for tilt and orbit, which have no hit.

Look at the toon presets again with real fluid, tears and stains. One F4 test on WebGL2 fails now and then (2 of 15 runs), because two runs of the same scene differ by a few pixels.

## Known weaknesses of the prototype, for S3, S4 and F3

- Up close, a rope has a wavy outline and a translucent rim, and ink that went through the net shows round droplets.
- The glue string is a thick neck and depends on the shape of the drop.
- Glue follows a fast drag much worse than ink: 40 to 83% stays on.
- Capsules are drawn for every spring slot. Compact the list first.
- Drawing cost is unmeasured, and Medium has about 0.2 ms left with glue.

## Decided by the owner

- The app shows abstract objects only, in every style.
- The app has a toon style next to the realistic one, which stays the default.
- The interface style of F5 is approved. Later parts continue it.
- No laptop speed test. The Medium budget on a laptop stays an estimate, and automatic quality scaling has to cover the difference.
