# Work plan

This document lists the parts to build, who owns which files, the order, and the check that proves each part done. The decisions are in [ARCHITECTURE.md](ARCHITECTURE.md), and the exact interfaces are in [CONTRACTS.md](CONTRACTS.md). The subject rule at the top of ARCHITECTURE.md applies to every part, including test data, preset names and screenshots.

## Order

```text
P1 -> P2 -> gate decision -> C0 -+-> S1 -> S2 -> S3 -> S4 -> S5 -> S6 -> S7 -> S8 -+-> F7
                                 |                                                 |
                                 +-> F1 -> F2 -> F3 -> F4 --+-> F8 ----------------+
                                 +-> F5 -> F6 --------------+
```

- P1 and P2 are the prototype. Nothing else starts until their gates are decided.
- After C0 the simulation line (S, dev) and the front-end lines (F, frontend) run at the same time in separate worktrees. F1–F4 touch only `src/render/`, and F5–F6 touch only `src/ui/` and `src/app/`, so those two lines can also run at the same time.
- Parts within one line run in order.
- F8 needs F4 and F6. F7 needs S8 and F8.

## Rules for every part

1. Start from the current `main`, and merge to `main` when the check passes. Rebase before starting the next part.
2. Edit only files that the part owns. A needed change elsewhere is reported, not made. A contract change follows the rules in [CONTRACTS.md](CONTRACTS.md#rules).
3. P1 installs every dependency. Later parts do not add packages.
4. Each part has to fit in one session of less than 256,000 tokens. Every part below names a split point. If a session has used about 180,000 tokens before it reaches that point, it finishes the first half with a passing check and reports the rest as a new part.
5. Read only the sections of the documents that the part names, plus the files it touches.
6. Look up three.js functions in the installed r188 package or its current documentation, not from memory.

## File ownership

| Files | Owner |
|---|---|
| `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `playwright.config.ts`, `.gitignore`, `tests/helpers/` | P1 creates them, C0 finishes them, then frozen |
| `proto/` | dev (P1, P2), then frozen |
| `src/contracts/` | C0, then frozen |
| `src/geometry/`, `src/gpu/`, `src/sim/`, `src/simCpu/` | dev. C0 creates the few files listed in its part, then hands them over |
| `src/stub/` | frontend |
| `index.html`, `src/main.ts`, `src/app/`, `src/ui/`, `src/render/` | frontend |
| `tests/unit/<part>/`, `tests/e2e/<part>.spec.ts`, `tests/perf/<part>.spec.ts` | the part with that name, in lower case |
| `docs/` | Whoever makes a decision that changes a document, in the same commit |

## Checks

| Command | What it does |
|---|---|
| `npm run typecheck` | Strict TypeScript over the whole repository |
| `npm run test` | Vitest: geometry, schema, encoding and other code that needs no GPU |
| `npm run e2e -- <part>` | Playwright against a production build, one file per part |
| `npm run perf -- <part>` | Playwright timing checks with `--enable-unsafe-webgpu` |
| `npm run build` | Production build |

**Run the independent checks at the same time.** Type check, unit tests, build and the end-to-end file of a part do not depend on each other, so they start together. Each end-to-end run builds into its own folder and starts its server on a free port. If a machine queue allows only one job per checkout, each run gets its own detached worktree of the same commit, which is removed afterwards. Only `perf` runs alone, because other GPU work changes its result.

**Browser rules for `e2e` and `perf`:**

- Use `channel: 'chromium'` in headless mode. Fail the test when `adapter.isFallback` is true, except in tests that set `backend=webgl2`.
- Open the app with `test=1`, drive it through `window.__fluidFabric`, and advance time only with `advance(frames)`. Never wait for a fixed time.
- Every test ends with the assertion that `errors` is empty.
- A performance check warms up for 120 frames, then measures 300 frames, and reports the median, the 95th percentile and the adapter name.

**Screenshots** are taken with `capture()` at 1280 × 720 unless a part says otherwise and saved as `artifacts/shots/<part>/<name>.png`, which git ignores. The person or agent who does the part must open and look at every one of them, and the report says what each shows. Numbers prove that something works; only the pictures prove that it looks right.

---

## Prototype

### P1: Fabric, fluid and contact (dev)

**Builds.** The repository scaffold with all packages and commands. Then the page `proto/index.html` with raw WGSL: the knot SDF, the tube fabric with the 12-colour solver and anchors, PBF without springs, the vertex hash, side memory, the fishnet opening function and the two-way impulse. Particles are drawn as plain dots and the fabric as lines. A scripted pointer pours and drags.

**Read.** ARCHITECTURE.md sections 1, 2, 3 and 6, and [DATA-LAYOUTS.md](DATA-LAYOUTS.md).

**Check.** `npm run perf -- p1` measures gates G2, G3, G4 and G7 from ARCHITECTURE.md section 6, plus a first timing for G1 without springs. It writes the numbers to `proto/results.json`.

**Screenshots.** `pour-fishnet`, `pour-latex`, `drag-while-pouring`.

**Split point.** After the fabric holds its shape on the knot while it is dragged.

### P2: Springs, rope and speed (dev)

**Builds.** Springs, cohesion and viscosity for all four fluids, gap-free emission, ellipsoid drawing, the narrow-range depth filter, and simple shading.

**Check.** `npm run perf -- p2` measures all seven gates, G1 to G7, on the complete prototype. `proto/RESULTS.md` holds the table of measured values against limits, the adapter, and each fallback that was used.

**Screenshots.** `rope-ink`, `rope-glue`, `rope-water`, `jelly-on-patch`, `glue-string`, `net-to-object`, each at 1920 × 1080, and `rope-ink-close` with the rope filling a third of the height.

**Split point.** After G6 passes and before the depth filter.

### Gate decision

- **All gates pass:** continue with C0.
- **A gate passes only with its fallback:** update ARCHITECTURE.md, and `TIER_SPECS` in CONTRACTS.md if counts changed, then continue.
- **G1 is above 7 ms on High, or G2 fails after its fallback:** stop. The fluid method has to be decided again before any other part starts.
- If a mid-range laptop is available, run `npm run perf -- p2` on it now. The assumption that it is four times slower than the RTX 5080 is the least certain number in the plan.

---

## Shared base

### C0: Contracts, stub and running shell (frontend)

**Builds.**

- `src/contracts/`, copied from CONTRACTS.md without changes.
- `src/stub/`, complete as described in "Stub simulation".
- `src/app/gpuContext.ts`, `createSimulation.ts`, `loadObject.ts`, `testHook.ts`, and a frame loop in `src/main.ts`.
- `src/geometry/index.ts` with the knot only, and `src/geometry/weaveTile.ts` with fishnet only. Both belong to dev afterwards.
- `src/sim/index.ts` and `src/simCpu/index.ts` as factories that reject with "not built yet". Both belong to dev afterwards.
- `src/render/index.ts` with a plain placeholder `Stage`: shaded fabric mesh, spheres for particles, no effects. The dev line uses it to see its work until F1–F4 land.

**Check.** Unit tests: every default is inside its range, the three weave functions return the expected values at ten fixed points, and two stub runs with the same seed give identical arrays. End to end, on `webgpu` and on `webgl2`: the page opens with `sim=stub`, pours for 120 frames, grabs, cuts, undoes the cut, receives every event type, and every `ReadbackSource` returns finite numbers of the right length.

**Screenshots.** `stub-pour`, `stub-grab`, `stub-cut`, `stub-webgl2`.

**Split point.** After the contracts, the knot and the shell run with a stub that shows only the fabric.

---

## Simulation line (dev)

All end-to-end checks in this line use the real simulation and the stage that is on `main` at that time.

### S1: Objects, fabric grid, SDF and weaves

**Files.** `src/geometry/`

**Builds.** The sphere, vase, balloon dog and abstract statue form as code (the statue form is a smooth stack of twisted, swelling volumes, not a figure). GLB and OBJ upload with normalisation and the limits in the contract. `fabricGrid.ts` for tube and sleeve. `sdf.worker.ts`. The five weave tiles with their coverage tables.

**Check.** Unit tests, for every built-in object and for two small test files (one watertight GLB, one open OBJ):

- All positions are inside radius 1, and there are no degenerate triangles.
- SDF error at 1,000 random surface points is at most one voxel, and the far corners are positive.
- Every fabric vertex is between 0.005 and 0.2 from the object, except where a sleeve spans a gap, and none is inside it.
- Rest lengths are positive, and at most 1% of them differ from the median of their family by more than a factor of four.
- Tiles repeat without a visible step: in R and A, the step across an edge is no larger than the steps beside it. G and B may jump where the nearest thread changes. Coverage rises steadily from 0 to 1.
- Each `ObjectLoadErrorCode` is produced by a matching bad file.

End to end: with `sim=stub`, each object loads without errors.

**Screenshots.** One of each object, `object-<kind>`.

**Split point.** After the objects, uploads and tiles, before `fabricGrid.ts` and the SDF.

### S2: GPU base and fabric

**Files.** `src/gpu/`, `src/sim/index.ts`, `src/sim/frame.ts`, `src/sim/fabric/` without `tearing/`

**Builds.** The three.js bridge, kernel helper, timing and readback. The tick loop with slow motion and dropped ticks. The solver, anchors and hems. Picking, `pointerHit`, `grab`, `poke`, and `blow` on fabric. All `FabricOutputs`, with empty maps and no fluid. `loadObject`, `reset`, statistics and errors.

**Check.** End to end on every object:

- The fabric at rest moves less than 0.002 units in 120 frames.
- When a point is dragged 0.4 units, the picked vertex is within 0.05 of its target, and the area ratio beside it is above 1.5.
- Two seconds after release, every vertex is within 0.005 of its rest place.
- No vertex is deeper than 0.005 inside the object during a scripted drag.
- The bridge test draws a triangle, an indirect instanced quad and a 2D and a 3D texture that raw compute has written.
- 20 calls of `loadObject` do not increase the number of live GPU buffers that the kernel helper counts.

Performance: the fabric share of `gpuMsPerTick` for High is at most 0.45 ms on the RTX 5080.

**Screenshots.** `rest-<kind>` for each object, `tent-front`, `tent-side`.

**Split point.** After the fabric rests on the knot and the outputs reach the stage.

### S3: Fluid

**Files.** `src/sim/fluid/`, and its calls in `src/sim/frame.ts`

**Builds.** Emission from the pointer with the nozzle search, the counting sort, density, springs, viscosity, cohesion, contact with the object SDF, splatter particles, `ParticleOutputs` and `SegmentOutputs` for strings. `fluidParams.ts` maps the settings. `blow` and `wipe` act on particles. `setBudget` works.

**Check.** End to end with contact between fluid and fabric still absent:

- The sort is a permutation, and every particle is in the correct cell.
- Gates G5, G6 and G7 pass again, now through the real interface.
- `liveParticles` never exceeds the budget. Particles below y = -1.8 are gone.
- A change of each fluid setting from its minimum to its maximum changes a measured value in the expected direction: spread for viscosity, slide speed for stickiness, string length for stringiness, rebound height for elasticity.

Performance: the fluid share for High is at most 1.1 ms per tick with 65,536 particles.

**Screenshots.** `rope-<fluid>` and `landed-<fluid>` for all four fluids.

**Split point.** After density and object contact, before springs.

### S4: Coupling

**Files.** `src/sim/coupling/contact.*`, `openings.*`, `impulse.*`, and their calls in `src/sim/frame.ts`

**Builds.** The vertex hash, contact search, side memory, openings with all five weaves, friction and adhesion on the moving fabric, the impulse on the fabric, and `fluid.contact` for readback.

**Check.** End to end:

- Gates G2, G3 and G4 pass through the real interface.
- The WGSL version of `threadHalfWidth` and `openingClearance` differs from the TypeScript reference by at most 0.0001 at 10,000 random inputs.
- For each fabric type, the share of fluid that reaches the object falls in the order fishnet, lace, knit, nylon, latex. For latex it is at most 0.1%.
- When a wet tent is pulled 0.4 units in half a second, at least 80% of the attached ink moves with it.

Performance: the coupling share for High is at most 0.3 ms per tick.

**Screenshots.** `through-fishnet`, `on-latex`, `wet-tent`, `fingers-running-down`.

**Split point.** After G2 passes on latex, before openings.

### S5: Stain, film and object film

**Files.** `src/sim/coupling/maps/`, `objectFilm.*`, and their calls in `src/sim/frame.ts`

**Builds.** Deposits into the three maps, transfer of mass out of particles, wicking, downhill creep, drying, seeping through fine weaves, splatter specks, added weight of wet fabric, `wipe` on the maps, `reset` with scope `stains`, and the object film volume.

**Check.** End to end:

- Mass balance on latex, which soaks up nothing, at drying speed 0 and before anything drips off: the volume of the particles plus the volume in `filmMap` is within 5% of the poured volume.
- A stain 60 simulated seconds after the pour keeps at least 95% of its pigment, while moisture and film have fallen by at least 80% at a drying speed of 0.6.
- The edge of the stain is feathered: pigment falls from 80% to 20% across at least four texels.
- Specks exist outside the main stain after a pour from full height.
- On the knot, a stain across the seam has no step larger than between ordinary neighbouring texels.
- After a drag and release, the stain map is unchanged except for drying, because it moves with the uv.

Performance: the maps share for High is at most 0.25 ms per tick.

**Screenshots.** `stain-wet`, `stain-dry`, `stain-close`, `specks`, `object-film-through-net`.

**Split point.** After the fabric maps, before the object film.

### S6: Tearing

**Files.** `src/sim/fabric/tearing/`, and its calls in `src/sim/frame.ts` and `src/sim/fabric/`

**Builds.** Damage, edge and cell breaking, rim curl, `cut`, loose threads, the snapshot ring with `undoTear`, and the events `tear` and `undoDepth`.

**Check.** End to end:

- A drag of 0.3 units at default strength tears nothing. A drag of 1.0 units tears a hole that grows over at least 10 frames.
- A cut across the front removes a connected line of cells and leaves the back layer whole.
- `undoTear` restores `fabric.cellMap` exactly. A stroke that tears nothing adds no undo step.
- Ink that is poured into a hole in latex reaches the object.
- Five minutes of simulated random tearing gives no NaN and no `unstable` event.

**Screenshots.** `tear-start`, `tear-open`, `cut`, `curl-and-threads`, `pour-into-hole`.

**Split point.** After tearing, cutting and undo, before loose threads.

### S7: CPU simulation for WebGL2

**Files.** `src/simCpu/`

**Builds.** `createCpuSimulation` on the `lite` tier in a worker: the same solver steps in TypeScript, the three maps, the object film at reduced size, tearing and undo. `capabilities` reports no strings and no loose threads. Arrays travel as transferable buffers, and the main thread interpolates nothing.

**Check.** End to end with `backend=webgl2`: the main checks of S2 (rest, drag, release), S4 (latex and fishnet) and S6 (cut and undo) pass with twice the tolerance. One tick with 4,096 particles takes at most 6 ms of worker time on the development machine, and `step` blocks the main thread for at most 1.5 ms.

**Screenshots.** `lite-pour`, `lite-tent`, `lite-tear`.

**Split point.** After the fabric, before the fluid.

S7 is done in two parts: **S7a** is the fabric with its tools, tearing and undo, and **S7b** is the fluid, the coupling, the maps and the object film.

### S6b: Loose threads, ladder and cut

The second half of S6. Loose threads at torn edges, a nylon rip that runs as a ladder, and a cut that opens over time instead of at once. Same files as S6.

### S8: Tuning and budgets

**Files.** All files of the simulation line

**Builds.** No new features. It tunes the constants behind the settings so that the default scene matches the brief, and it removes time where a budget is exceeded.

**Check.** `npm run perf -- s8` for the default scene with a full particle count, pouring and dragging:

| Tier | Simulation limit per 1/60 s frame on the RTX 5080 |
|---|---|
| High | 4.5 ms median, 5.5 ms 95th percentile |
| Medium | 2.0 ms median |
| Low | 1.0 ms median |

All end-to-end files of S2 to S7 pass again on High, Medium and Low; these runs start together. A soak run of ten simulated minutes shows no growth in GPU buffer count and no error.

**Screenshots.** `default-<tier>` for each tier after the same scripted 10 seconds.

**Split point.** After High meets its limit.

---

## Rendering line (frontend)

These parts use `sim=stub` and must also run with `backend=webgl2`.

### F1: Stage, light, object and background

**Files.** `src/render/index.ts`, `src/render/scene/`

**Builds.** `createStage` with the layer order from ARCHITECTURE.md section 4, camera, key light with shadow, six procedural environments, object material, object film, object decal (projected around the object's vertical axis), four background modes, and `setAsset` for the background and the object decal.

**Check.** End to end: each environment, background mode and decal pattern gives an image that differs from the others, with no blank frame and no console message. Rebinding after `outputsChanged` works. 20 cycles of create and dispose do not increase `renderer.info` texture and geometry counts.

**Screenshots.** `env-<name>` for six environments, `background-<mode>` for four modes, `decal-object`, `metal`, `clearcoat`, `object-film`.

**Split point.** After environments and object, before decals and backgrounds.

### F2: Fabric look

**Files.** `src/render/fabric/`

**Builds.** The TSL weave functions, anti-aliased threads, the fade to mean coverage, strain-driven sheerness, sheen and latex clear coat, back and front layers, the three maps, torn edges, loose threads, the fabric decal, and the shadow through the weave.

**Check.** End to end:

- The TSL weave functions match the TypeScript reference within 1/255 when they are drawn into a test target.
- The average brightness of a flat fishnet patch changes by at most 5% between a near and a far camera, which proves that the fade is right.
- Slowly rotating the camera at a distance gives no flicker: the largest change of a 16 × 16 pixel block between two frames is at most 3%.
- Opacity at a stretched tip is lower than at rest for all types except latex with sheerness 0.

**Screenshots.** `fabric-<type>` and `fabric-<type>-close` for five types, `tent-sheer`, `torn-edge`, `stained`, `wet-gloss`, `far-no-moire`.

**Split point.** After weave, strain and lighting, before maps and torn edges.

### F3: Fluid look and composite

**Files.** `src/render/fluid/`, `src/render/composite.ts`

**Builds.** Ellipsoid and capsule depth, thickness, the narrow-range filter, normals, absorption, refraction, reflection, per-pixel sorting of fluid and fabric, `fluidScale`, and edge-aware upsampling. The narrow-range filter can be carried over from the prototype.

**Check.** End to end:

- A synthetic rope of particles at the spacing of `TIER_SPECS.high` passes the width test of gate G5.
- A strand in front of another strand at 0.1 units keeps a sharp edge: the depth between them is never blended.
- Fluid in front of the fabric covers it, and fluid behind the fabric shows only through its openings.
- Colour gets darker with thickness, and `transparency` of 1 lets the net be seen through the fluid.

Performance: fluid passes and composite take at most 1.5 ms on High at 2560 × 1440.

**Screenshots.** `fluid-<id>` for four fluids, `refraction-over-net`, `behind-net`, `rope-close`, `half-resolution`.

**Split point.** After depth, filter and shading, before the sorting with fabric.

### F4: Post effects and render budget

**Files.** `src/render/post/`, and changes for speed anywhere in `src/render/`

**Builds.** The `RenderPipeline` with depth of field, bloom, exposure, tone mapping, vignette and grain. Effects at zero leave the graph. Autofocus follows `setPointerHit`. The cursor ring is drawn after the effects.

**Check.** End to end: every effect changes the image when it is raised and leaves it bit-identical to the version without the effect at zero. Switching effects 50 times does not add shader programs without limit. Performance: rendering totals at most 3.5 ms for High at 2560 × 1440 and at most 1.5 ms for Medium at 1920 × 1080, both on the RTX 5080.

**Screenshots.** `post-off`, `post-bloom`, `post-dof`, `post-grain-vignette`, `tonemap-<name>` for four modes.

**Split point.** After the effects, before the speed work.

---

## Interface line (frontend)

These parts use `sim=stub`.

### F5: Tools, panel and input

**Files.** `src/ui/`, `src/app/` without the files listed in F6

**Builds.**

- The settings store, with one `applySettings` per frame at most.
- Pointer input for mouse, pen and touch. One finger uses the tool; two fingers orbit and zoom. The right mouse button always orbits, and the wheel zooms.
- `tilt`, `orbit`, slow motion, pause, reset and undo.
- A toolbar at the bottom: eight tools, four fluid swatches, then pause, slow motion, undo and reset.
- A panel at the right, generated from `SETTINGS_SCHEMA`, one closed section per group. The fluid section shows only the fluid that is selected. Numbers use a slider with an editable field, and a double click restores the default. Below a width of 700 pixels the panel becomes a sheet at the bottom.
- Screen states: loading, no WebGL2 or WebGPU, simulation error with a restart button, and device lost.

| Key | Action | Key | Action |
|---|---|---|---|
| `1`–`6` | pour, grab, poke, cut, blow, wipe | `Space` | pause |
| `7`, `8` | tilt, orbit | `S` | slow motion (speed 0.25) |
| `Q` `W` `E` `R` | ink, water, glue, jelly | `Z` | undo tear |
| `[` `]` | smaller, larger tool | `Backspace` | reset |
| `H` | hide the interface | `D` | randomise |
| `P` | PNG | `V` | start or stop video |

Shortcuts do nothing while a text field has the focus. The keys `D`, `P` and `V` are wired in F6.

**Check.** End to end with real mouse, touch and keyboard events, not through the hook: each tool sends the expected `PointerSample` sequence, including one `move` per frame while held and `cancel` when the window loses focus. Every setting in the schema has a control, and changing the control changes `getSettings()`. A `rebuild` setting applies on release only. All controls can be reached and changed with the keyboard and have an accessible name. Each screen state appears with `simError`.

**Screenshots.** `ui-desktop`, `ui-panel-fluid`, `ui-panel-fabric`, `ui-phone` at 390 × 844, `ui-phone-sheet`, `ui-error`, taken with the page screenshot because `capture()` leaves out the interface.

**Split point.** After store, input and toolbar, before the panel.

### F6: Presets, sharing, files, export and quality

**Files.** `src/app/persistence.ts`, `share.ts`, `presets.ts`, `randomise.ts`, `assets.ts`, `export.ts`, `qualityController.ts`, and their controls in `src/ui/library/`

**Builds.** Eight presets that together use every fluid, fabric and object. Randomise with readable results: the contrast between fabric and background stays above a set minimum. The link, local saves, uploads for object, background and two decals with drag and drop, PNG without the interface, WebM through `captureStream` and `MediaRecorder`, and the quality controller.

**Check.** Unit tests: link round trip for 1,000 random settings, damaged links fall back to the defaults with a notice, out-of-range values are clamped, unknown keys are dropped. The controller, fed with recorded timings, steps down and up in the documented order and never swings between two steps. End to end: a save survives a reload; an uploaded GLB, image and decal appear; a rejected file shows the right message; the PNG has the size of the canvas; a three-second WebM plays back in a `<video>` element with a duration above two seconds; a tier change keeps the settings.

**Screenshots.** `preset-<id>` for all eight, `random-1` to `random-6` with fixed seeds, `library`, `upload-error`.

**Split point.** After presets, randomise, link and saves, before files and export.

### F8: Toon style (frontend)

Added on 2026-12-23 at the owner's request. It runs after F4 and F6 and before F7. The subject rule applies unchanged: the style is for the same abstract objects.

**Contract.** The first commit is a contract change on `main`, following the rules in CONTRACTS.md. It adds a settings group `style`:

| Setting | Values | Default |
|---|---|---|
| `style.mode` | `realistic`, `toon` | `realistic` |
| `style.bands` | 2 to 5, whole steps | 3 |
| `style.outline` | 0 to 1 | 0.5 |
| `style.outlineColor` | colour | `#17131f` |

It also adds `halftone` and `speedLines` to `background.mode`; both use `background.colorA` and `background.colorB`. All of them apply live. The link format stays at version 1, because a missing key means the default.

**Files.** `src/render/`, the panel layout for the new group, and new entries in `src/app/presets.ts`.

**Builds.** With `toon` on: banded light with crisp shadow edges on object, fabric and fluid; outlines from depth and normal edges, drawn at an even width on screen, around the object, the fabric silhouette and the fluid, but not around every thread of the net; flat fluid colour with one darker band and hard white highlights; stains with a clean edge. The two backgrounds. Three presets with bold, clearly different colours.

**Check.** End to end on `webgpu` and `webgl2`: with `realistic`, the image is bit-identical to the one before this part; switching the style 50 times adds no shader programs without limit; each new setting changes the image; a link without the new keys opens in `realistic`. During a slow camera turn the outline does not flicker, measured as in F2. Performance: toon costs no more than 0.3 ms above realistic on High at 2560 x 1440.

**Screenshots.** `toon-<fluid>` for four fluids, `toon-tent`, `toon-tear`, `toon-fishnet-close`, `toon-halftone`, `toon-speedlines`, `toon-preset-<id>` for three presets.

**Split point.** After shading and outlines, before backgrounds and presets.

### F7: Integration and finish

**Files.** All front-end files

**Builds.** No new features. The app runs with the real simulation and the CPU fallback. Fluid, fabric and preset values are tuned by eye, and faults that the stub had hidden are fixed. Faults in the simulation are reported to the dev line with a test that shows them.

**Check.**

- All end-to-end files pass with the real simulation and with `backend=webgl2`; the two sets start together.
- `npm run perf -- f7`: for the default scene, simulation plus rendering has a median of at most 8.0 ms on High at 2560 × 1440 and at most 3.5 ms on Medium at 1920 × 1080, on the RTX 5080.
- On a real mid-range laptop, if one is available, `auto` settles on a tier and holds 60 frames per second for one minute of pouring.
- The first pour is possible within 5 seconds of opening the production build from a local server.
- A search of the source and the built files finds no text, preset or asset that breaks the subject rule.

**Screenshots.** The review set, at 1920 × 1080: `hero` (default scene after a pour), `hero-tent`, `hero-tear`, `hero-stain-dry`, one of each fluid, one of each fabric, one of each object, all presets, `hero-toon`, and `webgl2-hero`.

**Split point.** After the WebGPU version passes, before the fallback.
