# Architecture

Fluid Fabric is a browser toy: viscous fluid is poured over stretchy fabric that is wrapped around a sculptural object. This document holds the technical decisions. The exact interfaces are in [CONTRACTS.md](CONTRACTS.md), and the build order is in [WORKPLAN.md](WORKPLAN.md).

**Subject rule (fixed).** The fabric covers abstract objects only: a twisted torus knot, a sphere, a vase, a balloon dog, an abstract statue form, a dragon, a koi, a crystal cluster, a seashell, a teapot, a star, or a model that the user imports. No human body, legs, mannequin or worn clothing appears anywhere in the app, its presets, its copy or its documents.

All budgets in this document are targets, not measurements. The statements marked "probed" were tested on 2026-12-23 on the development machine (RTX 5080, Windows 11, Chromium 161, three.js r188).

## Decisions at a glance

| Topic | Decision |
|---|---|
| Fluid | Position Based Fluids (PBF) particles with breakable springs, plus wet-film and stain maps on the fabric |
| Fabric | XPBD on a structured grid that wraps the object, so graph colouring needs only 12 fixed colours |
| Object | A signed distance field (SDF) baked once per object in a worker |
| Coupling | Each particle remembers which side of the fabric it is on, and openings come from the same weave function that the renderer draws |
| Fluid look | Screen-space rendering with stretched ellipsoids, a narrow-range depth filter and capsules for strings |
| Compute code | Raw WGSL on the `GPUDevice` that three.js also uses; TSL for all rendering |
| Fallback | WebGL2 through the same three.js renderer, with a small CPU simulation in a worker |

## Stack and versions

| Package | Version | Use |
|---|---|---|
| `three`, `@types/three` | 0.188.0 | Rendering through `three/webgpu` and `three/tsl` |
| `three-mesh-bvh` | 0.10.1 | Closest-point queries for the SDF bake |
| `vite` | 8.4.5 | Build; it needs Node 20.19 or 22.12 and later, so Node 22.23.2 is fine |
| `typescript` | 7.1.2 | Strict mode |
| `vitest` | 5.1.2 | Unit tests |
| `@playwright/test` | 1.66.1 | Headless browser checks |
| `@webgpu/types` | 0.1.74 | GPU types |

