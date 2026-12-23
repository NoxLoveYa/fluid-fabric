// Builds every kernel and records the passes of one substep in the order of ARCHITECTURE.md section 1.

import { compileModule, dispatch, KernelFactory, type Kernel } from '../gpu/kernel';
import type { PassTimer } from '../gpu/timing';
import common from '../wgsl/common.wgsl?raw';
import contactCode from '../wgsl/contact.wgsl?raw';
import fabricCode from '../wgsl/fabric.wgsl?raw';
import fluidCode from '../wgsl/fluid.wgsl?raw';
import outputCode from '../wgsl/output.wgsl?raw';
import springCode from '../wgsl/springs.wgsl?raw';
import scanCode from '../wgsl/scan.wgsl?raw';
import { FABRIC_CELLS, PARTICLE_CELLS, type SimBuffers } from './buffers';
import type { SimParams } from './params';

export interface Textures {
  readonly sdf: GPUTexture;
  readonly tile: GPUTexture;
}

export interface StepWork {
  readonly slots: number;
  readonly emitted: number;
}

export async function createPasses(device: GPUDevice, buffers: SimBuffers, textures: Textures, params: SimParams, vertices: number) {
  const [fabricModule, fluidModule, contactModule, scanModule, springModule, outputModule] = await Promise.all([
    compileModule(device, 'fabric', common + fabricCode),
    compileModule(device, 'fluid', common + fluidCode),
    compileModule(device, 'contact', common + contactCode),
    compileModule(device, 'scan', scanCode),
    compileModule(device, 'springs', common + springCode),
    compileModule(device, 'output', common + outputCode),
  ]);
  const factory = new KernelFactory(device);
  const b = buffers;
  const sim = { buffer: b.sim };
  const sdfView = textures.sdf.createView();
  const tileView = textures.tile.createView();
  const clampSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const repeatSampler = device.createSampler({
    magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat',
  });

  const passUniform = (family: number, colour: number, firstInner: number) => {
    const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, new Uint32Array([family, colour, firstInner, 0]));
    return { buffer };
  };

  const scanKernels = async (data: GPUBuffer, sums: GPUBuffer, cells: number) => {
    const d = { buffer: data };
    const s = { buffer: sums };
    return {
      blocks: await factory.create(scanModule, 'scanBlocks', { 0: d, 1: s }),
      sums: await factory.create(scanModule, 'scanSums', { 1: s }),
      add: await factory.create(scanModule, 'addSums', { 0: d, 1: s }),
      cells,
    };
  };
  type Scan = Awaited<ReturnType<typeof scanKernels>>;
  const scan = (pass: GPUComputePassEncoder, kernels: Scan) => {
    dispatch(pass, kernels.blocks, kernels.cells / 256);
    dispatch(pass, kernels.sums, Math.ceil(kernels.cells / 65536));
    dispatch(pass, kernels.add, kernels.cells / 256);
  };

  const particleScan = await scanKernels(b.particleCells, b.particleSums, PARTICLE_CELLS);
  const fabricScan = await scanKernels(b.fabricCells, b.fabricSums, FABRIC_CELLS);

  const fabric = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(fabricModule, entry, bindings);
  const position = { buffer: b.position };
  const previous = { buffer: b.previous };
  const normals = { buffer: b.normals };
  const solve: Kernel[] = [];
  for (let family = 0; family < 6; family++) {
    for (let colour = 0; colour < 2; colour++) {
      solve.push(await fabric('solve', {
        0: sim, 2: position, 5: { buffer: b.rest }, 9: passUniform(family, colour, 0),
      }));
    }
  }
  const collide = await fabric('collide', { 0: sim, 2: position, 3: previous, 10: sdfView, 11: clampSampler });
  const computeNormals = await fabric('computeNormals', { 0: sim, 2: position, 6: normals });
  const hashCount = await fabric('hashCount', { 0: sim, 2: position, 12: { buffer: b.fabricCells } });
  const hashScatter = await fabric('hashScatter', {
    0: sim, 2: position, 12: { buffer: b.fabricCells }, 13: { buffer: b.fabricSorted },
  });

  const slotPosition = { buffer: b.slotPosition };
  const slotVelocity = { buffer: b.slotVelocity };
  const slotNearest = { buffer: b.slotNearest };
  const cells = { buffer: b.particleCells };
  const predicted = { buffer: b.predicted };
  const start = { buffer: b.start };
  const sortedSlot = { buffer: b.sortedSlot };
  const neighbours = { buffer: b.neighbours };
  const lambda = { buffer: b.lambda };
  const delta = { buffer: b.delta };
  const sortedVelocity = { buffer: b.sortedVelocity };
  const contact = { buffer: b.contact };
  const stats = { buffer: b.stats };
  const springs = { buffer: b.springs };
  const slotSorted = { buffer: b.slotSorted };
  const fabricEnd = { buffer: b.fabricCells };
  const fabricSorted = { buffer: b.fabricSorted };

  // Kernels that read the Step uniform, which differs for every substep of a frame.
  const substeps = await Promise.all(b.steps.map(async (buffer) => {
    const step = { buffer };
    const fluid = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(fluidModule, entry, bindings);
    const inner = (first: number) => fabric('integrate', {
      0: sim, 1: step, 2: position, 3: previous, 4: { buffer: b.anchor },
      7: { buffer: b.impulse }, 8: stats, 9: passUniform(0, 0, first),
    });
    return {
      integrateFirst: await inner(1),
      integrate: await inner(0),
      emit: await fluid('emit', { 0: sim, 1: step, 2: slotPosition, 3: slotVelocity, 4: slotNearest, 15: springs }),
      predict: await fluid('predict', { 0: sim, 1: step, 2: slotPosition, 3: slotVelocity, 14: stats }),
      count: await fluid('countParticles', { 0: sim, 1: step, 2: slotPosition, 3: slotVelocity, 5: cells }),
      scatter: await fluid('scatter', {
        0: sim, 1: step, 2: slotPosition, 3: slotVelocity, 4: slotNearest, 5: cells, 7: predicted, 8: start, 9: sortedSlot, 16: slotSorted,
      }),
    };
  }));

  const findNeighbours = await factory.create(fluidModule, 'findNeighbours', { 0: sim, 6: cells, 7: predicted, 10: neighbours });
  const computeLambda = await factory.create(fluidModule, 'computeLambda', {
    0: sim, 6: cells, 7: predicted, 10: neighbours, 11: lambda,
  });
  const computeDelta = await factory.create(fluidModule, 'computeDelta', {
    0: sim, 6: cells, 7: predicted, 10: neighbours, 11: lambda, 12: delta,
  });
  const finalize = await factory.create(fluidModule, 'finalize', {
    0: sim, 2: slotPosition, 3: slotVelocity, 4: slotNearest, 6: cells, 7: predicted, 9: sortedSlot,
    10: neighbours, 13: sortedVelocity,
  });

  const updateSprings = await factory.create(springModule, 'updateSprings', {
    0: sim, 2: springs, 3: predicted, 4: sortedSlot, 5: slotSorted, 6: neighbours, 7: cells,
  });
  const solveSprings = await factory.create(springModule, 'solveSprings', {
    0: sim, 2: springs, 3: predicted, 4: sortedSlot, 5: slotSorted, 7: cells, 8: delta,
  });
  const computeAxes = await factory.create(outputModule, 'computeAxes', {
    0: sim, 2: predicted, 3: sortedSlot, 4: neighbours, 5: cells, 6: { buffer: b.axes },
  });

  const assignSide = await factory.create(contactModule, 'assignSide', {
    0: sim, 2: position, 4: normals, 7: fabricEnd, 8: fabricSorted, 9: cells, 10: predicted, 11: start, 13: contact,
  });
  const findContact = await factory.create(contactModule, 'findContact', {
    0: sim, 2: position, 9: cells, 10: predicted, 13: contact,
  });
  const applyContact = await factory.create(contactModule, 'applyContact', {
    0: sim, 2: position, 4: normals, 5: { buffer: b.rest }, 6: { buffer: b.impulse }, 9: cells, 10: predicted,
    12: delta, 13: contact, 15: sdfView, 16: clampSampler, 17: tileView, 18: repeatSampler,
  });
  const computeVelocity = await factory.create(contactModule, 'computeVelocity', {
    0: sim, 2: position, 3: previous, 4: normals, 9: cells, 10: predicted, 11: start, 13: contact,
    14: sortedVelocity, 15: sdfView, 16: clampSampler,
  });

  const vertexGroups = Math.ceil(vertices / 64);

  return {
    normalsOnce(encoder: GPUCommandEncoder): void {
      const pass = encoder.beginComputePass();
      dispatch(pass, computeNormals, vertexGroups);
      pass.end();
    },

    /** Ellipsoid axes for drawing, from the neighbour lists of the last substep. */
    outputs(encoder: GPUCommandEncoder, timer: PassTimer, slots: number): void {
      if (slots === 0) return;
      const pass = timer.begin(encoder, 'output');
      dispatch(pass, computeAxes, Math.ceil(slots / 64));
      pass.end();
    },

    substep(encoder: GPUCommandEncoder, timer: PassTimer, index: number, work: StepWork): void {
      const step = substeps[index]!;
      const slotGroups = Math.ceil(work.slots / 64);
      const run = (label: string, record: (pass: GPUComputePassEncoder) => void) => {
        const pass = timer.begin(encoder, label);
        record(pass);
        pass.end();
      };

      if (work.emitted > 0) run('fluid', (pass) => dispatch(pass, step.emit, Math.ceil(work.emitted / 64)));
      if (work.slots > 0) {
        encoder.clearBuffer(b.fabricCells);
        encoder.clearBuffer(b.particleCells);
        run('coupling', (pass) => {
          dispatch(pass, hashCount, vertexGroups);
          scan(pass, fabricScan);
          dispatch(pass, hashScatter, vertexGroups);
        });
        run('fluid', (pass) => {
          dispatch(pass, step.predict, slotGroups);
          dispatch(pass, step.count, slotGroups);
          scan(pass, particleScan);
          dispatch(pass, step.scatter, slotGroups);
        });
        run('coupling', (pass) => dispatch(pass, assignSide, slotGroups));
        run('fluid', (pass) => dispatch(pass, findNeighbours, slotGroups));
        if (params.springs) run('springs', (pass) => dispatch(pass, updateSprings, slotGroups));
      }
      run('fabric', (pass) => {
        for (let inner = 0; inner < params.iterations; inner++) {
          dispatch(pass, inner === 0 ? step.integrateFirst : step.integrate, vertexGroups);
          for (const kernel of solve) dispatch(pass, kernel, vertexGroups);
          dispatch(pass, collide, vertexGroups);
        }
        dispatch(pass, computeNormals, vertexGroups);
      });
      if (work.slots === 0) return;
      run('coupling', (pass) => dispatch(pass, findContact, slotGroups));
      for (let iteration = 0; iteration < params.densityIterations; iteration++) {
        run('fluid', (pass) => {
          dispatch(pass, computeLambda, slotGroups);
          dispatch(pass, computeDelta, slotGroups);
        });
        if (params.springSolve) run('springs', (pass) => dispatch(pass, solveSprings, slotGroups));
        run('coupling', (pass) => dispatch(pass, applyContact, slotGroups));
      }
      run('coupling', (pass) => dispatch(pass, computeVelocity, slotGroups));
      run('fluid', (pass) => dispatch(pass, finalize, slotGroups));
    },
  };
}
