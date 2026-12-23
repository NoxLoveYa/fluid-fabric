# Fluid on Fabric

A toy in the browser: pour ink, water, glue or jelly over stretchy, tearable fabric on abstract objects, then pull it, cut it and soak it.

## What is needed

- Node 22.12 or newer.
- A browser with WebGPU. Without it the app uses WebGL2, with a smaller simulation on the CPU.

## Start

```sh
npm install
npm run dev
```

For the built app, `npm run build` writes `dist/`, which `npm run preview` serves. It can be hosted in any folder of a site.

## Checks

```sh
npx playwright install chromium   # once, before the first browser test
npm run typecheck
npm run test                      # unit tests
npm run build
npm run e2e -- app.spec           # browser tests of one file; without a name, all of them
npm run perf -- s8                # timing checks, only with nothing else using the graphics card
```

## Docs

- [Architecture](docs/ARCHITECTURE.md): the decisions.
- [Contracts](docs/CONTRACTS.md): the interfaces between the parts.
- [Work plan](docs/WORKPLAN.md): parts, file ownership and checks.