Pin exact versions. Three.js changes its WebGPU API in most releases: the [migration guide](https://github.com/mrdoob/three.js/wiki/Migration-Guide) already lists a change for r189. In r188 post-processing uses `RenderPipeline` (it was called `PostProcessing` before r183), GPU timing uses `GPUTimer` (the `trackTimestamp` option was removed), and `computeAsync` and `renderAsync` are deprecated.

There is no UI framework and no control library. The panel is generated from `SETTINGS_SCHEMA`, which needs only three control types.

### Why raw WGSL for the simulation

The simulation creates its own pipelines and bind groups and submits its own command buffer. Rendering stays in TSL.

- The solver needs explicit control over bind groups, indirect dispatch, uv-space render passes and timestamps. Kernels that are plain WGSL files can also be tested without three.js.
- Speed is not the reason. Probed: 250 small dispatches cost about 0.7 ms of CPU time through TSL and 0.1 ms raw, and both are affordable.
- Sharing works. Probed: after `renderer.backend.createStorageAttribute(attribute)`, `renderer.backend.get(attribute).buffer` returns the `GPUBuffer`, and three.js draws what a raw compute pass wrote into it. The same holds for indirect draw arguments through `createIndirectStorageAttribute`, and for 2D and 3D `rgba16float` textures through `ExternalTexture`.
- The cost is that `backend.get` is not in the published types. Only `src/gpu/threeBridge.ts` may call it, and a test covers that file, so a three.js upgrade can break one file at most.

Section 1, the fluid method, is in [SIMULATION.md](SIMULATION.md#1-fluid-method).

Section 2, the fabric method, is in [SIMULATION.md](SIMULATION.md#2-fabric-method).

Section 3, the coupling, is in [SIMULATION.md](SIMULATION.md#3-coupling).

## 4. Rendering

### Layers

Fabric is semi-transparent, and fluid can be in front of it or behind it. The frame therefore renders three layers and sorts them per pixel:

1. **Object**: opaque, HDR colour and depth, with a shadow map from the key light. The fabric casts a shadow through its weave. The occlusion bake works on a copy of the object with no edge longer than 0.05 (at most 100,000 cuts). A chosen picture with transparency is filtered premultiplied and shows colour A behind it as a background; an opaque one is decoded by the sampler.
2. **Fabric**: premultiplied colour, alpha and depth; back faces first, then front faces.
3. **Fluid**: depth, thickness, absorption and normal.

The composite draws the farther layer first. Fluid refracts whatever is behind it, including the net.

### Fluid

- **Shape.** Every particle is an ellipsoid with one long or short axis. The axis comes from the spread of its neighbours, a cheap form of [Yu and Turk](https://dl.acm.org/citation.cfm?id=2421641): a rod inside a rope, a flat disc on the fabric.
- **No beads.** The nozzle emits a packed cross-section along the whole path since the last substep, so there are no gaps. Each particle of it is born at its own distance ahead, from where the nozzle was then and with the speed gravity has given it since, so the stream stays an even thread. Ellipsoids overlap along the rope. Stretched springs are drawn as capsules (`strings`). The [narrow-range filter](https://ttnghia.github.io/posts/narrow-range-filter/) then smooths depth and outline, widely in broad bodies and narrowly in thin runs. Threads and specks keep their exact shape.
- **Shading.** Normals come from the filtered depth. The colour uses Beer–Lambert absorption over the thickness, a refracted look-up into the background, Fresnel reflection of the environment, and a sharp highlight from the key light.

Marching cubes was rejected. A grid that is fine enough for a rope 0.02 units thick would be far too large for the whole scene.

### Fabric

- The weave tile stores the distance to the nearest thread, so thickness changes live and edges stay sharp at any zoom. The edge is anti-aliased with screen derivatives. Where threads become smaller than a pixel, the shader fades to the mean coverage from the tile, which prevents moiré.
- Strain drives sheerness. As the area grows, threads thin out, openings grow, and alpha falls. `sheerness` sets the base alpha of the thread itself.
- Lighting uses a sheen lobe along the thread direction. Latex uses a clear coat instead.
- `stainMap` multiplies the thread colour, `moistureMap` darkens it, and `filmMap` adds a glossy layer that also closes small openings.
- Torn edges come from `cellMap` with noise along the threads, and loose threads are drawn as thin ribbons.

### Toon style

`style.mode` = `toon` draws the same layers with its own materials (`src/render/toon/`), so the realistic shaders stay as they are. The style that is not shown keeps its materials, and switching builds nothing new.

- **Tones.** Every surface has flat steps of its own colour. Shadows turn towards violet, and yellow towards orange. Edges are one pixel wide.
- **Lines.** Object and closed fabric are drawn a second time, inside out and pushed outward by the width of the line on the screen. The composite makes the line heavier towards the backdrop, finds creases on objects with hard edges, and draws the line around fluid. A net gets a line only where it stands away from the object.
- **Fluid.** Flat colour, one darker band, white highlights and a bright edge. It throws a whole shadow or none. A net throws none.
- **Effects.** Only white highlights glow. `neutral` tone mapping leaves colours as they were chosen. All other effects work as set.

### Environment and post effects

Environments are small procedural scenes of glowing panels and gradients, converted with `PMREMGenerator.fromScene`. No HDR files are shipped. Post effects run in a `RenderPipeline`: depth of field, bloom, exposure and tone mapping, vignette, then grain. An effect that is set to zero is removed from the graph, so it costs nothing.

## 5. Frame graph, budgets and tiers

### Order of one frame

| Step | Owner |
|---|---|
| Read pointers, apply changed settings | app shell |
| `simulation.step`: 0 to 3 ticks, then one output pass; one submit | simulation |
| Shadow map, object, fabric layer | renderer |
| Fluid depth, thickness, filter, normals | renderer |
| Composite, post effects, output | renderer |

Each object has one distance field texture, owned by the simulation and shared by fabric, fluid and film. After a tier change the new simulation receives all current settings. On grids of at most 32 cells around the tube (Low, Lite) a rip starts only on cloth that faces the camera by at least 0.6 (else 0.35). Low forms no drips to the strand below.

Ticks are fixed at 120 per real second, and slow motion shortens the time step instead of skipping ticks, so it stays smooth. When a frame takes too long, the simulation drops ticks and slows down; it never tries to catch up.

On WebGPU, `stage.render()` holds all its passes back and submits them once (`src/render/frameBatch.ts`). So during a frame, never destroy a texture or buffer that the frame already uses, do not map one, and do not give a data texture `flipY`: three.js flips it through a temporary texture that it destroys at once.

### Opening

The first frame needs every pipeline of the simulation, so creation runs side by side and nothing is made lazily.

- `createSimulation` starts the rest-state worker, the weave-tile worker (`src/sim/coupling/tiles.worker.ts`) and all shader modules together; each part asks for its pipelines with one `Promise.all`. Coupling and then maps follow fabric and fluid; tearing runs beside them.
- A failure is thrown only after all parts have ended, so that what they made is destroyed.
- Each part of the simulation makes its buffers and textures before its first `await`, inside its own `out-of-memory` scope; running out rejects with an `Error` whose `code` is `out-of-memory`. The weave-tile texture and the pass timer are outside these scopes. A `GpuPool` scope belongs to its parent and goes with it. A shader warning is logged; only an error stops the opening.
- If the browser gives no WebGPU adapter or device, the app uses WebGL2. Running out of graphics memory shows its own screen. Any other failed start shows a screen with "Try again" and "Start at low quality".
- A new simulation (opening, tier change, restart) does not wait for the GPU to settle it; the queue holds the first frame back. An object change still waits and keeps the old object meanwhile.
- Limit: first drawn frame within 5 s, cold. Measured with the GPU mostly busy with another program: High 2.7 s cold and 1.2 s warm, Medium 2.6 and 1.0, WebGL2 2.3 and 1.2. Check: `npm run perf -- s8h`.

### GPU budget in milliseconds

High is for the RTX 5080 at 2560 × 1440. Medium is for a mid-range laptop at 1920 × 1080. The plan assumes that this laptop is four times slower than the RTX 5080, so Medium must measure a quarter of its budget on the development machine. The factor must be checked on a real laptop.

| Work | High, one 60 Hz frame (2 ticks) | Medium on the laptop | Medium on the RTX 5080 |
|---|---|---|---|
| Fabric solve and tools | 0.9 | 1.6 | 0.4 |
| Sort, density, springs, viscosity | 2.2 | 3.9 | 0.95 |
| Contact and coupling | 0.6 | 1.1 | 0.3 |
| Maps and object film | 0.5 | 0.8 | 0.2 |
| Output (normals, ellipsoids, strings) | 0.3 | 0.6 | 0.15 |
| **Simulation total** | **4.5** | **8.0** | **2.0** |
| Shadow, object, fabric | 1.0 | 1.8 | 0.45 |
| Fluid passes and composite | 1.5 | 2.6 | 0.65 |
| Post effects | 1.0 | 1.6 | 0.4 |
| **Rendering total** | **3.5** | **6.0** | **1.5** |

At 120 Hz a frame has one tick, so High needs about 2.4 + 3.5 = 5.9 ms of the available 8.3 ms.

### Tiers

The numbers are in `TIER_SPECS` in [CONTRACTS.md](CONTRACTS.md#quality-tiers).

| Tier | Fabric vertices | Particles | Target |
|---|---|---|---|
| High | 32,768 | 65,536 | Desktop GPU |
| Medium | 18,432 | 32,768 | Mid-range laptop GPU |
| Low | 8,192 | 12,288 | Integrated GPU |
| Lite | 4,096 | 4,096 | WebGL2 fallback, CPU simulation |

### Automatic scaling

With `quality.tier` on `auto`, the app starts on Medium and measures for 1.2 seconds. It then picks the tier once, because a tier change clears the scene. After that, `src/app/qualityController.ts` compares the smoothed GPU time with the frame time and moves one step at a time along this list: pixel ratio, `fluidScale`, `fabricIterations`, `maxLiveParticles`. It steps down after 0.5 s over budget and up after 5 s below 70% of it. Without timestamps it uses frame intervals.

### What the WebGL2 fallback drops

WebGL2 has no compute shaders. `WebGPURenderer` runs the same TSL materials there, and `src/simCpu/` runs a small version of the same algorithms in a worker.

The fabric takes one pass per tick on the `lite` grid. One set of output arrays goes back and forth as transferable buffers; `step` never waits, and ticks are dropped while the worker is busy. Solver constants come from `packParams`, and tear character from `tearing/character.ts`. The shader rules are ported by hand and must be changed in both places. On closed tubes the solver lengthens and softens some constraint families, or the coarse grid bridges bends.

The fluid has 4,096 particles at a spacing of 0.03, one substep, one density iteration and a kernel radius of 2 spacings (GPU: 2.2). It follows the rules of the GPU, except for a firm fluid (jelly): the one density iteration corrects `1 + 1.5 * firm` times as hard (`FIRM_HARDER` in `density.ts`), the pull towards the net is capped at `60 * (1 - 0.5 * firm)` (`fabric.ts`) and towards the object at 60.

Ripping follows the order and state bits of the GPU, without loose threads. On this grid a nylon ladder keeps a rung every other row (GPU: every third) and starts with a hole one row long. On open sleeves the anchors carry the own weight of the cloth; tilt, fluid weight and free pieces still act. `S7_SOAK=1` runs the long random-pull test; run it after changing the solver or tearing.

A net under tension slides off thin ends on this grid. `src/simCpu/fabric/thinEnds.ts` marks the vertices over them: they resist sliding away from home while no fabric tool is held, and they and their neighbours rest 0.012 farther out. This grid also lets a taut thread run under a sharp edge between two clear vertices. On open sleeves such a pair rests up to 0.025 farther out (`raiseOverEdges` in `solver.ts`).

The `reach` and `ring` of a rip are scaled for the coarse grid (`WIDER` in `src/simCpu/fabric/tearing.ts`). `FLAWS` and `HAULS` there differ from `tear.wgsl`. Holes are somewhat larger than on WebGPU High (about 1.3 times for nylon, 1.6 to 2.2 times for the other fabrics) and have smoother edges. A torn net is taken home for as long as no tool is at work, not only until 2.5 s after a release: with one solver pass the anchors do not hold the rest of it.

The worker keeps its own work inside real time (`src/simCpu/particleCap.ts`): when its ticks take over 80% of the time they stand for, it lowers its cap on live particles (oldest first, not below 1,200), and raises it slowly once they take under 65%. Off when the quality tier is fixed in the settings. The worker does not see `tier=` or `test=1` in the address.

| Kept | Dropped |
|---|---|
| Pour, grab, poke, cut, blow, wipe, tilt, tearing, undo | High particle counts: 4,096 particles and 4,096 fabric vertices |
| All fluids and fabrics, stain and film maps (smaller) | Fluid strings and loose threads |
| Environments, decals, bloom, vignette, grain, tone mapping | Depth of field |
| PNG and WebM export, link, saves | GPU timing; quality is scaled by frame intervals |

## 6. Riskiest part and prototype

**The risk is fluid contact with a thin, moving, porous fabric within the time budget.** Every signature effect depends on it: running down, clinging, passing through the net, and moving with a pulled tent. If it leaks, jitters or is too slow, nothing else can hide that. The second risk is a rope that looks like beads. One prototype covers both.

**Scope.** One page in `proto/` with raw WGSL: the knot SDF, the tube fabric with the 12-colour solver, PBF with springs, side memory, and the fishnet opening function. The rendering is only ellipsoids, the narrow-range filter and simple shading. There are no maps, no tearing, no panel, and only a scripted pointer.

| Gate | Pass | If it fails |
|---|---|---|
| G1 Speed | With 65,536 live particles and the High grid, simulation time per 1/60 s frame has a median of at most 4.0 ms and a 95th percentile of at most 5.0 ms on the RTX 5080. With Medium counts the median is at most 1.8 ms. | Use one density iteration, then lower the particle counts by a quarter. If High is still above 7 ms, return to the decision on the fluid method. |
| G2 No leaks | On closed latex, at most 0.1% of 20,000 particles are inside after 10 s of pouring while a point is dragged at 3 units/s. | Clamp the speed to 0.8 spacings and add a substep. |
| G3 Net | With net size 0.085, 30% to 90% of the fluid reaches the object. With 0.01, less than 1% passes as particles. | Tune the pass radius; then test the clearance at three points instead of one. |
| G4 Two-way | 5,000 particles of ink resting on a stretched span move it down by 0.02 to 0.2 units, and it returns to within 0.005 after a fluid reset. | Average the impulses over the ring of neighbouring vertices. |
| G5 Rope | Over the middle 60% of a 0.45 unit fall (in the app: of the fall from the nozzle to the top of the pile), the width on screen of ink, glue and jelly varies by at most 15% (standard deviation divided by mean) and by at most 5% about its straight taper, the rope thins, and it has no gap in 60 consecutive frames. | Draw the falling part as a swept tube through the emitted particles. |
| G6 Range | A jelly ball keeps at least 70% of its height after 2 s on a flat patch, and a water ball keeps at most 15%. A glue string reaches at least 0.3 units before it breaks. | Raise the spring count from 8 to 12. |
| G7 Stable | In 60 s of scripted pouring and dragging there is no NaN, at most 3% of the emitted particles are removed at the sides of the scene, and the mean compression is at most 5%. | Limit the speed that contact and density corrections add. Adding a substep makes it worse, because the speed clamp is per substep (measured in P1). |

The G1 limit is 4.0 ms although the budget is 4.5 ms, because the maps are missing from the prototype. The prototype code is a reference. Its WGSL may be copied into `src/sim/`, but nothing may import from `proto/`.

## Data layouts inside the simulation

They are in [DATA-LAYOUTS.md](DATA-LAYOUTS.md).

## Module map

| Path | Content | Side |
|---|---|---|
| `src/contracts/` | Shared types and schema | frozen |
| `src/geometry/` | Object builders, upload parsing, `fabricGrid.ts`, `sdf.worker.ts`, `weaveTile.ts` | dev |
| `src/gpu/` | `threeBridge.ts`, `kernel.ts` (pipelines and bind groups), `timing.ts`, `readback.ts` | dev |
| `src/sim/index.ts`, `src/sim/frame.ts` | Factory and tick order | dev |
| `src/sim/fabric/` | Solver, tools, output, `tearing/` | dev |
| `src/sim/fluid/` | Emission, sort, density, springs, output | dev |
| `src/sim/coupling/` | Contact, openings, maps, object film | dev |
| `src/simCpu/` | CPU simulation and its worker | dev |
| `src/stub/` | Stub simulation | frontend |
| `src/render/scene/` | Environments, object, background, object decal | frontend |
| `src/render/toon/` | The drawn style: flat tones, outlines and lines | frontend |
| `src/render/fabric/`, `src/render/fluid/`, `src/render/post/` | Layers, composite and effects | frontend |
| `src/render/index.ts`, `src/render/composite.ts` | `createStage`, per-pixel sorting of the layers | frontend |
| `src/ui/` | Panel, toolbar, notices, styles | frontend |
| `src/ui/library/` | Looks, randomise, link, picture and video, the user's files | frontend |
| `src/ui/importer/` | Import window with its 3D preview | frontend |
| `index.html`, `src/main.ts`, `src/app/` | Start-up, pointer input, settings store, persistence, quality, export, test hook | frontend |
| `proto/` | Prototype | dev |
| `tests/unit/`, `tests/e2e/`, `tests/perf/` | Checks, one folder or file per part | each part |

## Browser checks

- Playwright must use `channel: 'chromium'`. Probed: with it, headless Chromium uses the RTX 5080 without extra flags. Playwright's default headless shell falls back to SwiftShader, a software renderer. Every WebGPU test therefore fails when `adapter.isFallback` is true.
- Timestamps are rounded to about 0.07 to 0.13 ms unless the browser starts with `--enable-unsafe-webgpu`. Performance checks pass this flag.
- Timing runs must be the only GPU work on the machine. All other checks can run at the same time.
- Chromium ignores `powerPreference` on Windows, so a laptop with two GPUs may start on the slow one. The app shows the adapter name in the quality section, so the user can see that.

## Accepted limits

- Fabric does not collide with itself, and cuts are at least one cell wide.
- Only the nearest fabric layer is sorted against the fluid. Fluid between two overlapping fabric layers is drawn behind both or in front of both.
- Fluid that falls below y = -1.8, or leaves the sides of the SDF cube (±1.6), disappears; there is no puddle.
- Imported models: GLB, glTF with its data inside, OBJ, STL, PLY and FBX 7 or newer, up to 150 MB; Draco and Meshopt compression too. Only shapes are read, at their rest pose; materials and textures are ignored, and no file makes a request. STL and PLY are taken as Z up, FBX by its own up axis. Over 500,000 triangles a model is simplified to that number; over 3,000,000 it is refused. Sizes and counts are checked in the bytes of the file before a loader takes memory for them; a text FBX over 100 MB is refused. The Draco decoder (Apache-2.0) and the meshoptimizer code (MIT) come from the three package.
- Uploads are read in `src/geometry/upload/upload.worker.ts`. Reading and preparing a model are each ended after 30 s, and the model is refused as too complex. Parts inside a closed part are left out; only the 256 largest closed parts are looked into.
- A rip does not come out exactly the same twice on WebGPU: `derive` in `tear.wgsl` reads bits of neighbours that the same pass writes.

## Sources

Read for this plan: the three.js r188 source, the [three.js migration guide](https://github.com/mrdoob/three.js/wiki/Migration-Guide), the [Codrops article on WebGPU fluids](https://tympanus.net/codrops/2025/02/26/webgpu-fluid-simulations-high-performance-real-time-rendering), [Splash](https://github.com/matsuoka-601/Splash) (narrow-range filter in WebGPU), [jspdown/cloth](https://github.com/jspdown/cloth) (XPBD cloth with graph colouring in WebGPU), [Playwright on browsers](https://playwright.dev/docs/browsers), and [What's new in WebGPU, Chrome 157–160](https://developer.chrome.com/blog/new-in-webgpu-157-160).

Reference papers for the implementer; the links were located but the papers were not re-read for this plan:

- [Position Based Fluids](https://mmacklin.com/pbf_sig_preprint.pdf), Macklin and Müller 2013
- [XPBD](https://matthias-research.github.io/pages/publications/XPBD.pdf), Macklin et al. 2016
- [Small Steps in Physics Simulation](http://mmacklin.com/smallsteps.pdf), Macklin et al. 2019
- [Unified Particle Physics for Real-Time Applications](https://mmacklin.com/uppfrta_preprint.pdf), Macklin et al. 2014, for fluid and cloth coupling
- [Particle-based Viscoelastic Fluid Simulation](https://diglib.eg.org/items/7cad7994-b781-40ce-ad04-0bf61dc94279/full), Clavet et al. 2005
- [Versatile Surface Tension and Adhesion for SPH Fluids](https://cg.informatik.uni-freiburg.de/publications/2013_SIGGRAPHASIA_surfaceTensionAdhesion.pdf), Akinci et al. 2013
- [Anisotropic kernels](https://dl.acm.org/citation.cfm?id=2421641), Yu and Turk 2013
- [Narrow-Range Filter](https://ttnghia.github.io/pdf/NarrowRangeFilter.pdf), Truong and Yuksel 2018
- [MLS-MPM and CPIC](https://yuanming.taichi.graphics/publication/2018-mlsmpm/mls-mpm-cpic.pdf), Hu et al. 2018
