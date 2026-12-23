# Status

Updated 2026-12-23. Work is in progress.

## Done, on `main`

- Plan: [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRACTS.md](CONTRACTS.md), [WORKPLAN.md](WORKPLAN.md).
- P1: fabric, fluid and contact. Values are in `proto/results.json`. The G7 limit on fluid removed at the sides was lowered from 5% to 3% after the last run on `main`, which measured 1.7% and 1.8%.
- C0: contracts, stub simulation and shell. `npm run dev`, then open `/?sim=stub`.
- F1: stage, six environments, object material, decals and backgrounds. Shadow, object and placeholder layers take 1.12 to 1.15 ms at 2560 x 1440, above the 1.0 ms budget; F4 brings that down.
- F5: tools, settings panel, input, shortcuts and screen states.

## Running

| Part | Worktree | Branch |
|---|---|---|
| P2 | `C:\bs\bs-projects\wt\ff-p1` | `p2-springs` |
| S1 | `C:\bs\bs-projects\wt\ff-sim` | `s1-geometry` |
| F2 | `C:\bs\bs-projects\wt\ff-render` | `f2-fabric` |
| F6 | `C:\bs\bs-projects\wt\ff-ui` | `f6-library` |

S1, F1 and F5 started before the gate decision because none of them depends on the fluid method. S2 and later simulation parts, and F3, wait for P2.

## Decided by the owner

- The app shows abstract objects only, in every style.
- A toon style is added as part F8, after the realistic rendering. Its settings enter the contracts when F8 starts, so the running parts are not disturbed.
- The interface style of F5 is approved. Later parts continue it.
- No laptop speed test. The Medium budget on a laptop stays an estimate, and automatic quality scaling has to cover the difference.
