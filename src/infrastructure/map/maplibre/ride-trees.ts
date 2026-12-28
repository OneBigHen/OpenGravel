/**
 * Where the trees beside a ride stand. They are read from the U.S. Geological
 * Survey's aerial photo (public domain, taken with the leaves on), so a hedgerow,
 * a wood's edge and the oak in a yard are where they are on the ground, and a
 * field, a road and a river stay open. Pure, so the rule is tested without a map.
 */

import type { Coordinate } from "@/domain/ride/types";

export const TREE_PHOTO_TILES = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}";
/** One photo tile: about 470 m across in Virginia. */
export const TREE_ZOOM = 16;
/** The photo is read in squares of two dots, under 4 m each. */
const CELLS = 128;
/** One tree at most in a square this many cells wide: crowns of a closed wood just touch. */
const SPACING = 2;
/** Room on both sides of the road being ridden. */
const ROUTE_CLEAR_METERS = 9;
const EARTH_METERS = 40_075_016.686;

export interface Canopy {
  /** 1 where a cell is tree crown. */
  readonly tree: Uint8Array;
  /** How bright the crown is in the photo, 0 to 1. */
  readonly light: Float32Array;
}

/** Tree crowns are dark, green and rough; grass is brighter and smooth, water and asphalt are not green. */
export function canopyOf(rgba: Uint8ClampedArray, size: number): Canopy {
  const step = Math.floor(size / CELLS);
  const seen = new Uint8Array(CELLS * CELLS);
  const light = new Float32Array(CELLS * CELLS);
  for (let row = 0; row < CELLS; row += 1) {
    for (let column = 0; column < CELLS; column += 1) {
      let [red, green, blue, least, most] = [0, 0, 0, 255, 0];
      for (let y = 0; y < step; y += 1) {
        for (let x = 0; x < step; x += 1) {
          const at = ((row * step + y) * size + column * step + x) * 4;
          const [r, g, b] = [rgba[at]!, rgba[at + 1]!, rgba[at + 2]!];
          red += r; green += g; blue += b;
          const dot = 0.3 * r + 0.59 * g + 0.11 * b;
          least = Math.min(least, dot); most = Math.max(most, dot);
        }
      }
      const dots = step * step;
      red /= dots; green /= dots; blue /= dots;
      const luma = 0.3 * red + 0.59 * green + 0.11 * blue;
      const cell = row * CELLS + column;
      light[cell] = Math.min(1, luma / 120);
      seen[cell] = luma < 112 && green - (red + blue) / 2 > 3 && blue <= green + 2 && most - least > 9 ? 1 : 0;
    }
  }
  // A crown has company: a lone dark cell is a shadow, and a gap inside a wood is its shade.
  const tree = new Uint8Array(CELLS * CELLS);
  for (let row = 0; row < CELLS; row += 1) {
    for (let column = 0; column < CELLS; column += 1) {
      let near = 0;
      for (let y = Math.max(0, row - 1); y <= Math.min(CELLS - 1, row + 1); y += 1) for (let x = Math.max(0, column - 1); x <= Math.min(CELLS - 1, column + 1); x += 1) near += seen[y * CELLS + x]!;
      tree[row * CELLS + column] = near >= 4 ? 1 : 0;
    }
  }
  return { tree, light };
}

/** One tree: where in its tile (0 to 1), how big in metres, how pointed (1 is a conifer), how light, and its own turn. */
export interface Tree { readonly x: number; readonly y: number; readonly height: number; readonly radius: number; readonly point: number; readonly light: number; readonly turn: number }
export interface TreeTile { readonly x: number; readonly y: number }

export const metersPerTile = ({ y }: TreeTile): number => {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** TREE_ZOOM)));
  return (EARTH_METERS * Math.cos(lat)) / 2 ** TREE_ZOOM;
};

export function tileSpot({ lon, lat }: Coordinate): { readonly x: number; readonly y: number } {
  const scale = 2 ** TREE_ZOOM;
  return { x: ((lon + 180) / 360) * scale, y: ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * scale };
}

/** The same number for the same spot every time: a tree does not move when the rider comes back. */
function chance(a: number, b: number, c: number): number {
  let hash = Math.imul(a, 374_761_393) ^ Math.imul(b, 668_265_263) ^ Math.imul(c, 2_147_483_647);
  hash = Math.imul(hash ^ (hash >>> 13), 1_274_126_177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
}

/** The trees of one tile, none of them on the road being ridden. */
export function plantTile(tile: TreeTile, canopy: Canopy, routes: readonly (readonly Coordinate[])[]): readonly Tree[] {
  const meters = metersPerTile(tile);
  const margin = 30 / meters;
  const near = routes.flatMap((route) => roadIn(tile, route, margin));
  const trees: Tree[] = [];
  const across = CELLS / SPACING;
  for (let row = 0; row < across; row += 1) {
    for (let column = 0; column < across; column += 1) {
      const [gx, gy] = [tile.x * across + column, tile.y * across + row];
      const x = (column + 0.15 + 0.7 * chance(gx, gy, 1)) / across;
      const y = (row + 0.15 + 0.7 * chance(gx, gy, 2)) / across;
      const cell = Math.floor(y * CELLS) * CELLS + Math.floor(x * CELLS);
      if (canopy.tree[cell] !== 1) continue;
      const size = chance(gx, gy, 3);
      const conifer = chance(gx, gy, 4) < 0.16;
      const radius = conifer ? 2.4 + size * 1.4 : 3.6 + size * 2.4;
      const clear = (radius + ROUTE_CLEAR_METERS) / meters;
      if (near.some(([a, b]) => awayFrom(x, y, a, b) < clear)) continue;
      trees.push({ x, y, radius, height: conifer ? 13 + size * 8 : 9 + size * 8, point: conifer ? 1 : 0, light: canopy.light[cell]!, turn: chance(gx, gy, 5) });
    }
  }
  return trees;
}

type Spot = readonly [number, number];
function roadIn(tile: TreeTile, route: readonly Coordinate[], margin: number): readonly (readonly [Spot, Spot])[] {
  const spots = route.map((point): Spot => { const { x, y } = tileSpot(point); return [x - tile.x, y - tile.y]; });
  const outside = (a: number, b: number): boolean => (a < -margin && b < -margin) || (a > 1 + margin && b > 1 + margin);
  return spots.slice(1).flatMap((to, at) => {
    const from = spots[at]!;
    return outside(from[0], to[0]) || outside(from[1], to[1]) ? [] : [[from, to] as const];
  });
}

function awayFrom(x: number, y: number, [ax, ay]: Spot, [bx, by]: Spot): number {
  const [dx, dy] = [bx - ax, by - ay];
  const long = dx * dx + dy * dy;
  const share = long === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / long));
  return Math.hypot(x - ax - dx * share, y - ay - dy * share);
}
