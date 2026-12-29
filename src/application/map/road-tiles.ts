/**
 * Which road tiles are ours (docs/own-map.md step 3).
 *
 * Our tiles are built for the router's box only, with the same schema and zoom
 * levels as OpenFreeMap, so the map takes ours where a tile lies wholly inside
 * and theirs everywhere else. A tile that sticks out of the box would be half
 * empty, so it is theirs.
 */

export interface TileBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

/** What `infra/maps/regions/riding-area.env` builds. */
export const ROADS_BOX: TileBox = { west: -80.73, south: 38.2, east: -70.55, north: 42.94 };

export function tileInside(box: TileBox, z: number, x: number, y: number): boolean {
  const n = 2 ** z;
  const lon = (at: number): number => (at / n) * 360 - 180;
  const lat = (at: number): number => (Math.atan(Math.sinh(Math.PI * (1 - (2 * at) / n))) * 180) / Math.PI;
  return lon(x) >= box.west && lon(x + 1) <= box.east && lat(y + 1) >= box.south && lat(y) <= box.north;
}

/** A road build's name, as it appears in the address and as the file on disk. */
export const isRoadTileVersion = (value: string): boolean => /^[\w-]{1,32}$/.test(value);

/** OpenFreeMap names each weekly build like this; nothing else is followed there. */
export const isOpenFreeMapVersion = (value: string): boolean => /^\d{8}_\d{6}_pt$/.test(value);

export const openFreeMapTile = (version: string, z: number, x: number, y: number): string =>
  `https://tiles.openfreemap.org/planet/${version}/${z}/${x}/${y}.pbf`;

const OPENFREEMAP_ROAD_TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/(\d{8}_\d{6}_pt)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.pbf$/;

/**
 * The address to ask instead of an OpenFreeMap road tile, or the address
 * unchanged. `ours` is our own route with its version. Theirs goes along, so
 * our server can send the phone there when it cannot answer.
 */
export function ownRoadTileUrl(url: string, ours: string): string {
  const match = OPENFREEMAP_ROAD_TILE.exec(url);
  if (match === null) return url;
  const [z, x, y] = [Number(match[2]), Number(match[3]), Number(match[4])];
  return tileInside(ROADS_BOX, z, x, y) ? `${ours}/${z}/${x}/${y}?else=${match[1]}` : url;
}
