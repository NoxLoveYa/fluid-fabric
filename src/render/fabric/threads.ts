// Loose threads: each one is a smooth curve through the eight points that the simulation gives, as a ribbon that turns
// to the camera and is lit like a round thread.
//
// A thread is LOOSE_THREAD_SEGMENTS pieces in a row in the buffers, and one instance is one piece. A curve needs the
// points on both sides of its piece as well, so every piece also reads its neighbours. The simulation decides that an
// instance has one quad, so the same pieces are drawn several times, each time another strip of them.

import {
  BufferAttribute, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, MeshPhysicalNodeMaterial, type Node, type StorageInstancedBufferAttribute,
} from 'three/webgpu';
import {
  asin, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, cross, dot, float, fwidth, instanceIndex, int, length, max, min, mix, mx_cell_noise_float,
  normalize, output, positionGeometry, positionWorld, screenSize, select, sin, smoothstep, sqrt, storage, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { LOOSE_THREAD_SEGMENTS as PIECES } from '../../contracts/quality';
import type { FabricType } from '../../contracts/settings';
import type { SegmentOutputs } from '../../contracts/simulation';
import type { Openness } from '../scene/object';
import { TEXTILES, type FabricLook } from './look';

type Float = Node<'float'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;

/** Strips of one piece. */
const STRIPS = 5;
/** Yarn that comes out of a weave stays wavy: how far, as a share of a piece and at most, and how far a stiff cord does. */
const WAVE = { share: 0.5, most: 0.0065, cord: 0.22 } as const;
/** Pieces over which the wave comes in, so that a thread starts where it is rooted. */
const WAVE_IN = 2.5;
/** What is left of the width at the free end. */
const TAPER = 0.84;

/** What a piece needs from the ones beside it. */
export interface Neighbours {
  /** The point before the piece, and the opacity of the piece before. */
  readonly before: Vec4;
  /** The point after the piece, and the radius at the far end of the piece. */
  readonly after: Vec4;
}

export interface LooseThreads {
  /** The first strip, with the others as its children. */
  readonly mesh: Mesh<InstancedBufferGeometry>;
  readonly neighbours: Neighbours;
  /** Before every frame. */
  update(): void;
}

export function createLooseThreads(threads: SegmentOutputs): LooseThreads {
  const { a, b, drawArgs } = threads;
  const own = drawArgs ? null : { before: vectors(threads.maxCount), after: vectors(threads.maxCount) };
  const strips = Array.from({ length: STRIPS }, (_, strip) => {
    const geometry = new InstancedBufferGeometry();
    const [from, to] = [strip / STRIPS, (strip + 1) / STRIPS];
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, from, 0, 1, from, 0, 1, to, 0, -1, to, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute('endA', a);
    geometry.setAttribute('endB', b);
    if (own) for (const [name, buffer] of Object.entries(own)) geometry.setAttribute(name, buffer);
    if (drawArgs) geometry.setIndirect(drawArgs);
    return new Mesh(geometry);
  });
  const [mesh, ...others] = strips as [Mesh<InstancedBufferGeometry>, ...Mesh<InstancedBufferGeometry>[]];
  mesh.add(...others);
  return {
    mesh,
    neighbours: own ? { before: attribute('before', 'vec4'), after: attribute('after', 'vec4') } : stored(threads),
    update() {
      if (!own) return;
      const { count } = threads;
      for (const strip of strips) strip.geometry.instanceCount = count;
      mesh.visible = count > 0;
      for (let i = 0; i < count; i++) {
        const [previous, next] = [i % PIECES === 0 ? i : i - 1, (i + 1) % PIECES === 0 ? i : i + 1];
        own.before.setXYZW(i, a.getX(previous), a.getY(previous), a.getZ(previous), b.getW(previous));
        own.after.setXYZW(i, b.getX(next), b.getY(next), b.getZ(next), a.getW(next));
      }
      own.before.needsUpdate = own.after.needsUpdate = true;
    },
  };
}

function vectors(count: number): InstancedBufferAttribute {
  const result = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  result.setUsage(DynamicDrawUsage);
  return result;
}

/** The same from the buffers of the simulation, which only the GPU knows. */
function stored({ a, b }: SegmentOutputs): Neighbours {
  const reader = (buffer: SegmentOutputs['a']) => {
    const all = storage(buffer as StorageInstancedBufferAttribute, 'vec4').toReadOnly();
    return (index: Node<'int'>) => all.element(index) as unknown as Vec4;
  };
  const [starts, ends] = [reader(a), reader(b)];
  const at = int(instanceIndex);
  const inThread = at.mod(int(PIECES));
  const previous = select(inThread.equal(0), at, at.sub(1));
  const next = select(inThread.equal(PIECES - 1), at, at.add(1));
  return {
    before: vec4(starts(previous).xyz, ends(previous).w),
    after: vec4(ends(next).xyz, starts(next).w),
  };
}

/** Where a strip of a thread lies, and how much of a pixel it covers. */
export function ribbon(look: FabricLook, type: FabricType, { before, after }: Neighbours) {
  const [a, b] = [attribute('endA', 'vec4'), attribute('endB', 'vec4')];
  const piece = float(int(instanceIndex).mod(int(PIECES))).toVar();
  const seed = mx_cell_noise_float(vec2(float(int(instanceIndex).div(int(PIECES))), 7.5)).mul(20).toVar();
  const t = positionGeometry.y;
  /** Pieces from the root. */
  const along = piece.add(t).toVar();
  const [first, last] = [piece.lessThan(0.5), piece.greaterThan(PIECES - 1.5)];
  // Beyond its ends a thread goes straight on.
  const p1 = a.xyz;
  const p2 = b.xyz;
  const p0 = select(first, p1.mul(2).sub(p2), before.xyz).toVar();
  const p3 = select(last, p2.mul(2).sub(p1), after.xyz).toVar();
  const span = length(p2.sub(p1)).toVar();

  // Catmull and Rom: through all points, and with the same direction on both sides of each.
  const [c1, c2, c3] = [
    p2.sub(p0).mul(0.5).toVar(), p0.sub(p1.mul(2.5)).add(p2.mul(2)).sub(p3.mul(0.5)).toVar(), p1.sub(p2).mul(1.5).add(p3.sub(p0).mul(0.5)).toVar(),
  ];
  const curve = p1.add(c1.mul(t)).add(c2.mul(t.mul(t))).add(c3.mul(t.mul(t).mul(t)));
  const slope = c1.add(c2.mul(t.mul(2))).add(c3.mul(t.mul(t).mul(3)));

  // The wave belongs to the thread and not to its place, so that a thread that swings keeps its shape.
  const net = type === 'fishnet';
  const size = mix(length(p1.sub(p0)).add(span), length(p3.sub(p2)).add(span), t).mul(0.5 * (net ? WAVE.cord : WAVE.share)).min(WAVE.most);
  const wave = (at: Float) => {
    const phase = at.mul(net ? 0.8 : 1.25).add(seed);
    return vec3(sin(phase), sin(phase.mul(1.3).add(seed)).mul(0.7), cos(phase.mul(0.8).add(seed.mul(1.7)))).mul(size).mul(smoothstep(0, WAVE_IN, at));
  };
  const centre = curve.add(wave(along)).toVar();
  const direction = slope.add(wave(along.add(0.05)).sub(wave(along.sub(0.05))).mul(10)).toVar();
  const axis = direction.div(max(length(direction), 1e-7)).toVar();
  const toEye = cameraPosition.sub(centre).toVar();
  const side = normalize(cross(axis, toEye).add(1e-7)).toVar();

  /** Size of one pixel at the thread. */
  const pixel = length(toEye).mul(2).div(cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y.mul(screenSize.y));
  // The end of a net's cord is as thick as the cord.
  const given = mix(a.w, select(last, a.w, after.w), t).mul(0.9);
  const radius = (net ? look.thickness.div(look.steepness).mul(look.netSize).mul(mix(1, TAPER, along.div(PIECES))).mul(given.sign()) : given).toVar();
  const drawn = max(radius, pixel.mul(0.9)).toVar();
  const x = varying(positionGeometry.x);
  const share = varying(radius.div(drawn).mul(mix(select(first, b.w, before.w), b.w, t)));
  // Both ends are half balls: 0 up to one radius before the free end and 1 there, and below zero at the root.
  const [toRoot, toEnd] = [varying(along.mul(span).div(drawn)), varying(float(PIECES).sub(along).mul(span).div(drawn))];
  const cap = max(toEnd.oneMinus(), 0).sub(max(toRoot.oneMinus(), 0)).clamp(-1, 1).toVar();
  const edge = length(vec2(x, cap)).toVar();
  return {
    position: centre.add(side.mul(positionGeometry.x.mul(drawn))), axis, side, x, cap, radius: varying(radius),
    /** Way from the root. */
    way: varying(along.mul(span)),
    cover: smoothstep(1, min(fwidth(edge), 1).oneMinus(), edge).mul(share).toVar(),
  };
}

export function threadMaterial(look: FabricLook, type: FabricType, neighbours: Neighbours, openness: Openness): MeshPhysicalNodeMaterial {
  const material = new MeshPhysicalNodeMaterial({ side: DoubleSide, transparent: true, premultipliedAlpha: true, forceSinglePass: true });
  material.name = 'loose-thread';
  material.userData.cloth = true;
  const shape = ribbon(look, type, neighbours);
  material.positionNode = shape.position;
  const [axis, side] = [normalize(varying(shape.axis)).toVar(), normalize(varying(shape.side)).toVar()];
  const front = cross(axis, side);
  const toward = front.mul(dot(front, cameraPosition.sub(positionWorld)).sign()).toVar();
  const textile = TEXTILES[type];
  const { x, cap } = shape;
  const round: Vec3 = side.mul(x).add(axis.mul(cap)).add(toward.mul(sqrt(max(x.mul(x).add(cap.mul(cap)).oneMinus(), 0))));
  // The yarns of the cord turn around each other as they do in the weave.
  const rate = type === 'fishnet' ? look.twists.div(look.netSize.mul(Math.SQRT1_2)) : max(shape.radius, 1e-5).mul(8).reciprocal();
  const turned = shape.way.mul(rate).mul(2 * Math.PI).toVar();
  const turn = turned.add(asin(x.clamp(-0.98, 0.98)).mul(2.1)).toVar();
  const seen = smoothstep(2.8, 0.75, fwidth(turned)).mul(textile.fibre).toVar();
  const normal = normalize(round.add(axis.mul(sin(turn)).mul(seen.mul(0.42))));
  const shade = mix(1, cos(turn).mul(0.5).add(0.5).mul(0.6).add(0.4), seen).toVar();
  const open = openness.diffuse(positionWorld, toward).toVar();
  material.colorNode = vec4(look.color.mul(shade), 1);
  material.roughnessNode = mix(textile.roughness[0], textile.roughness[1], look.sheen);
  material.normalNode = normalize(cameraViewMatrix.transformDirection(normal));
  material.aoNode = open.mul(shade);
  material.specularIntensityNode = open.mul(0.7).add(0.3).mul(textile.specular);
  material.outputNode = vec4(output.rgb.mul(shape.cover), shape.cover);
  return material;
}
