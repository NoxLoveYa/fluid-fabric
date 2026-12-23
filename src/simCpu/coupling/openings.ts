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

  /**
   * Distance to the nearest thread edge at a place of the fabric, from 0 to 1 around and along; negative on a thread.
   * The strains are those of the cell.
   */
  clearance(u: number, v: number, strainU: number, strainV: number): number {
    const x = u * this.around * WEAVE_TILE_SIZE - 0.5;
    const y = v * this.along * WEAVE_TILE_SIZE - 0.5;
    return openingClearance(
      this.texel(x, y, 0), this.texel(x, y, 3), this.type, this.netSize,
      threadHalfWidth(this.thickness, strainU, strainV), strainU, strainV,
    );
  }

  /** One channel, filtered between the four texels around, from 0 to 1. */
  private texel(x: number, y: number, channel: number): number {
    const { data } = this;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const x0 = i & MASK, x1 = (i + 1) & MASK;
    const y0 = (j & MASK) * WEAVE_TILE_SIZE, y1 = ((j + 1) & MASK) * WEAVE_TILE_SIZE;
    const low = data[(y0 + x0) * 4 + channel]! * (1 - fx) + data[(y0 + x1) * 4 + channel]! * fx;
    const high = data[(y1 + x0) * 4 + channel]! * (1 - fx) + data[(y1 + x1) * 4 + channel]! * fx;
    return (low * (1 - fy) + high * fy) / 255;
  }
}
