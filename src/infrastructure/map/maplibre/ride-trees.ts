/**
 * Where the trees beside a ride stand: measured from above, tree by tree, by the
 * canopy height map (`/api/ride-trees`), so the oak in a yard, a hedgerow and a
 * wood's edge are where they are on the ground, as tall and as wide. The U.S.
 * Geological Survey's aerial photo (public domain) gives each its own colour, and
 * each house the colour of its roof. Pure, so the rule is tested without a map.
 */

import type { Coordinate } from "@/domain/ride/types";

export const TREE_PHOTO_TILES = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}";
/** One square: about 470 m across in Virginia. */
export const TREE_ZOOM = 16;
/** Room between a crown and the middle of the road being ridden. */
const ROUTE_CLEAR_METERS = 5;
const EARTH_METERS = 40_075_016.686;
/** A tree this much taller than it is wide is a conifer. */
const SLENDER = 4.6;

export type Rgb = readonly [number, number, number];
export interface Photo { readonly rgba: Uint8ClampedArray; readonly size: number }

/** One tree: where in its square (0 to 1), how big in metres, how pointed (1 is a conifer), its own turn, and its colour against a usual green. */
export interface Tree { readonly x: number; readonly y: number; readonly height: number; readonly radius: number; readonly point: number; readonly turn: number; readonly tint: Rgb }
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
function chance(a: number, b: number): number {
  let hash = Math.imul(a, 374_761_393) ^ Math.imul(b, 668_265_263);
  hash = Math.imul(hash ^ (hash >>> 13), 1_274_126_177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
}

/** The photo's colour around a spot of its square (0 to 1), `reach` dots each way. */
export function colourOf({ rgba, size }: Photo, x: number, y: number, reach: number): Rgb {
  const [column, row] = [Math.floor(x * size), Math.floor(y * size)];
  const sum = [0, 0, 0];
  let dots = 0;
  for (let down = Math.max(0, row - reach); down <= Math.min(size - 1, row + reach); down += 1) {
    for (let across = Math.max(0, column - reach); across <= Math.min(size - 1, column + reach); across += 1) {
      const at = (down * size + across) * 4;
      sum[0]! += rgba[at]!; sum[1]! += rgba[at + 1]!; sum[2]! += rgba[at + 2]!;
      dots += 1;
    }
  }
  return dots === 0 ? [0, 0, 0] : [sum[0]! / dots, sum[1]! / dots, sum[2]! / dots];
}

const lumaOf = ([red, green, blue]: Rgb): number => 0.3 * red + 0.59 * green + 0.11 * blue;
/** A usual crown in the photo, as shares of its own brightness. */
const USUAL: Rgb = [0.96, 1.08, 0.76];

/** How this crown differs from a usual green, half as much as the photo says: there is shade and haze in it. A purple maple stays purple; a grey one is only in shadow. */
export function tintOf(colour: Rgb): Rgb {
  const luma = Math.max(12, lumaOf(colour));
  const [red, green, blue] = colour.map((part, at) => (part / luma / USUAL[at]!) ** 0.5) as [number, number, number];
  // Red over green alone is also every brown field and bare wood: a maple is blue over brown too.
  const purple = colour[0] > colour[1] * 1.2 && colour[2] > colour[1] * 0.92;
  const bright = Math.min(1.15, Math.max(0.84, (luma / 70) ** 0.3));
  const within = (value: number, least: number, most: number): number => bright * Math.min(most, Math.max(least, value));
  return purple ? [within(red * 1.12, 0.9, 1.35), within(green * 0.82, 0.6, 1), within(blue, 0.8, 1.2)] : [within(red, 0.88, 1.12), within(green, 0.94, 1.06), within(blue, 0.8, 1.02)];
}

/** The trees `/api/ride-trees` sent (six bytes each, `packTrees`), coloured from the photo where there is one. */
export function readTrees(bytes: ArrayBuffer, photo: Photo | null): readonly Tree[] {
  const view = new DataView(bytes);
  return Array.from({ length: Math.floor(bytes.byteLength / 6) }, (_, nth) => {
    const at = nth * 6;
    const [across, down] = [view.getUint16(at, true), view.getUint16(at + 2, true)];
    const [x, y] = [(across + 0.5) / 65_536, (down + 0.5) / 65_536];
    const [height, radius] = [view.getUint8(at + 4) / 5, view.getUint8(at + 5) / 20];
    return { x, y, height, radius, point: height > 9 && height > radius * SLENDER ? 1 : 0, turn: chance(across, down), tint: photo === null ? [1, 1, 1] as const : tintOf(colourOf(photo, x, y, 1)) };
  });
}

/** Without the trees that would stand on the road being ridden: the map is a metre or two off. */
export function clearOfRoad(tile: TreeTile, trees: readonly Tree[], routes: readonly (readonly Coordinate[])[]): readonly Tree[] {
  const meters = metersPerTile(tile);
  const near = routes.flatMap((route) => roadIn(tile, route, 30 / meters));
  return near.length === 0 ? trees : trees.filter(({ x, y, radius }) => !near.some(([a, b]) => awayFrom(x, y, a, b) < (radius + ROUTE_CLEAR_METERS) / meters));
}

/** A roof as it lies in the photo, as shares of full light; evened out, and never green: that is the tree hanging over it. */
export function roofOf([red, seen, blue]: Rgb): Rgb {
  const green = Math.min(seen, (red + blue) / 2 + 3);
  const luma = Math.max(1, lumaOf([red, green, blue]));
  // Pale and only half as coloured as the photo: a town of saturated brown lids was heavier than the road.
  const level = 0.54 + 0.34 * Math.min(1, luma / 200);
  return [red, green, blue].map((part) => Math.min(1, level * (1 + 0.42 * (part / luma - 1)))) as unknown as Rgb;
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
