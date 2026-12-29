/**
 * Writes one layer of points as a Mapbox Vector Tile, the format the map already
 * reads its own places in. Points and text only, which is all a name needs.
 * https://github.com/mapbox/vector-tile-spec/tree/master/2.1
 */
export const TILE_EXTENT = 4096;

export interface TilePoint {
  readonly id: number;
  /** Within the tile, 0 to {@link TILE_EXTENT}. */
  readonly x: number;
  readonly y: number;
  readonly properties: Readonly<Record<string, string | number>>;
}

function varint(out: number[], value: number): void {
  let rest = value;
  while (rest > 127) { out.push((rest % 128) + 128); rest = Math.floor(rest / 128); }
  out.push(rest);
}
/** A field that holds bytes: text, packed numbers or another message. */
function bytes(out: number[], field: number, content: Iterable<number> & { readonly length: number }): void {
  varint(out, field * 8 + 2);
  varint(out, content.length);
  for (const byte of content) out.push(byte);
}
function whole(out: number[], field: number, value: number): void {
  varint(out, field * 8);
  varint(out, value);
}
const zigzag = (value: number): number => (value < 0 ? -value * 2 - 1 : value * 2);
const text = new TextEncoder();

export function pointTile(layer: string, points: readonly TilePoint[]): Uint8Array<ArrayBuffer> {
  if (points.length === 0) return new Uint8Array();
  const [keys, values] = [new Map<string, number>(), new Map<string | number, number>()];
  const placeIn = <T>(list: Map<T, number>, item: T): number => {
    const at = list.get(item) ?? list.size;
    list.set(item, at);
    return at;
  };
  const body: number[] = [];
  bytes(body, 1, text.encode(layer));
  for (const point of points) {
    const feature: number[] = [];
    whole(feature, 1, point.id);
    const tags: number[] = [];
    for (const [key, value] of Object.entries(point.properties)) { varint(tags, placeIn(keys, key)); varint(tags, placeIn(values, value)); }
    bytes(feature, 2, tags);
    whole(feature, 3, 1);
    const geometry: number[] = [];
    // One "move to", then where to.
    for (const part of [9, zigzag(point.x), zigzag(point.y)]) varint(geometry, part);
    bytes(feature, 4, geometry);
    bytes(body, 2, feature);
  }
  for (const key of keys.keys()) bytes(body, 3, text.encode(key));
  for (const value of values.keys()) {
    const entry: number[] = [];
    if (typeof value === "string") bytes(entry, 1, text.encode(value));
    else whole(entry, 5, value);
    bytes(body, 4, entry);
  }
  whole(body, 5, TILE_EXTENT);
  whole(body, 15, 2);
  const tile: number[] = [];
  bytes(tile, 3, body);
  return Uint8Array.from(tile);
}
