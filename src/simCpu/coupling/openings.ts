// How open the weave is at a place of the fabric: the tile that the renderer draws, read as contact.wgsl reads it.

import { FABRIC_TYPES, type FabricType } from '../../contracts/settings';
import { openingClearance, threadHalfWidth, WEAVE_TILE_SIZE } from '../../contracts/weave';
import { buildWeaveTile } from '../../geometry/weaveTile';

const MASK = WEAVE_TILE_SIZE - 1;

export class Openings {
  private readonly tiles = new Map<FabricType, Uint8Array>();
  private type: FabricType = FABRIC_TYPES[0];
  private data!: Uint8Array;
  private around = 1;
  private along = 1;
  private netSize = 0;
  private thickness = 0;

  plan(type: FabricType, repeats: readonly [number, number], netSize: number, thickness: number): void {
    let tile = this.tiles.get(type);
    if (!tile) this.tiles.set(type, tile = buildWeaveTile(type).data);
    this.type = type;
    this.data = tile;
    [this.around, this.along] = repeats;
    this.netSize = netSize;
    this.thickness = thickness;
  }

  /** Half the width of a thread in a cell of this stretch (contracts/weave.ts). */
  halfWidth(strainU: number, strainV: number): number {
    return threadHalfWidth(this.thickness, strainU, strainV);
  }

  /**
   * Distance to the nearest thread edge at a place of the fabric, from 0 to 1 around and along; negative on a thread.
   * The half width and the strains are those of the cell.
   */
  clearance(u: number, v: number, halfWidth: number, strainU: number, strainV: number): number {
    const x = u * this.around * WEAVE_TILE_SIZE - 0.5;
    const y = v * this.along * WEAVE_TILE_SIZE - 0.5;
    const { data } = this;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const x0 = i & MASK, x1 = (i + 1) & MASK;
    const y0 = (j & MASK) * WEAVE_TILE_SIZE, y1 = ((j + 1) & MASK) * WEAVE_TILE_SIZE;
    const a = (y0 + x0) * 4, b = (y0 + x1) * 4, c = (y1 + x0) * 4, d = (y1 + x1) * 4;
    // Channels R and A of the tile, filtered between the four texels around.
    const lowR = data[a]! * (1 - fx) + data[b]! * fx, highR = data[c]! * (1 - fx) + data[d]! * fx;
    const lowA = data[a + 3]! * (1 - fx) + data[b + 3]! * fx, highA = data[c + 3]! * (1 - fx) + data[d + 3]! * fx;
    return openingClearance(
      (lowR * (1 - fy) + highR * fy) / 255, (lowA * (1 - fy) + highA * fy) / 255, this.type, this.netSize,
      halfWidth, strainU, strainV,
    );
  }
}
