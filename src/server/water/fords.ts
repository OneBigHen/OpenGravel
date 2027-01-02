/** The crossings on a line, from the list the server carries (`infra/water/build-fords.py`). */

import type { LaneApproach } from "@/application/water/lanes";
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
/** The lanes painted before junctions, from `infra/roads/build-turn-lanes.py`. `runs` is the way traffic drives, all the way round. */
export interface LaneList { readonly ends: FordList; readonly lanesOf: (nth: number) => string }
let lanes: Promise<LaneList> | null = null;
export function loadLanes(): Promise<LaneList> {
  lanes ??= import("./lanes.data.json").then(({ default: { places, runs, kinds, patterns } }) => {
    const rows = Buffer.from(kinds, "base64");
    return { ends: unpacked(places, runs), lanesOf: (nth: number) => patterns[rows.readUInt16LE(nth * 2)]! };
  }).catch((error: unknown) => { lanes = null; throw error; });
  return lanes;
}
/** The way the line comes to a point is read over this much of it. */
const COMING_METERS = 25;
/** Which way the ride drives over the last stretch before `along`, in degrees from north; `null` at its very start. */
function comingTo(line: readonly Coordinate[], ends: readonly number[], along: number): number | null {
  let to = ends.findIndex((end) => end >= along - 0.5);
  if (to < 1) to = to < 0 ? line.length - 1 : 1;
  let from = to - 1;
  while (from > 0 && along - ends[from]! < COMING_METERS) from -= 1;
  const spot = (meters: number, at: number): readonly [number, number] => {
    const [a, b] = [line[at]!, line[at + 1]!];
    const long = ends[at + 1]! - ends[at]!;
    const share = long === 0 ? 0 : Math.min(1, Math.max(0, (meters - ends[at]!) / long));
    return [a.lon + (b.lon - a.lon) * share, a.lat + (b.lat - a.lat) * share];
  };
  const [[west, south], [east, north]] = [spot(along - COMING_METERS, from), spot(along, to - 1)];
  const [dx, dy] = [(east - west) * Math.cos((north * Math.PI) / 180), north - south];
  return dx === 0 && dy === 0 ? null : ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/** The marked stretches the line is ridden along, in riding order; each time it is ridden, for a loop can come by twice. */
export function lanesOn(line: readonly Coordinate[], { ends, lanesOf }: LaneList): readonly LaneApproach[] {
  const gone = [0];
  for (let at = 1; at < line.length; at += 1) gone.push(gone[at - 1]! + haversine(line[at - 1]!, line[at]!));
  // Turning onto a street, the ride leaves the junction just as that street's own traffic comes to it: those marks are not its own.
  const comesAlong = (at: number, along: number): boolean => {
    const coming = comingTo(line, gone, along);
    if (coming === null) return false;
    const turned = (coming - ends.runs[at / 2]! * 2 + 720) % 360;
    return Math.min(turned, 360 - turned) <= SAME_WAY_DEGREES;
  };
  return [...passesOn(line, ends, (turned) => Math.min(turned, 360 - turned) <= SAME_WAY_DEGREES)]
    .flatMap(([at, passes]) => passes.filter(({ along }) => comesAlong(at, along)).map(({ along }) => ({ atMeters: Math.round(along), lanes: lanesOf(at / 2) })))
    .sort((a, b) => a.atMeters - b.atMeters);
}

export function loadGrip(): Promise<GripLists> {
  grip ??= import("./grip.data.json").then(({ default: { rails, decks } }) => ({ rails: unpacked(rails.places, rails.runs), decks: unpacked(decks.places, decks.runs) }))
    .catch((error: unknown) => { grip = null; throw error; });
  return grip;
}

export interface Crossing { readonly alongMeters: number; readonly coordinate: Coordinate }

/** Every time the line runs over one of the list's places the way its road runs: which one, and how far along. */
export function passesOn(line: readonly Coordinate[], { places, runs, cells }: FordList, sameWay: (turned: number) => boolean): ReadonlyMap<number, readonly { readonly along: number }[]> {
  const found = new Map<number, { off: number; along: number }[]>();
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
          if (!sameWay((way - runs[at / 2]! * 2 + 720) % 360)) continue;
          const [px, py] = [(places[at + 1]! / SCALE - from.lon) * across, (places[at]! / SCALE - from.lat) * 111_320];
          const square = dx * dx + dy * dy;
          const share = square === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / square));
          const off = Math.hypot(px - dx * share, py - dy * share);
          if (off > (length > LONG_PIECE_METERS ? ON_LONG_PIECE_METERS : ON_LINE_METERS)) continue;
          const pass = { off, along: along + length * share };
          const had = found.get(at);
          const last = had?.at(-1);
          if (had === undefined || last === undefined) found.set(at, [pass]);
          else if (pass.along - last.along >= SAME_METERS) had.push(pass);
          else if (off < last.off) had[had.length - 1] = pass;
        }
      }
    }
    along += length;
  }
  return found;
}

export function crossingsOn(line: readonly Coordinate[], list: FordList): readonly Crossing[] {
  const { places } = list;
  // Ridden twice, one is told where it comes first.
  const passes = passesOn(line, list, (turned) => Math.min(turned % 180, 180 - (turned % 180)) <= SAME_WAY_DEGREES);
  const found = [...passes].map(([at, [first]]) => ({ alongMeters: first!.along, coordinate: { lat: places[at]! / SCALE, lon: places[at + 1]! / SCALE } })).sort((a, b) => a.alongMeters - b.alongMeters);
  return found.filter((crossing, nth) => nth === 0 || crossing.alongMeters - found[nth - 1]!.alongMeters > SAME_METERS);
}
