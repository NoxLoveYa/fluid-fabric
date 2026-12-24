import { expect, it } from 'vitest';
import { ACCEPT, AssetFiles, checkFile, describeFileProblem, kindOf } from '../../../src/app/assets';
import { durationPatch } from '../../../src/app/export';
import { ObjectLoadError, UPLOAD_FORMATS, UPLOAD_MAX_BYTES } from '../../../src/contracts/geometry';

const file = (name: string, type = '', size = 100) => ({ name, type, size });

it('knows models by their name and pictures by their type', () => {
  expect(kindOf(file('Vase.GLB'))).toBe('model');
  expect(kindOf(file('vase.obj', 'text/plain'))).toBe('model');
  for (const format of UPLOAD_FORMATS) {
    expect(kindOf(file(`vase.${format}`)), format).toBe('model');
    expect(ACCEPT.model.split(',')).toContain(`.${format}`);
  }
  expect(kindOf(file('glb'))).toBeNull();
  expect(kindOf(file('photo', 'image/webp'))).toBe('image');
  // An SVG can hold scripts and links, and has no size of its own.
  expect(kindOf(file('drawing.svg', 'image/svg+xml'))).toBeNull();
});

it('turns down files that do not fit before it reads them', () => {
  expect(() => checkFile('objectModel', file('a.glb'))).not.toThrow();
  expect(() => checkFile('backgroundImage', file('a.png', 'image/png', UPLOAD_MAX_BYTES))).not.toThrow();
  expect(() => checkFile('objectModel', file('a.png', 'image/png'))).toThrow('Use GLB, GLTF, OBJ, STL, PLY or FBX.');
  expect(() => checkFile('fabricDecal', file('a.glb'))).toThrow('Use PNG, JPEG');
  expect(() => checkFile('objectModel', file('a.glb', '', 0))).toThrow('empty');
  expect(() => checkFile('objectModel', file('a.glb', '', UPLOAD_MAX_BYTES + 1))).toThrow('This file has 151 MB. The limit is 150 MB.');
});

it('says what to do about a model of an old kind, with too much detail or with other files', () => {
  expect(describeFileProblem(new ObjectLoadError('unsupported-format', 'x'))).toContain('FBX file has to be version 7.0 or newer');
  expect(describeFileProblem(new ObjectLoadError('too-many-triangles', 'x'))).toContain('Simplify it to 500,000 or fewer');
  expect(describeFileProblem(new ObjectLoadError('parse-failed', 'x'))).toContain('one GLB file with everything inside');
});

// ---------- the length of a video ----------

const INFO = [0x15, 0x49, 0xa9, 0x66];
const scale = [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40];

it('writes the length into the Info element, whatever width its size has', () => {
  for (const size of [[0x80 | scale.length], [0x01, 0, 0, 0, 0, 0, 0, scale.length]]) {
    const head = Uint8Array.from([1, 2, 3, ...INFO, ...size, ...scale, 9, 9]);
    const patch = durationPatch(head, 3200)!;
    expect([patch.start, patch.end]).toEqual([3, 3 + 4 + size.length + scale.length]);
    expect([...patch.bytes.slice(0, 8)]).toEqual([...INFO, 0x10, 0, 0, scale.length + 11]);
    expect([...patch.bytes.slice(8, 8 + scale.length)]).toEqual(scale);
    expect([...patch.bytes.slice(-11, -8)]).toEqual([0x44, 0x89, 0x88]);
    expect(new DataView(patch.bytes.buffer).getFloat64(patch.bytes.length - 8)).toBe(3200);
  }
});

it('leaves a video alone that has a length already, or that it does not understand', () => {
  const known = [0x44, 0x89, 0x84, 0, 0, 0, 0];
  expect(durationPatch(Uint8Array.from([...INFO, 0x80 | known.length, ...known]), 1)).toBeNull();
  expect(durationPatch(Uint8Array.from([1, 2, 3, 4]), 1)).toBeNull();
  expect(durationPatch(Uint8Array.from([...INFO, 0xff, 1]), 1)).toBeNull();
  expect(durationPatch(Uint8Array.from([...INFO, 0x84, 0, 0, 0, 0]), 1)).toBeNull();
});

it('forgets the placement of a model that is removed', async () => {
  const files = new AssetFiles();
  await files.put('objectModel', new File(['x'], 'a.obj'), { turns: ['x'], axis: 'y' });
  expect(files.placement).toBeDefined();
  await files.remove('objectModel');
  expect(files.placement).toBeUndefined();
});
