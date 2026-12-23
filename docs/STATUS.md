# Status

Paused by the owner on 2026-12-23. Nothing is running.

## Done

- Plan: [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRACTS.md](CONTRACTS.md), [WORKPLAN.md](WORKPLAN.md).
- P1, merged to `main`. All its gates pass; the values are in `proto/results.json`. The G7 limit on fluid removed at the sides was lowered from 5% to 3% after the last run, which measured 1.7% and 1.8%. The spec has not been run again since.

## Next

P2 and C0 were started and stopped before either produced finished work. Start both again from their sections in WORKPLAN.md; they can run at the same time.

| Part | Worktree | Branch | State |
|---|---|---|---|
| P2 | `C:\bs\bs-projects\wt\ff-p1` | `p2-springs` | One unfinished probe, `tests/perf/zz-probe.spec.ts`. Read it, then keep or delete it. |
| C0 | `C:\bs\bs-projects\wt\ff-app` | `c0-shell` | No changes yet |

Both branches start at `7baea2e`, so bring them up to `main` first.

## Extra tasks for P2, found in P1

- Neighbour lists hit their cap of 48 in 12.6% (High) and 4.9% (Medium) of cases in the G1 pile. The cause is unknown, and springs depend on these lists.
- Contact and density corrections push particles to about 3.7 units/s, past the 1.8 clamp. Limit that so drags fling less fluid.
- The falling stream is separate clumps. It has to become a continuous rope.
- Medium has about 0.55 ms left for springs and the rest of P2.
- The comment above the 3% limit in `tests/perf/p1.spec.ts` still says "Not a gate limit". It is one now.

## Open question for the owner

Is there a mid-range laptop for the speed test after P2? Without one, laptop performance stays an assumption.
