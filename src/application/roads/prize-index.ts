/**
 * The prize index: how much of what a Curvy or Dirt loop is out to collect
 * lies in each small map cell, counted from the routing graph itself.
 *
 * It is built offline from the same GraphHopper graph the planner routes on
 * (`infra/graphhopper/moto/prize-index`), so it counts exactly what the
 * scorecard and the route summary count:
 *
 * - dirt metres are roads with a mapped dirt surface only; an unknown surface
 *   is never counted as dirt;
 * - bend metres are the engine's own `og_curve` share on roads that can earn
 *   bends (busy roads cannot);
 * - busy metres are motorway, trunk and primary roads and their links.
 *
 * The index only chooses which way a loop heads before the engine is asked.
 * It never says a road is open, legal or rideable: GraphHopper answers the
 * route and the planner measures the returned line as it always has.
 */

import type { Coordinate } from "@/domain/ride/types";

/** Cell size in degrees: about 1.1 km north-south and 1.1 km east-west in Pennsylvania. */
export const PRIZE_CELL_LAT_DEGREES = 0.01;
export const PRIZE_CELL_LON_DEGREES = 0.013;

/** What a loop is out to collect; `mixed` is bends first, with dirt where it lies on the way. */
export type PrizeKind = "dirt" | "curvy" | "mixed";

export interface PrizeCell {
  /** Every routable road in the cell. */
  readonly roadMeters: number;
  /** Roads with a mapped dirt surface (gravel, compacted, dirt, ground, unpaved). */
  readonly dirtMeters: number;
  /** Bend metres the engine's `og_curve` field earns on roads that can earn them. */
  readonly bendMeters: number;
  /** Motorway, trunk and primary roads, links included. */
  readonly busyMeters: number;
  /**
   * Roads of the graph's connected network (`og_through`): the only roads a
   * prize loop's engine points can land on beyond its start.
   */
  readonly throughMeters: number;
  /** The middle of the cell's longest mapped dirt road on the connected network. */
  readonly dirtAnchor?: Coordinate;
  /** The middle of the cell's bendiest quiet road on the connected network. */
  readonly curvyAnchor?: Coordinate;
}

export interface PrizeIndexAvailability {
  readonly available: boolean;
  readonly path: string;
  readonly cellCount: number;
  readonly reason?: string;
}

export interface PrizeIndexPort {
  /** The cell at row `i` (latitude) and column `j` (longitude), when it has roads. */
  readonly cellAt: (i: number, j: number) => PrizeCell | undefined;
  readonly availability: () => PrizeIndexAvailability;
}

export function prizeCellOf(point: Coordinate): readonly [number, number] {
  return [Math.floor(point.lat / PRIZE_CELL_LAT_DEGREES), Math.floor(point.lon / PRIZE_CELL_LON_DEGREES)];
}

/** One number per cell: rows and columns stay far inside the safe-integer range. */
export function prizeCellKey(i: number, j: number): number {
  return (i + 100_000) * 1_000_000 + (j + 100_000);
}

/** The columns of a prize index file, in order (`prize-index-v1`). */
export const PRIZE_INDEX_COLUMNS = [
  "i", "j", "roadM", "dirtM", "roughDirtM", "bendM", "busyM", "throughM", "streetThroughM",
  "dLat", "dLon", "dBrg", "dLen", "cLat", "cLon", "cBrg", "cCurve", "cStreet",
] as const;

function anchorAt(lat: string | undefined, lon: string | undefined): Coordinate | undefined {
  if (lat === undefined || lon === undefined || lat === "" || lon === "") return undefined;
  const point = { lat: Number(lat), lon: Number(lon) };
  return Number.isFinite(point.lat) && Number.isFinite(point.lon) ? point : undefined;
}

/**
 * Reads a prize index file: one tab-separated line per cell under a header
 * line naming `PRIZE_INDEX_COLUMNS`. Lines starting with `#` are notes. A file
 * whose header does not match is refused whole, so a changed format can never
 * be read with the wrong columns.
 */
export function parsePrizeIndex(text: string): { readonly ok: true; readonly cells: ReadonlyMap<number, PrizeCell> } | { readonly ok: false; readonly reason: string } {
  const cells = new Map<number, PrizeCell>();
  let headerSeen = false;
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const fields = line.split("\t");
    if (!headerSeen) {
      if (fields.join("\t").trimEnd() !== PRIZE_INDEX_COLUMNS.join("\t")) return { ok: false, reason: "unknown-columns" };
      headerSeen = true;
      continue;
    }
    const number = (at: number): number => {
      const value = Number(fields[at] ?? "");
      return Number.isFinite(value) ? value : 0;
    };
    const i = Number(fields[0]);
    const j = Number(fields[1]);
    if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) continue;
    const dirtAnchor = anchorAt(fields[9], fields[10]);
    const curvyAnchor = anchorAt(fields[13], fields[14]);
    cells.set(prizeCellKey(i, j), {
      roadMeters: number(2),
      dirtMeters: number(3),
      bendMeters: number(5),
      busyMeters: number(6),
      throughMeters: number(7),
      ...(dirtAnchor === undefined ? {} : { dirtAnchor }),
      ...(curvyAnchor === undefined ? {} : { curvyAnchor }),
    });
  }
  if (!headerSeen) return { ok: false, reason: "no-header" };
  return { ok: true, cells };
}

/** A prize index held in memory (tests, and the file adapter once read). */
export function prizeIndexFromCells(cells: ReadonlyMap<number, PrizeCell>, path = "memory"): PrizeIndexPort {
  return {
    cellAt: (i, j) => cells.get(prizeCellKey(i, j)),
    availability: () => ({ available: cells.size > 0, path, cellCount: cells.size, ...(cells.size > 0 ? {} : { reason: "empty" }) }),
  };
}
