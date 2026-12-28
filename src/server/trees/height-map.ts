/**
 * Reads one square of the canopy height map (Meta and the World Resources
 * Institute, CC BY 4.0): how tall the trees are, on about a metre of ground. The
 * map is some hundred thousand big files on a public shelf; each keeps its rows
 * apart, so the rows of one square are one small read.
 */

import { promisify } from "node:util";
import { inflate } from "node:zlib";

const SHELF = "https://s3.amazonaws.com/dataforgood-fb-data/forests/v1/alsgedi_global_v6_float/chm";
/** One file is one web-map square of this zoom, this many dots a side. */
const FILE_ZOOM = 9;
const FILE_SIZE = 65_536;
export const TREE_TILE_ZOOM = 16;
/** Dots a side of one zoom 16 square. */
export const TILE_DOTS = 512;
const HEADER_BYTES = 2_048;
/** Rows are packed; a run far over what a wood needs is a broken file. */
const MOST_BYTES = 40_000_000;

const unpack = promisify(inflate);
type Reach = (url: string, init: RequestInit) => Promise<Response>;

export function fileOf(x: number, y: number): string {
  const [column, row] = [x >> (TREE_TILE_ZOOM - FILE_ZOOM), y >> (TREE_TILE_ZOOM - FILE_ZOOM)];
  return Array.from({ length: FILE_ZOOM }, (_, at) => {
    const bit = FILE_ZOOM - 1 - at;
    return ((column >> bit) & 1) + 2 * ((row >> bit) & 1);
  }).join("");
}

interface Shelf { readonly offsets: number; readonly counts: number }

/** Where the file keeps the list of its rows; `null` when it is not packed the way this reads. */
export function readHeader(bytes: Buffer): Shelf | null {
  if (bytes.length < 24 || bytes.toString("latin1", 0, 2) !== "II" || bytes.readUInt16LE(2) !== 43) return null;
  const start = Number(bytes.readBigUInt64LE(8));
  if (start + 8 > bytes.length) return null;
  const tags = new Map<number, number>();
  const count = Number(bytes.readBigUInt64LE(start));
  for (let at = 0; at < count && start + 8 + (at + 1) * 20 <= bytes.length; at += 1) {
    const entry = start + 8 + at * 20;
    tags.set(bytes.readUInt16LE(entry), Number(bytes.readBigUInt64LE(entry + 12)));
  }
  const [offsets, counts] = [tags.get(273), tags.get(279)];
  const packed = (tags.get(259)! & 0xffff) === 8 && (tags.get(278)! & 0xffff) === 1 && (tags.get(317)! & 0xffff) === 2 && (tags.get(258)! & 0xffff) === 8;
  return packed && offsets !== undefined && counts !== undefined && tags.get(256) === FILE_SIZE ? { offsets, counts } : null;
}

async function bytesOf(reach: Reach, url: string, from: number, length: number, signal: AbortSignal): Promise<Buffer | null> {
  const response = await reach(url, { headers: { range: `bytes=${from}-${from + length - 1}` }, signal });
  if (response.status === 404) return null;
  if (response.status !== 206) throw new Error(`the height map answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export interface Heights { readonly metres: Uint8Array; readonly width: number; readonly height: number; /** Dots before the square's own first column and row. */ readonly left: number; readonly top: number }

/** The packed rows of one row of squares: a file is a hundred squares wide, so the next squares east and west are in it too. */
interface Band { readonly packed: Buffer; /** Where each row starts and ends in `packed`. */ readonly rows: readonly (readonly [number, number])[]; readonly top: number }
const BANDS_KEPT = 8;
const bands = new Map<string, Promise<Band | null>>();

async function readBand(file: string, squareRow: number, margin: number, signal: AbortSignal, reach: Reach): Promise<Band | null> {
  const url = `${SHELF}/${file}.tif`;
  const header = await bytesOf(reach, url, 0, HEADER_BYTES, signal);
  if (header === null) return null;
  const shelf = readHeader(header);
  if (shelf === null) throw new Error("the height map is packed in a way this cannot read");
  const row = squareRow * TILE_DOTS;
  const top = Math.min(margin, row);
  const height = top + TILE_DOTS + Math.min(margin, FILE_SIZE - row - TILE_DOTS);
  const [starts, sizes] = await Promise.all([shelf.offsets, shelf.counts].map((at) => bytesOf(reach, url, at + (row - top) * 8, height * 8, signal)));
  if (!starts || !sizes) return null;
  const at = (list: Buffer, nth: number): number => Number(list.readBigUInt64LE(nth * 8));
  const first = at(starts, 0);
  const rows = Array.from({ length: height }, (_, nth) => [at(starts, nth) - first, at(starts, nth) - first + at(sizes, nth)] as const);
  const length = rows[height - 1]![1];
  if (!(length > 0) || length > MOST_BYTES) throw new Error("the height map's rows are not in one piece");
  const packed = await bytesOf(reach, url, first, length, signal);
  return packed === null ? null : { packed, rows, top };
}

/** The heights of one zoom 16 square with `margin` dots around it (less at a file's edge); `null` where nothing was measured. */
export async function readHeights(x: number, y: number, margin: number, signal: AbortSignal, reach: Reach = fetch): Promise<Heights | null> {
  const file = fileOf(x, y);
  const inFile = 2 ** (TREE_TILE_ZOOM - FILE_ZOOM);
  const key = `${file}/${y % inFile}/${margin}`;
  let asked = bands.get(key);
  if (asked === undefined) {
    asked = readBand(file, y % inFile, margin, signal, reach);
    bands.set(key, asked);
    asked.catch(() => bands.delete(key));
    if (bands.size > BANDS_KEPT) bands.delete(bands.keys().next().value!);
  }
  const band = await asked;
  if (band === null) return null;
  const { packed, rows, top } = band;
  const column = (x % inFile) * TILE_DOTS;
  const left = Math.min(margin, column);
  const width = left + TILE_DOTS + Math.min(margin, FILE_SIZE - column - TILE_DOTS);
  const metres = new Uint8Array(width * rows.length);
  await Promise.all(rows.map(async ([from, to], at) => {
    const line = await unpack(packed.subarray(from, to));
    // A short row would read as bare ground.
    if (line.length !== FILE_SIZE) throw new Error("a row of the height map is not whole");
    // Each dot is kept as its difference from the one before it.
    let value = 0;
    for (let dot = 0; dot < column - left + width; dot += 1) {
      value = (value + line[dot]!) & 0xff;
      if (dot >= column - left) metres[at * width + dot - column + left] = value === 255 ? 0 : value;
    }
  }));
  return { metres, width, height: rows.length, left, top };
}
