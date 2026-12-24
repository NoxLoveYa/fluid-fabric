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

## Licence

GPL-3.0, see [LICENSE](LICENSE). You may use, change and share it; if you publish a changed version, publish its source under the same licence.

It uses [three.js](https://github.com/mrdoob/three.js) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (both MIT), and for compressed models Draco (Apache-2.0) and meshoptimizer (MIT), see [third-party.txt](public/third-party.txt). The typeface is [Mona Sans](https://github.com/github/mona-sans) (SIL Open Font License, [text](src/ui/fonts/OFL.txt)).
