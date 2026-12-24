# Fluid Fabric

A toy in the browser: pour ink, water, glue or jelly over stretchy, tearable fabric on abstract objects, then pull it, cut it and soak it.

[Try it in your browser](https://noxloveya.github.io/fluid-fabric/)

![Six pictures from the app: a dragon in black fishnet with violet ink, crystals in blue sheer mesh, a koi in orange nylon, a seashell in white lace with glue, a teapot in fishnet, and a star in red latex](docs/pictures/objects.jpg)

## What you can do

- Pour four fluids: ink, water, glue and jelly.
- Put the fabric on one of five kinds: nylon, fishnet, lace, knit and latex.
- Choose one of eleven objects: knot, sphere, vase, balloon dog, statue, dragon, koi, crystals, seashell, teapot and star. Or import your own model in GLB, glTF, OBJ, STL, PLY or FBX, up to 150 MB. The file stays in the browser.
- Use the tools to pull, poke, cut, blow, wipe and tilt (which way is down).
- Switch between realistic and toon styles. Pick a preset, randomise the look, or save your own.
- Copy a share link to the look, save a picture, or record a video.

## Notes

- It runs best in a browser with WebGPU.
- Without WebGPU a simpler version runs, with a smaller simulation on the CPU.
- Tested in Chromium on Windows. Not yet tested on phones, Firefox or Safari.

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
- [Simulation](docs/SIMULATION.md): the fluid, fabric and coupling methods.
- [Data layouts](docs/DATA-LAYOUTS.md): the buffers that the simulation parts share.
- [Work plan](docs/WORKPLAN.md): parts, file ownership and checks.
- [Status](docs/STATUS.md): what is done, what was measured and what is still open.

## Licence

GPL-3.0, see [LICENSE](LICENSE). You may use, change and share it; if you publish a changed version, publish its source under the same licence.

It uses [three.js](https://github.com/mrdoob/three.js) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (both MIT), and for compressed models Draco (Apache-2.0) and meshoptimizer (MIT), see [third-party.txt](public/third-party.txt). The typeface is [Mona Sans](https://github.com/github/mona-sans) (SIL Open Font License, [text](src/ui/fonts/OFL.txt)).
