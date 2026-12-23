// Objects that the S4 checks upload.

type Box = readonly (readonly [number, number, number])[];

const boxes = (list: readonly Box[]) => {
  const vertices: string[] = [];
  const faces: string[] = [];
  list.forEach(([low, high], n) => {
    for (let i = 0; i < 8; i++) vertices.push(`v ${[0, 1, 2].map((k) => (i & (1 << k) ? high![k] : low![k])).join(' ')}`);
    for (const face of ['1 3 4 2', '5 6 8 7', '1 2 6 5', '3 7 8 4', '1 5 7 3', '2 4 8 6']) {
      faces.push(`f ${face.split(' ').map((i) => Number(i) + 8 * n).join(' ')}`);
    }
  });
  return [...vertices, ...faces].join('\n');
};

/**
 * The frame of a long box, without walls: the sleeve spans flat from bar to bar over the hollow, a stretched span with
 * air under it.
 */
export const FRAME = {
  name: 'frame.obj',
  bytes: [...new TextEncoder().encode(boxes([
    [[-0.6, -0.25, -0.45], [-0.52, 0.25, 0.45]],
    [[0.52, -0.25, -0.45], [0.6, 0.25, 0.45]],
    ...[-0.25, 0.19].flatMap((y) => [-0.45, 0.39].map((z) => (
      [[-0.56, y, z], [0.56, y + 0.06, z + 0.06]] as Box
    ))),
    // A shelf well under the span: the pour looks for the object below the pointer to place its nozzle.
    [[-0.56, 0.1, -0.4], [0.56, 0.13, 0.4]],
  ]))],
};
