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
- Finished parts (P1, P2, the gate decision, C0, S1 to S6, F1 to F6 and F8) are in [WORKPLAN-DONE.md](WORKPLAN-DONE.md).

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

**Run the narrowest check that proves the change.**

- A part runs its own spec file, and single older tests (`-g`) that its change can really break. It does not run groups of older files.
- After a failure or a small change, only the affected test runs again.
- The full end-to-end set runs once, on the merged code, when no agent builds or tests on the machine. Split it into parallel runs: `npm run e2e -- --shard=1/4 --output test-results-1`, and so on. Tests that fail there run again alone, and not the whole set.
- Whoever coordinates the parts starts no builds or tests while a part is running.

**Browser rules for `e2e` and `perf`:**

- Use `channel: 'chromium'` in headless mode. Fail the test when `adapter.isFallback` is true, except in tests that set `backend=webgl2`.
- Open the app with `test=1`, drive it through `window.__fluidFabric`, and advance time only with `advance(frames)`. Never wait for a fixed time.
- Every test ends with the assertion that `errors` is empty.
- A performance check warms up for 120 frames, then measures 300 frames, and reports the median, the 95th percentile and the adapter name.

**Screenshots** are taken with `capture()` at 1280 × 720 unless a part says otherwise and saved as `artifacts/shots/<part>/<name>.png`, which git ignores. The person or agent who does the part must open and look at every one of them, and the report says what each shows. Numbers prove that something works; only the pictures prove that it looks right.

---

## Simulation line (dev)

All end-to-end checks in this line use the real simulation and the stage that is on `main` at that time.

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

## Interface line (frontend)

These parts use `sim=stub`.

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
