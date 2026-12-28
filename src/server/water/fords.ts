/** The crossings on a line, from the list the server carries (`infra/water/build-fords.py`). */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

const SCALE = 100_000;
/** Squares of a hundredth of a degree, about 0.7 mi. */
const CELL = 1_000;
const ROW = 100_000;
/** A crossing this close to the line is on it; the one on the farm lane beside it is not. */
const ON_LINE_METERS = 12;
/** A long straight piece is a straight road, or a track with few points cutting its bends: only the first runs right over it. */
const LONG_PIECE_METERS = 150;
const ON_LONG_PIECE_METERS = 3;
/** A crossing drawn as a point and as a piece of road, or twice in one creek bed. */
const SAME_METERS = 60;

/** The ride goes along the crossing's own road, not past the foot of a lane that has one. */
const SAME_WAY_DEGREES = 35;

export interface FordList {
  readonly places: Int32Array;
  /** Which way each one's road runs, in steps of 2 degrees from north. */
  readonly runs: Uint8Array;
  readonly cells: ReadonlyMap<number, readonly number[]>;
}

const cellOf = (lat: number, lon: number): number => Math.floor(lat / CELL) * ROW + Math.floor(lon / CELL);

export function fordList(places: Int32Array, runs: Uint8Array): FordList {
  const cells = new Map<number, number[]>();
  for (let at = 0; at < places.length; at += 2) {
    const cell = cellOf(places[at]!, places[at + 1]!);
    const had = cells.get(cell);
    if (had === undefined) cells.set(cell, [at]); else had.push(at);
  }
  return { places, runs, cells };
}

const unpacked = (places: string, runs: string): FordList => {
  const bytes = Buffer.from(places, "base64");
  return fordList(Int32Array.from({ length: bytes.length / 4 }, (_, at) => bytes.readInt32LE(at * 4)), Uint8Array.from(Buffer.from(runs, "base64")));
};

let loaded: Promise<FordList> | null = null;
export function loadFords(): Promise<FordList> {
  loaded ??= import("./fords.data.json").then(({ default: { places, runs } }) => unpacked(places, runs)).catch((error: unknown) => { loaded = null; throw error; });
  return loaded;
}

/** Rails at a sharp angle and steel decks, from `infra/water/build-grip.py`. */
export interface GripLists { readonly rails: FordList; readonly decks: FordList }
let grip: Promise<GripLists> | null = null;
export function loadGrip(): Promise<GripLists> {
  grip ??= import("./grip.data.json").then(({ default: { rails, decks } }) => ({ rails: unpacked(rails.places, rails.runs), decks: unpacked(decks.places, decks.runs) }))
    .catch((error: unknown) => { grip = null; throw error; });
  return grip;
}

export interface Crossing { readonly alongMeters: number; readonly coordinate: Coordinate }

export function crossingsOn(line: readonly Coordinate[], { places, runs, cells }: FordList): readonly Crossing[] {
  const best = new Map<number, { off: number; along: number }>();
  let along = 0;
  for (let index = 1; index < line.length; index += 1) {
    const [from, to] = [line[index - 1]!, line[index]!];
    const length = haversine(from, to);
    const across = 111_320 * Math.cos((from.lat * Math.PI) / 180);
    const [dx, dy] = [(to.lon - from.lon) * across, (to.lat - from.lat) * 111_320];
    const way = (Math.atan2(dx, dy) * 180) / Math.PI;
    // The squares of the segment's own box, a road's width wider.
    const pad = 20;
    const [south, north] = [Math.min(from.lat, to.lat) * SCALE - pad, Math.max(from.lat, to.lat) * SCALE + pad];
    const [west, east] = [Math.min(from.lon, to.lon) * SCALE - pad, Math.max(from.lon, to.lon) * SCALE + pad];
    for (let row = Math.floor(south / CELL); row <= Math.floor(north / CELL); row += 1) {
      for (let column = Math.floor(west / CELL); column <= Math.floor(east / CELL); column += 1) {
        for (const at of cells.get(row * ROW + column) ?? []) {
          const turned = Math.abs(way - runs[at / 2]! * 2 + 360) % 180;
          if (Math.min(turned, 180 - turned) > SAME_WAY_DEGREES) continue;
          const [px, py] = [(places[at + 1]! / SCALE - from.lon) * across, (places[at]! / SCALE - from.lat) * 111_320];
          const square = dx * dx + dy * dy;
          const share = square === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / square));
          const off = Math.hypot(px - dx * share, py - dy * share);
          // Ridden twice, it is told where it comes first.
          const had = best.get(at);
          if (off <= (length > LONG_PIECE_METERS ? ON_LONG_PIECE_METERS : ON_LINE_METERS) && (had === undefined || (off < had.off && along + length * share - had.along < SAME_METERS))) best.set(at, { off, along: along + length * share });
        }
      }
    }
    along += length;
  }
  const found = [...best].map(([at, { along: alongMeters }]) => ({ alongMeters, coordinate: { lat: places[at]! / SCALE, lon: places[at + 1]! / SCALE } })).sort((a, b) => a.alongMeters - b.alongMeters);
  return found.filter((crossing, nth) => nth === 0 || crossing.alongMeters - found[nth - 1]!.alongMeters > SAME_METERS);
}
