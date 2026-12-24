# Simulation

Sections 1 to 3 of [ARCHITECTURE.md](ARCHITECTURE.md): the fluid method, the fabric method and the coupling. Decisions, stack, rendering, budgets, tiers and the module map stay in ARCHITECTURE.md.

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
3. Update the springs and tethers.
4. Run two iterations of density constraint, spring correction and contact correction. The density correction also pushes apart two particles closer than 0.85 spacings, or cohesion squeezes a falling rope of ink to a hair.
5. Derive the velocity, with adhesion and friction against surfaces. Near a surface, the corrections of a substep may raise the speed by at most 0.02 units/s, so that drags fling little fluid. Then apply viscosity (XSPH) and cohesion.

Slots are a ring: a new particle overwrites the oldest slot, so no free list is needed. An 8-bit generation number in each slot lets springs notice that their partner was replaced.

### Springs

Each particle owns up to eight springs. A spring forms when two particles of the same fluid come close and move against each other by less than 0.5 units/s, unless both are in flight (faster than 0.9 units/s, and neither has touched the object or the fabric). Springs made in a falling stream gather it into beads; springs made in the middle of an impact hold a lump compressed. Its rest length drifts toward the current length (plastic flow), and it breaks when it is stretched too far. A rest length is never shorter than the spacing, for the same reason. The method follows [Clavet et al. 2005](https://diglib.eg.org/items/7cad7994-b781-40ce-ad04-0bf61dc94279/full).

A chain of springs cannot carry a drop, so glue also has tethers (`shaders/threads.wgsl`). A drop sags from an overhang on one for `1.7 √k` s, at most `1.5 k` units deep (cap 1.55), with k = `max(0, s − 0.25) / 0.65 · (1 − e²)³`: ink and jelly get none. Each drop, and a stopped pour, draws one tapering strand of capsules. Tethers hang from fixed points, not from moving fabric.

### One solver, four fluids

Every fluid runs the same kernels. Only these numbers differ, and `src/sim/fluid/fluidParams.ts` computes them from the settings:

| Setting (0 to 1) | Physical value |
|---|---|
| `viscosity` v | XSPH rate `4 + 600 v³` per second, applied as `1 - exp(-rate * dt)` |
| `stickiness` | Adhesion acceleration 0 to 60 units/s² within two particle spacings of a surface (a narrower band let hanging glue fall off whole); tangential friction 0 to 0.95 per 1/30 s; elasticity raises it, so that a lump holds on where it lands |
| `stringiness` s | A stretched spring pulls with at least stiffness `0.06 s²`; a spring breaks at a stretch of `1.1 + 2.9 s + elasticity` |
| `elasticity` e | Spring stiffness `0.35 e^0.75` per iteration; the plastic flow time runs exponentially from 0.03 s to 60 s |
| `surfaceTension` | Strength 0 to 1.2 of the [Akinci cohesion kernel](https://cg.informatik.uni-freiburg.de/publications/2013_SIGGRAPHASIA_surfaceTensionAdhesion.pdf) |
| `density` | Particle mass relative to the fabric mass |
| `dryingSpeed` | Film and moisture half-life, exponentially from 120 s to 4 s |

A fluid with elasticity above 0.2 is firm (jelly). It has static friction on net and object, a stronger pull to the net, and to the object once it has touched the net; it resists passing openings, and joins faster after landing. A stream in flight still does not join. Its quiver and the dent of a poke are only drawn (`shaders/jiggle.wgsl`): each particle has a damped follower (3 to 5 Hz by elasticity) whose lag offsets the drawn position. The solver does not see it.

On High, Medium and Low the distance between the layers of a stream is scaled so that all three pour the volume of High. Each particle of a layer is born at its own share of the distance to the next.

Springs are skipped when both `stringiness` and `elasticity` are below 0.05, so water does not pay for them. A particle keeps its fluid index, so fluids share a scene and a changed setting affects fluid already there. All fluids share the density solve. Between two fluids, viscosity takes the harmonic mean and cohesion half of the smaller one, and springs join only particles of one fluid.

A thin fluid that hits hard throws off specks. A string is drawn for a spring of at least 1.6 spacings in a thin place (one end has 10 neighbours or fewer) whose ends are not both on a surface.

A ray that meets the object starts the stream about `pour.height` above the pointed place, on an arc that lands there: straight down where that is free, else from the camera's side or another, then faster or from lower, the first arc that the CPU distance field says is free (`nozzle.ts`). Where no arc is free the stream leaves from just in front of the place, along the ray. A held nozzle moves with the pointed place and glides from one arc to another. Beside the object, the nozzle sits over the nearest stretch of the ray from which the fall is about `pour.height`.

### Film and stain maps

A particle that rests on the fabric transfers mass into maps in the uv space of the fabric, shrinks, and disappears when 15% of its mass is left. The maps carry what particles cannot: a feathered, persistent stain.

| Map | Format | Content |
|---|---|---|
| `stainMap` | `rgba16float` | Pigment that is soaked into the fibres |
| `filmMap` | `rgba16float` | Wet layer on top: colour and thickness |
| `moistureMap` | `rg16float` | Moisture and gloss |

Each tick, what particles give up is drawn as soft discs, added into all three maps at once. Then a pass over a quarter of the uv rows, in turn, spreads moisture and pigment along the threads (wicking), lets the film creep downhill, and dries it. Pigment moves only while the fibres are moist, which feathers edges. The fabric takes fluid up unevenly: each deposit lands a little off its particle, by smooth noise fixed on the fabric (`uneven.wgsl`, CPU port `uneven.ts`; two patch sizes in world units, no seam, nothing over an open end). Without it a stain ends on a grid column, because fluid runs straight down those. Splatter specks come from the impact: a fast hit throws a tiny particle whose whole mass becomes stain where it lands.

The object has no usable uv for an arbitrary upload. Its wetness lives in `objectFilm`, an RGBA8 volume of the SDF's resolution. Particles that touch write the voxels there, and a 32nd of it dries each tick. A voxel keeps the first fluid that wet it. A particle marks the object a little off the point below it, so that the trace does not end on a straight line: two sizes of 3D noise fixed in object space (`unevenSpot`) shift the spot along the surface by at most 0.15. The GPU then projects it back onto the surface. The CPU does not, as its voxels are wider than the step leaves the surface by, and it reads the noise from a 48³ table per size.

The WebGL2 fallback keeps the same maps in the worker (`src/simCpu/coupling/`), spreads them in 16 strips, keeps an object film of 48 voxels a side, and hands one changed map to the main thread per frame. A readback can therefore lag a few frames. Its density and spring passes share the pair distances of the neighbour search; the last pass measures them again. `node tests/perf/s7-bench.mjs --old <worktree>` times each pass against another checkout. The CPU film in an opening counts as eight pushes and two chances to break per tick, and a particle is through at three contact radii.

The wipe brush sweeps from the pointer ray of the last tick to the present one, and clears the film on the object, on both backends.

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

A grab moves one vertex and guides those around it, along the pull only, into a tent with a rounded tip, because threads under a point load make a needle. The pinched vertex follows the pointer at up to 3 units per second of fabric time, an even share in each substep. The reach grows with the pull and the tool radius and shrinks with stretch. From 0.4 to 2.5 s after a release, in an upright scene, every undamaged vertex is moved home, and one whose way home leads into the object passes through it. A vertex that fluid touched in the last 0.25 s and that is within 0.25 units of home is left to sag.

Tearing never splits vertices. Each vertex stores one word with six edge bits, one cell bit and a damage value.

1. An edge that stays above its limit gains damage and then breaks. The limit is a stretch of `(1.9 + 2.75 * tearStrength)` times the strength of the fabric type, with 6% noise. A thread beside a broken one gives sooner, so rips run; the longer the rip of one stroke, the more it takes to go on. A rip under a grab starts only where the cloth faces the camera (normal share above 0.35) and runs no further round than -0.1. Around a tear, looseness falls by the fabric's `ring` per ring of vertices, and loose threads draw in by up to the fabric's `draw`.
2. A cell dies when two of its four border edges are broken. At most one colour may break per tick, so a hole grows visibly.
3. Rest lengths along a rim shrink by 5 to 10%, by fabric, and a small force along the normal curls the edge. A cut leaves a hairline at first; the threads across it stretch and give way over about half a second, so the slit gapes open.
4. Loose threads are chains of eight points hanging from a rim, or on a net from where a cord meets it. Share, length and thickness are per fabric. The tier sets the most there can be, the newest replacing the oldest, and undo restores them. The cords of a net are put away when it becomes another fabric.
5. Nylon runs as a ladder: a strip three cells wide along v in which every third row keeps a rung. `holdLadder` holds it before each substep, only while there is one.

The renderer softens the cell outline with noise that follows the threads, so the edge looks frayed and not stepped. The smallest cut is one cell wide. That is the accepted cost of not splitting vertices.

**Undo is cheap.** Because the topology is only one word per vertex, a snapshot is 128 KB on High. Eight snapshots are kept, one for each stroke.

Fabric does not collide with itself. The knot strands are about 0.2 units apart, so this rarely shows.

## 3. Coupling

### Object

The SDF covers the cube from -1.6 to +1.6 and is stored as an `rgba16float` 3D texture with the gradient in RGB and the distance in A. The worker computes exact distances near the surface and propagates them outward. The sign comes from flooding the outside, not from normals, so uploads with holes still work: an open surface becomes a thin shell. A CPU copy stays in memory to place the pour nozzle.

### Fluid and fabric

1. Fabric vertices go into their own hash once per substep. The fluid is sorted and every side is taken before the fabric moves; contacts are found again after it.
2. Each particle finds the nearest vertex and then tests the eight triangles around it. The result is the cell, the position inside the cell, and a signed distance.
3. **Tunnelling** is prevented by memory, not by thickness. A particle stores the side it is on while it stays near (within the larger of 0.045 and 3.6 spacings). The side is set from the positions at the *start* of the substep and changes only through an opening. A particle found on the wrong side is put back.
4. **Openings** use `openingClearance` from the contract. An opening wider than two contact radii, times 1 + surface tension, holds only a weak film that a moving or heavy particle pushes through and that breaks by chance (S6 lets a torn cell pass everything). Otherwise the particle collides with the threads and sticks.
5. **Fine weaves** (nylon, knit, lace) have openings smaller than a particle. A whole particle seeps through by chance (nylon 0.02, knit 0.08, lace 0.35 per second at an open spot). S5 moves that mass into `stainMap`.
6. **Fluid pushes fabric** through fixed-point atomic sums at the three vertices of the contact triangle. S5 adds the weight of moisture and film.
7. **A moving surface** drags the fluid on it with most of its stickiness, and shears it off above 2 to 5 units/s. Fluid is held against lifting off as strongly as it is gripped. Without this grip a pulled net passes up through the ink. The constants are in `src/sim/coupling/params.ts`.

Openings exist only in a function, so the net size can change live without rebuilding a mesh. The simulation and the renderer sample the same tile, and a parity test compares both ports with the TypeScript reference in `src/contracts/weave.ts`.
