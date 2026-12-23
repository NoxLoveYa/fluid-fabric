# Architecture

Fluid Fabric is a browser toy: viscous fluid is poured over stretchy fabric that is wrapped around a sculptural object. This document holds the technical decisions. The exact interfaces are in [CONTRACTS.md](CONTRACTS.md), and the build order is in [WORKPLAN.md](WORKPLAN.md).

**Subject rule (fixed).** The fabric covers abstract objects only: a twisted torus knot, a sphere, a vase, a balloon dog, an abstract statue form, or a model that the user uploads. No human body, legs, mannequin or worn clothing appears anywhere in the app, its presets, its copy or its documents.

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

## 1. Fluid method

**Recommendation: PBF particles with springs, combined with film maps.**

| Option | For | Against |
|---|---|---|
| **PBF with springs** (chosen) | It is stable at large steps, shares the position-based form of the fabric solver, handles layers that are one particle thick, and makes contact with a thin sheet explicit. | It needs a neighbour search, so it handles fewer particles than MLS-MPM. |
| MLS-MPM | It is the fastest option for bulk fluid: about 100,000 particles on an integrated GPU ([Codrops article](https://tympanus.net/codrops/2025/02/26/webgpu-fluid-simulations-high-performance-real-time-rendering)). Jelly is natural. | Material on both sides of a thin fabric mixes through the shared grid unless a compatible-grid method such as [CPIC](https://yuanming.taichi.graphics/publication/2018-mlsmpm/mls-mpm-cpic.pdf) is added. A thin rope needs a very fine grid across the whole scene. |

This scene is thin ropes, thin films and a porous sheet, not a tank of water. That is exactly where the grid method is weak, and 65,536 particles are enough because fluid leaves the particle system as it soaks in.

### Particles

One tick is 1/120 s. High and Medium use two substeps per tick, and Low uses one. Each substep runs these steps:

1. Apply gravity, tools and air; clamp the speed to 1.2 particle spacings per substep; predict positions.
2. Hash the particles into cells of one kernel radius (2.2 spacings) with a counting sort, and copy the data in sorted order.
3. Update the springs.
4. Run two iterations of density constraint, spring correction and contact correction. The density correction also pushes apart two particles closer than 0.85 spacings, or cohesion squeezes a falling rope of ink to a hair.
5. Derive the velocity, with adhesion and friction against surfaces. Near a surface, the corrections of a substep may raise the speed by at most 0.02 units/s, so that drags fling little fluid. Then apply viscosity (XSPH) and cohesion.

Slots are a ring: a new particle overwrites the oldest slot, so no free list is needed. An 8-bit generation number in each slot lets springs notice that their partner was replaced.

### Springs

Each particle owns up to eight springs, stored as partner slot, generation and rest length. A spring forms when two particles of the same fluid come close, its rest length drifts toward the current length (plastic flow), and it breaks when it is stretched too far. A rest length is never shorter than the spacing, or springs made in an impact hold a lump of jelly compressed (G7 then read 4.8 to 5.0 % against its 5 %). A spring pushes and pulls with the stiffness from `elasticity`; a stretched one also pulls with a stiffness from `stringiness`, so `stringiness` alone gives longer strings. The method follows [Clavet et al. 2005](https://diglib.eg.org/items/7cad7994-b781-40ce-ad04-0bf61dc94279/full). It gives glue its strings and jelly its bounce.

### One solver, four fluids

Every fluid runs the same kernels. Only these numbers differ, and `src/sim/fluid/fluidParams.ts` computes them from the settings:

| Setting (0 to 1) | Physical value |
|---|---|
| `viscosity` v | XSPH rate `4 + 600 v³` per second, applied as `1 - exp(-rate * dt)` |
| `stickiness` | Adhesion acceleration 0 to 60 units/s² within two particle spacings of a surface (a narrower band let a hanging drop of glue fall off whole); tangential friction 0 to 0.95 per 1/30 s; elasticity raises it, so that a lump holds on where it lands |
| `stringiness` s | A stretched spring pulls with at least stiffness `0.06 s²`; a spring breaks at a stretch of `1.1 + 2.9 s + elasticity` |
| `elasticity` e | Spring stiffness `0.35 e^0.75` per iteration; the plastic flow time runs exponentially from 0.03 s to 60 s |
| `surfaceTension` | Strength 0 to 1.2 of the [Akinci cohesion kernel](https://cg.informatik.uni-freiburg.de/publications/2013_SIGGRAPHASIA_surfaceTensionAdhesion.pdf) |
| `density` | Particle mass relative to the fabric mass |
| `dryingSpeed` | Film and moisture half-life, exponentially from 120 s to 4 s |

Springs are skipped when both `stringiness` and `elasticity` are below 0.05, so water does not pay for them. A particle keeps its fluid index, so several fluids can be in the scene at once and a changed setting affects fluid that is already there. All fluids share the density solve. Between two fluids, viscosity takes the harmonic mean and cohesion half of the smaller one, and springs join only particles of one fluid.

A thin fluid that hits hard throws off specks. A string is drawn for a spring of at least 1.6 spacings in a thin place (one end has 10 neighbours or fewer) whose ends are not both on a surface.

The nozzle sits over the nearest stretch of the pointer ray from which the fall is about `pour.height`; a ray that meets the object pours from just in front of it.

### Film and stain maps

A particle that rests on the fabric transfers mass into maps in the uv space of the fabric, shrinks, and disappears when 15% of its mass is left. The maps carry what particles cannot: a feathered, persistent stain.

| Map | Format | Content |
|---|---|---|
| `stainMap` | `rgba16float` | Pigment that is soaked into the fibres |
| `filmMap` | `rgba16float` | Wet layer on top: colour and thickness |
| `moistureMap` | `rg16float` | Moisture and gloss |

Each tick, contacts are drawn as small soft quads with additive blending into all three maps at once. Then one full-screen pass in uv space spreads moisture and pigment along the threads (wicking), lets the film creep downhill, and dries it. Pigment moves only while the fibres are moist, which leaves the darker, feathered rim. Splatter specks come from the impact: a fast hit throws a few tiny particles whose whole mass becomes stain at the next contact.

The object has no usable uv for an arbitrary upload. Its wetness lives in `objectFilm`, an RGBA8 volume of the same resolution as the SDF, and only voxels near the surface are updated.

## 2. Fabric method

**Recommendation: XPBD on a structured grid, one iteration per small step.** The fabric is always a grid of `cells[0]` around by `cells[1]` along. This one choice removes four hard problems:

- **Graph colouring** is known in advance. Every vertex owns six constraints: along u, along v, two diagonals, and two bending constraints that skip one vertex. Each family splits into two independent colours, so one iteration is 12 dispatches. Both axes must be multiples of four.
- **Stain uv** is the grid itself: one chart without an atlas, and it closes on itself.
- **Weave direction** is continuous, so fishnet looks right without a parameterisation algorithm.
- **Neighbours** need no adjacency buffer, which makes contact and tearing cheap.

With one iteration per step the XPBD multiplier starts at zero each time, so no multiplier buffer is needed. This follows the small-steps result in [Macklin et al. 2019](http://mmacklin.com/smallsteps.pdf). `TierSpec.fabricIterations` counts these inner steps within one fluid substep.

An irregular triangle mesh with general graph colouring was rejected. It would fit any shape more evenly, but it needs a uv atlas, a run-time colouring and an adjacency structure.

### Wrapping an object

`src/geometry/fabricGrid.ts` builds the grid on the CPU in a worker.

- **Tube** (the knot): rings are swept along the closed centre line with a frame that does not twist, and the leftover angle is spread over the whole length so that the ends meet. After normalisation the knot tube is about 0.87 around and 9.2 long, so a High cell is about 0.014 by 0.018 units.
- **Sleeve** (all other objects): an open sleeve around the main axis starts outside the object. It is relaxed under tension for about 200 iterations and pushed out of the SDF to an offset of 0.012. It spans concave gaps the way real stretch fabric does, and both ends gather into a hem that is pinned.

The rest lengths are the wrapped lengths divided by 1.15, so the fabric is under tension and any hole opens by itself.

### Holding on, pulling and tearing

On the GPU a new fabric first runs 960 ticks without anchors, and the shape that it settles into becomes its rest shape. Hems are fixed. All remaining vertices have a weak spring to their place on the object, which weakens with damage. This keeps the fabric from drifting and lets torn flaps hang.

A grab moves one vertex and guides those around it, along the pull only, into a tent with a rounded tip, because threads under a point load make a needle. The reach grows with the pull and the tool radius and shrinks with stretch. From 0.4 to 2.5 s after a release, in an upright scene, every vertex is moved home, and one whose way home leads into the object passes through it.

Tearing never splits vertices. Each vertex stores one word with six edge bits, one cell bit and a damage value.

1. An edge that stays above its limit gains damage and then breaks. The limit is a stretch of `1.15 + 2.2 * tearStrength`, varied by 15% of noise per edge.
2. A cell dies when two of its four border edges are broken. At most one colour may break per tick, so a hole grows visibly instead of exploding.
3. The loss of tension opens the hole. Rest lengths along the rim shrink by 8%, and a small force along the normal curls the edge.
4. Some breaks start a loose thread: a chain of eight points that hangs from a rim vertex.

The renderer softens the cell outline with noise that follows the threads, so the edge looks frayed and not stepped. The smallest cut is one cell wide. That is the accepted cost of not splitting vertices.

**Undo is cheap.** Because the topology is only one word per vertex, a snapshot is 128 KB on High. Eight snapshots are kept, one for each stroke.

Fabric does not collide with itself. The knot strands are about 0.2 units apart, so this rarely shows.

## 3. Coupling

### Object

The SDF covers the cube from -1.6 to +1.6 and is stored as an `rgba16float` 3D texture with the gradient in RGB and the distance in A. The worker computes exact distances near the surface and propagates them outward. The sign comes from flooding the outside, not from normals, so uploads with holes still work: an open surface becomes a thin shell. A CPU copy stays in memory to place the pour nozzle.

### Fluid and fabric

1. Fabric vertices go into their own hash once per substep.
2. Each particle finds the nearest vertex and then tests the eight triangles around it. The result is the cell, the position inside the cell, and a signed distance.
3. **Tunnelling** is prevented by memory, not by thickness. A particle stores the side it is on. The side is set from the positions at the *start* of the substep, before either body moved, and it changes only through an opening. A particle that is found on the wrong side is put back. The speed clamps on both bodies guarantee that contact is found before a crossing.
4. **Openings** use `openingClearance` from the contract. The particle may change sides when the clearance is larger than its radius, scaled up by surface tension, or when the cell is torn. Otherwise it collides with the threads and sticks.
5. **Fine weaves** (nylon, knit) have openings smaller than a particle. There, fluid soaks in and seeps: mass moves to `stainMap`, and a small share comes out on the inner side at a rate set by the mean opening.
6. **Fluid pushes fabric** through fixed-point atomic sums at the three vertices of the contact triangle. Moisture and film also add weight to a vertex, so soaked fabric sags.

Openings exist only in a function, so the net size can change live without rebuilding a mesh. The simulation and the renderer sample the same tile, and a parity test compares both ports with the TypeScript reference in `src/contracts/weave.ts`.

## 4. Rendering

### Layers

Fabric is semi-transparent, and fluid can be in front of it or behind it. The frame therefore renders three layers and sorts them per pixel:

1. **Object**: opaque, HDR colour and depth, with a shadow map from the key light. The fabric casts a shadow through its weave.
2. **Fabric**: premultiplied colour, alpha and depth; back faces first, then front faces.
3. **Fluid**: depth, thickness, absorption and normal.

The composite draws the farther layer first. Fluid refracts whatever is behind it, including the net.

### Fluid

- **Shape.** Every particle is an ellipsoid with one long or short axis. The axis comes from the spread of its neighbours, a cheap form of [Yu and Turk](https://dl.acm.org/citation.cfm?id=2421641): a rod inside a rope, a flat disc on the fabric.
- **No beads.** Four measures work together. The nozzle emits a packed cross-section along the whole path since the last substep, so there are no gaps. Ellipsoids overlap along the rope. Stretched springs are drawn as capsules (`strings`). The [narrow-range filter](https://ttnghia.github.io/posts/narrow-range-filter/) then smooths the depth without joining separate strands.
- **Shading.** Normals come from the filtered depth. The colour uses Beer–Lambert absorption over the thickness, a refracted look-up into the background, Fresnel reflection of the environment, and a sharp highlight from the key light.

Marching cubes was rejected. A grid that is fine enough for a rope 0.02 units thick would be far too large for the whole scene.

### Fabric

- The weave tile stores the distance to the nearest thread, so thickness changes live and edges stay sharp at any zoom. The edge is anti-aliased with screen derivatives. Where threads become smaller than a pixel, the shader fades to the mean coverage from the tile, which prevents moiré.
- Strain drives sheerness. As the area grows, threads thin out, openings grow, and alpha falls. `sheerness` sets the base alpha of the thread itself.
- Lighting uses a sheen lobe along the thread direction. Latex uses a clear coat instead.
- `stainMap` multiplies the thread colour, `moistureMap` darkens it, and `filmMap` adds a glossy layer that also closes small openings.
- Torn edges come from `cellMap` with noise along the threads, and loose threads are drawn as thin ribbons.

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

Ticks are fixed at 120 per real second, and slow motion shortens the time step instead of skipping ticks, so it stays smooth. When a frame takes too long, the simulation drops ticks and slows down; it never tries to catch up.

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

With `quality.tier` on `auto`, the app starts on Medium and measures the first two seconds. It then picks the tier once, because a tier change clears the scene. After that, `src/app/qualityController.ts` compares the smoothed GPU time with the frame time and moves one step at a time along this list: pixel ratio, `fluidScale`, `fabricIterations`, `maxLiveParticles`. It steps down after 0.5 s over budget and up after 5 s below 70% of it. Without timestamps it uses frame intervals.

### What the WebGL2 fallback drops

WebGL2 has no compute shaders. `WebGPURenderer` runs the same TSL materials there, and `src/simCpu/` runs a small version of the same algorithms in a worker.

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
| G5 Rope | Over the middle 60% of a 0.45 unit fall (in the app: of the fall from the nozzle to the top of the pile), the width on screen varies by at most 15% (standard deviation divided by mean) for ink and glue, and the rope has no gap in 60 consecutive frames. | Draw the falling part as a swept tube through the emitted particles. |
| G6 Range | A jelly ball keeps at least 70% of its height after 2 s on a flat patch, and a water ball keeps at most 15%. A glue string reaches at least 0.3 units before it breaks. | Raise the spring count from 8 to 12. |
| G7 Stable | In 60 s of scripted pouring and dragging there is no NaN, at most 3% of the emitted particles are removed at the sides of the scene, and the mean compression is at most 5%. | Limit the speed that contact and density corrections add. Adding a substep makes it worse, because the speed clamp is per substep (measured in P1). |

The G1 limit is 4.0 ms although the budget is 4.5 ms, because the maps are missing from the prototype. The prototype code is a reference. Its WGSL may be copied into `src/sim/`, but nothing may import from `proto/`.

## Data layouts inside the simulation

N is `maxParticles` and V is the number of simulation vertices, `cells[0] * cells[1]` for a tube and `cells[0] * (cells[1] + 1)` for a sleeve. Outputs for the renderer are listed in [CONTRACTS.md](CONTRACTS.md#simulation).

| Buffer | Element | Count | Content |
|---|---|---|---|
| `particlePosition` | `vec4f` | N | position, mass share (0 is dead) |
| `particleFlags` | `u32` | N, by slot | fluid index 2 (bits 0-1), side 2 (2-3), contact and alive flags (4-12), generation 8 (16-23), neighbour count (24-31) |
| `particlePredicted` | `vec4f` | N | in cell order: predicted position and a copy of the flags |
| `particleVelocity` | `vec4f` | N | velocity |
| `particleLambda` | `f32` | N | density multiplier, in cell order |
| `particleContact` | `vec4f` | N | cell index (bits), position in the cell, signed distance |
| `particleSpring` | `vec2u` | 8 N, by slot | partner slot (bits 0-15), its generation (16-23), used (31); rest length (bits). The lower slot of a pair owns the spring |
| `sortedPosition`, `sortedVelocity` | `vec4f` | N each | copies in cell order |
| `sortedSlot`, `slotSorted` | `u32` | N each | slot of each sorted entry, and sorted entry of each slot |
| `particleNeighbours` | `u32` | 65 N | count and up to 64 indices, row by row (all first entries, then all second). A fluid at rest density has about 44 |
| `particleAxis` | `vec4f` | N, by slot | ellipsoid axis and stretch for drawing |
| `particleCellStart` | `u32` | 131,072 | counting sort table: the end of each cell |
| `particleDelta` | `atomic<i32>` | 4 N | fixed-point position correction; springs add to both ends |
| `fabricPosition`, `fabricPrevious` | `vec4f` | V each | position, inverse mass; previous position, wet mass |
| `fabricAnchor` | `vec4f` | V | place on the object, anchor stiffness |
| `fabricRest` | `f32` | 6 V | rest lengths of the six constraints |
| `fabricState` | `u32` | V | bits 0–5 edges, bit 6 cell, bits 8–15 damage, bits 16–23 curl |
| `fabricImpulse` | `atomic<i32>` | 4 V | fixed-point impulse and contact count |
| `fabricCellStart`, `fabricSorted` | `u32` | 65,537 and V | vertex hash |
| `tearSnapshot` | `u32` | 8 V | undo ring |
| `looseThread` | `vec4f` | 2 × 8 per thread | position and previous position |

On High, the particle buffers take about 30 MB, more than half of it the neighbour lists, the fabric buffers about 5 MB, the three maps with their second copies 80 MB, and the two volumes about 25 MB. Rules for all kernels:

- At most eight storage buffers per shader stage, which is the default device limit.
- No `shader-f16` and no subgroups, so that there is one code path.
- Every random number comes from a hash of the seed, the tick and the index, so runs repeat.
- Every kernel guards against NaN: a bad particle dies, and a bad vertex returns to its anchor. More than 100 in one second raises the `unstable` event.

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
| `src/render/fabric/`, `src/render/fluid/`, `src/render/post/` | Layers, composite and effects | frontend |
| `src/render/index.ts`, `src/render/composite.ts` | `createStage`, per-pixel sorting of the layers | frontend |
| `src/ui/` | Panel, toolbar, notices, styles | frontend |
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
- Compressed GLB files (Draco or Meshopt) and materials from uploads are not supported. The app uses the object material settings instead.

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
