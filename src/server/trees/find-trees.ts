/**
 * Single trees out of a height map: the top of a crown is higher than what is
 * around it, and a taller tree is wider. A tree on its own is as wide as it was
 * measured; in a closed wood the crowns share the ground between them.
 */

import { TILE_DOTS, type Heights } from "./height-map";

/** Lower than this is a hedge, a car or a mistake. */
const LOWEST_METRES = 3;
/** Room around a square so a crown on its edge is found whole, and once. */
export const TREE_MARGIN = 14;
export const MOST_TREES = 4_000;

export interface FoundTree { /** 0 to 1 across the square. */ readonly x: number; readonly y: number; readonly height: number; readonly radius: number }

/** How wide a broadleaf crown of this height usually is, from the middle out. */
const usualRadius = (height: number): number => 1.1 + 0.19 * height;

export function findTrees({ metres, width, height, left, top }: Heights, metresPerDot: number): readonly FoundTree[] {
  // Whole metres make flat tops: a light blur gives every crown one summit.
  const smooth = new Float32Array(width * height);
  for (let row = 1; row < height - 1; row += 1) {
    for (let column = 1; column < width - 1; column += 1) {
      let sum = 0;
      for (let y = -1; y <= 1; y += 1) for (let x = -1; x <= 1; x += 1) sum += metres[(row + y) * width + column + x]! * (2 - Math.abs(x)) * (2 - Math.abs(y));
      smooth[row * width + column] = sum / 16;
    }
  }
  const wooded: number[] = [];
  for (let at = 0; at < smooth.length; at += 1) if (smooth[at]! >= LOWEST_METRES) wooded.push(at);
  wooded.sort((a, b) => smooth[b]! - smooth[a]! || a - b);
  const taken = new Uint8Array(width * height);
  const trees: FoundTree[] = [];
  const stand = (at: number, widest: number): void => {
    if (taken[at] === 1) return;
    const [column, row] = [at % width, Math.floor(at / width)];
    const tall = smooth[at]!;
    const radius = Math.max(1.4, Math.min(usualRadius(tall) * widest, crownEdge(smooth, width, height, column, row, tall) * metresPerDot));
    // The skirt of a crown is not a row of small trees.
    const reach = Math.ceil((Math.max(radius, usualRadius(tall) * 1.3) + 1.8) / metresPerDot);
    for (let y = Math.max(0, row - reach); y <= Math.min(height - 1, row + reach); y += 1) {
      for (let x = Math.max(0, column - reach); x <= Math.min(width - 1, column + reach); x += 1) {
        if ((x - column) ** 2 + (y - row) ** 2 <= reach * reach) taken[y * width + x] = 1;
      }
    }
    const [x, y] = [(column - left + 0.5) / TILE_DOTS, (row - top + 0.5) / TILE_DOTS];
    // Where the file ends, a crown standing over its edge would be found from both sides.
    if ((left === 0 && column < 2) || (top === 0 && row < 2) || (left + TILE_DOTS === width && column > width - 3) || (top + TILE_DOTS === height && row > height - 3)) return;
    if (x >= 0 && x < 1 && y >= 0 && y < 1) trees.push({ x, y, height: tall, radius });
  };
  // Every summit is a tree; the ground still wooded between them belongs to trees whose tops the map ran together.
  for (const at of wooded) if (isSummit(smooth, width, height, at)) stand(at, 1.7);
  for (const at of wooded) if (smooth[at]! >= LOWEST_METRES + 1) stand(at, 1);
  return trees.slice(0, MOST_TREES);
}

function isSummit(smooth: Float32Array, width: number, height: number, at: number): boolean {
  const [column, row] = [at % width, Math.floor(at / width)];
  for (let y = Math.max(0, row - 2); y <= Math.min(height - 1, row + 2); y += 1) {
    for (let x = Math.max(0, column - 2); x <= Math.min(width - 1, column + 2); x += 1) if (smooth[y * width + x]! > smooth[at]!) return false;
  }
  return true;
}

/** Dots from the top to where the crown ends, the middle of eight ways out. */
function crownEdge(smooth: Float32Array, width: number, height: number, column: number, row: number, tall: number): number {
  const ways = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;
  const out = ways.map(([dx, dy]) => {
    const step = Math.hypot(dx, dy);
    let far = 1;
    for (; far < 14; far += 1) {
      const [x, y] = [column + dx * far, row + dy * far];
      if (x < 0 || y < 0 || x >= width || y >= height || smooth[y * width + x]! < tall * 0.35) break;
    }
    return far * step;
  }).sort((a, b) => a - b);
  return (out[3]! + out[4]!) / 2;
}

/** Six bytes a tree: across, down (0 to 65,535), height (a fifth of a metre), radius (a twentieth). */
export function packTrees(trees: readonly FoundTree[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(trees.length * 6);
  const view = new DataView(bytes.buffer);
  trees.forEach(({ x, y, height, radius }, at) => {
    view.setUint16(at * 6, Math.floor(x * 65_536), true);
    view.setUint16(at * 6 + 2, Math.floor(y * 65_536), true);
    view.setUint8(at * 6 + 4, Math.min(255, Math.round(height * 5)));
    view.setUint8(at * 6 + 5, Math.min(255, Math.round(radius * 20)));
  });
  return bytes;
}
