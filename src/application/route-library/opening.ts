import type { CatalogEntry } from "@/application/explore/catalog";

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import { hasLine, sortBest, type ViewBounds } from "./client";
import type { IndexRow } from "./types";

/**
 * The map a rider meets before we know where they are: the best library rides
 * across the region we make loops in, a few in every corner instead of thirty
 * on top of each other. Each is a real ride with its own page.
 */

/** Lines run past the edge of the picture, so it reads as a map and not as a cut-out. */
export const OPENING_REGION: ViewBounds = { west: -78.9, south: 38.9, east: -73.7, north: 42.3 };

/** One line on the wire: `polyline5`. `gravel` rides have measured miles off the pavement. */
export interface OpeningRide {
  readonly id: string;
  readonly line: string;
  readonly gravel: boolean;
  /** What its start says on the map: "Gold Mine Road", then "35 mi twisty". */
  readonly name: string;
  readonly miles: number | null;
  readonly kind: string;
}

const MAP_NAME_LENGTH = 24;

/** A ride's name short enough for the map: what comes before its first break or its "to somewhere", else cut at a word. */
export function mapName(name: string): string {
  const whole = name.replace(/\s+/g, " ").trim();
  const before = (from: string, breaks: RegExp, least: number): string => {
    const head = from.split(breaks)[0]!.trim();
    return head.length >= least ? head : from;
  };
  const named = before(whole, /\s+[-\u2013\u2014|]\s+|[:(]|,\s/, 5);
  const said = named === whole ? before(whole, /:/, 5) : named;
  if (said.length <= MAP_NAME_LENGTH) return said;
  const head = before(said, /\s(?:to|from|via|along|and|with|near)\s/i, 8);
  if (head.length <= MAP_NAME_LENGTH) return head;
  const cut = head.slice(0, MAP_NAME_LENGTH + 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\u2013"), cut.lastIndexOf("-"), 12)).replace(/[\s.,:]+$/, "")}\u2026`;
}

/** The label at a ride's start. */
export const openingLabel = ({ name, miles, kind }: Pick<OpeningRide, "name" | "miles" | "kind">): string =>
  `${name}\n${miles === null ? "" : `${Math.round(miles)} mi `}${kind}`;

/** The ground a name covers on a phone that shows an hour's ride each way, with room to breathe. */
const NAME_KM = { wide: 30, high: 13 } as const;
const KM_PER_DEGREE = 111.32;

/**
 * Nearest first, each with the spot on its line for its name: as near the rider
 * as it can stand without covering them or a name before it. At its start a name
 * is often off the screen, while the line beside the rider goes without one.
 */
export function namedNearest<T extends { readonly geometry: readonly Coordinate[] }>(rides: readonly T[], from: Coordinate | null): readonly { readonly ride: T; readonly at: Coordinate | undefined }[] {
  if (from === null) return rides.map((ride) => ({ ride, at: ride.geometry[0] }));
  const wide = KM_PER_DEGREE * Math.cos((from.lat * Math.PI) / 180);
  const apart = (a: Coordinate, b: Coordinate): boolean => Math.abs(a.lon - b.lon) * wide >= NAME_KM.wide || Math.abs(a.lat - b.lat) * KM_PER_DEGREE >= NAME_KM.high;
  const taken: Coordinate[] = [from];
  return rides.map((ride) => ({ ride, near: ride.geometry.map((point) => ({ point, away: haversine(from, point) })).sort((a, b) => a.away - b.away) }))
    .sort((a, b) => (a.near[0]?.away ?? Infinity) - (b.near[0]?.away ?? Infinity))
    .map(({ ride, near }) => {
      const at = near.find(({ point }) => taken.every((spot) => apart(spot, point)))?.point;
      if (at !== undefined) taken.push(at);
      return { ride, at: at ?? ride.geometry[0] };
    });
}

const CELL = { lon: 0.42, lat: 0.32 } as const;
const MILES = { least: 18, most: 150 } as const;

type Box = readonly [west: number, south: number, east: number, north: number];

function inside([west, south, east, north]: Box, region: ViewBounds): boolean {
  return west >= region.west && south >= region.south && east <= region.east && north <= region.north;
}

/** In the order given, one to a patch of country, then a second one where there is room left. */
function spread<T>(items: readonly { readonly item: T; readonly box: Box }[], count: number): readonly T[] {
  const taken = new Map<string, number>();
  const out = new Set<T>();
  for (const allowed of [1, 2]) {
    for (const { item, box: [west, south, east, north] } of items) {
      if (out.size >= count) return [...out];
      const cell = `${Math.floor((west + east) / 2 / CELL.lon)},${Math.floor((south + north) / 2 / CELL.lat)}`;
      if ((taken.get(cell) ?? 0) >= allowed || out.has(item)) continue;
      taken.set(cell, (taken.get(cell) ?? 0) + 1);
      out.add(item);
    }
  }
  return [...out];
}

/** The library's best roads: Great ride or Standout, a day's length, with a line, and a surface somebody recorded, since the line says which it is. */
export function pickOpening(rows: readonly IndexRow[], count = 28, region: ViewBounds = OPENING_REGION): readonly IndexRow[] {
  const fit = rows.filter((row) => row.k === "road" && row.sf !== null && row.q >= 4 && hasLine(row) && row.mi !== null && row.mi >= MILES.least && row.mi <= MILES.most);
  return spread(sortBest(fit).flatMap((item) => (item.bb === null || !inside(item.bb, region) ? [] : [{ item, box: item.bb }])), count);
}

/** Miles measured off the pavement, from the ride's own surface line; 0 when nobody measured. */
function looseMiles(entry: CatalogEntry): number {
  return Number(/([\d.]+)\s*mi\s+(?:gravel|dirt|unpaved)\b/i.exec(entry.surfaceSummary ?? "")?.[1] ?? 0);
}

const TRANSIT_METERS = 40_000;

/** 25 miles nearly as straight as the crow flies is the turnpike there, not the ride. */
export function hasTransit(points: readonly Coordinate[]): boolean {
  const along = [0];
  for (let index = 1; index < points.length; index += 1) along.push(along[index - 1]! + haversine(points[index - 1]!, points[index]!));
  let from = 0;
  return points.some((point, index) => {
    while (along[index]! - along[from + 1]! >= TRANSIT_METERS) from += 1;
    const ridden = along[index]! - along[from]!;
    return ridden >= TRANSIT_METERS && haversine(points[from]!, point) / ridden > 0.96;
  });
}

/** The gravel rides riders shared, the most gravel first. */
export function pickOpeningGravel(entries: readonly CatalogEntry[], count = 14, region: ViewBounds = OPENING_REGION): readonly CatalogEntry[] {
  const fit = entries.filter((entry) => entry.distanceKm !== null && entry.distanceKm / 1.609344 <= MILES.most && looseMiles(entry) >= 5 && entry.geometry.length > 1 && !hasTransit(entry.geometry));
  return spread([...fit].sort((a, b) => looseMiles(b) - looseMiles(a) || a.id.localeCompare(b.id))
    .flatMap((item) => {
      if (item.bounds === null) return [];
      const box: Box = [item.bounds.west, item.bounds.south, item.bounds.east, item.bounds.north];
      return inside(box, region) ? [{ item, box }] : [];
    }), count);
}
