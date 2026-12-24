// three ships the meshopt simplifier without types. Only what this app calls is declared.

declare module 'three/addons/libs/meshopt_simplifier.module.js' {
  export const MeshoptSimplifier: {
    readonly ready: Promise<void>;
    generatePositionRemap(positions: Float32Array, stride: number): Uint32Array;
    simplify(indices: Uint32Array, positions: Float32Array, stride: number, targetIndexCount: number, targetError: number): [Uint32Array, number];
    simplifySloppy(
      indices: Uint32Array, positions: Float32Array, stride: number, locked: Uint8Array | null, targetIndexCount: number, targetError: number,
    ): [Uint32Array, number];
  };
}
