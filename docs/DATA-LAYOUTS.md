# Data layouts inside the simulation

Part of [ARCHITECTURE.md](ARCHITECTURE.md). Buffers and bits that the simulation parts share.

N is `maxParticles` and V is the number of simulation vertices, `cells[0] * cells[1]` for a tube and `cells[0] * (cells[1] + 1)` for a sleeve. Outputs for the renderer are listed in [CONTRACTS-SIMULATION.md](CONTRACTS-SIMULATION.md#simulation).

| Buffer | Element | Count | Content |
|---|---|---|---|
| `particlePosition` | `vec4f` | N | position, mass share (0 is dead). When nothing of a fluid is alive or leaving the nozzle, its slots are freed and its count is 0 |
| `particleFlags` | `u32` | N, by slot | fluid index 2 (bits 0-1), side 2 (2-3), contact and alive flags (4-14; 12 speck; 13 fast hit and 14 soaking through, both set by contact and cleared by the maps; 15 sags from a tether), generation 8 (16-23), neighbour count (24-31) |
| `particlePredicted` | `vec4f` | N | in cell order: predicted position and a copy of the flags |
| `particleVelocity` | `vec4f` | N | velocity |
| `particleLambda` | `f32` | N | density multiplier, in cell order |
| `particleContact` | `vec4u` | N | fabric contact in cell order: nearest vertex or none, cell, position in the cell (bits). `particleNearest`: `u32`, N by slot, the vertex found last |
| `particleSpring` | `vec2u` | 8 N, by slot | partner slot (bits 0-15), its generation (16-23), used (31); rest length (bits). The lower slot of a pair owns the spring |
| `follower` | `vec4f` | 2 N, by slot | wobble of a firm fluid: place and 1 while it runs; velocity |
| `tether`, `nextTether` | `Tether`, 32 bytes | N each, by slot and in cell order | anchor, depth, age, root slot, generation and state, life. After the last substep `nextTether` holds two claim words per root slot: one particle draws each strand |
| `sortedPosition`, `sortedVelocity` | `vec4f` | N each | copies in cell order |
| `sortedSlot`, `slotSorted` | `u32` | N each | slot of each sorted entry, and sorted entry of each slot |
| `particleNeighbours` | `u32` | 65 N | count and up to 64 indices, row by row (all first entries, then all second). A fluid at rest density has about 44 |
| `particleAxis` | `vec4f` | N, by slot | ellipsoid axis and stretch for drawing |
| `particleCellStart` | `u32` | 131,072 | counting sort table: the end of each cell |
| `particleDelta` | `atomic<i32>` | 4 N | fixed-point position correction; springs add to both ends |
| `stringA`, `stringB` | `vec4f` | one per string | one end and its radius; the other end and the fluid. The fraction of the fourth number of `stringB` gives the radius there: the fluid is its whole part, and with a fraction `f` above 0, `f = 0.998 far / (near + far)`, so `far = near f / (0.998 - f)`. A whole number means that both ends are as thick. Readers of the fluid take the whole part |
| `fabricPosition`, `fabricPrevious` | `vec4f` | V each | position, inverse mass; previous position, share of weight added by wetness |
| `fabricAnchor` | `vec4f` | V | place on the object, anchor stiffness |
| `fabricRest` | `f32` | 6 V | rest lengths of the six constraints |
| `fabricState` | `u32` | V | bits 0–5 broken edges, 6 dead cell, 7 open, 8–15 damage, 16–21 ticks since the edge tore (63 = done: the curl of a rim, the stretch of the threads across a cut), 22 fresh cut, 23 ladder cell, 24 free piece, 25–31 looseness |
| `fabricImpulse` | `atomic<i32>` | 4 V | fixed-point displacement from the fluid, and the steps for which the vertex still counts as loaded |
| `fabricCellStart`, `fabricSorted` | `u32` | 131,072 and V | vertex hash |
| `tearSnapshot` | `u32` | 12 V | one slot per stroke: eight undo steps, and strokes whose tears are not reported yet |
| `tearLadders` | `u32` | 3 x 12 | places 16 to 18 of `tearCounts`, per snapshot slot |
| `tearCounts` | `atomic<u32>` | 19 | counts and stroke state of the tearing; the places are named in `tearing/shaders/grid.wgsl`. `LOSS` (12) is read by the fabric solver: the share of a pull's guide that broken threads have taken. 16 to 18: workgroups of `holdLadder` (indirect) |
| `looseThreads` | `vec4f` | 2 × 8 per thread | eight points from the rim, then their places one tick before. Fourth numbers, points: root vertex, length of a piece, age in ticks, radius; places before: root on a forward edge (2 × axis + share, 0 = the vertex) and the sprout direction. A ring: the newest takes the place of the oldest |
| `looseThreadSnapshot`, `looseThreadCounts` | `vec4f`, `u32` | 12 copies and 12 | the threads and their number, per snapshot slot |
| `maps.records`, `maps.deposits` | 32 bytes | N each | what each particle gives the maps in a tick (`maps/records.wgsl`) |
| `objectFilm.voxels` | `atomic<u32>` | SDF resolution³ | film on the object: fluid (bits 0-1), amount in 1/1024 (from bit 2) |

In the uniforms of the fluid, each `Fluid` is 20 floats: `thread.zw` is static friction and firmness, `lump` the grip on the object, then stiffness, damping and drawn share of the wobble. The uniform of the coupling ends with `hold`, four `vec4f`: static friction, extra depth of an opening.

In the uniforms of the fabric, `tear.z` of `Params` is how far the loose cloth around a tear draws in, `info.z` of a grab is the way to the camera (snorm8 xyz), and word 22 of the tearing `Rule` is the looseness lost per ring.

On High, the particle buffers take about 34 MB, more than half of it the neighbour lists, the fabric buffers about 5 MB, the three maps with their second copies 80 MB, and the two volumes about 25 MB; the voxel buffer of the object film adds 8 MB and the two record buffers of the maps 4 MB. Rules for all kernels:

- At most eight storage buffers per shader stage, which is the default device limit.
- No `shader-f16` and no subgroups, so that there is one code path.
- Every random number comes from a hash of the seed, the tick and the index, so runs repeat.
- Every kernel guards against NaN: a bad particle dies, and a bad vertex returns to its anchor. More than 100 in one second raises the `unstable` event.
