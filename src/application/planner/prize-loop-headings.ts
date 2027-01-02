/**
 * Which ways a Curvy, Dirt or mixed loop should head, chosen from the prize index
 * before the engine is asked (no router calls).
 *
 * A round trip is an engine loop that starts off along one bearing. Without a
 * bearing the engine picks one at random from its seed, so the planner used
 * to ask three random directions per lane and hope one ran through good roads
 * (scorecard 2026-12-13: a Loyalsock gravel loop came back with 15 % dirt from
 * a start ringed by forest roads). Here the three engine seeds get the three
 * best directions instead, at the same number of engine calls.
 *
 * The search is a small, bounded orienteering estimate: it tries triangle
 * loops start → A → B → start through "anchor" roads the index marks (a long
 * mapped-dirt road, or the bendiest quiet road of a cell, both on the
 * connected road network), keeps those near the asked length, scores the
 * prize near their straight legs, and returns the bearings toward the middle
 * of the best few that point different ways. It is an estimate of where the
 * prize lies, never a route: the engine still builds and the planner still
 * measures every loop.
 */

import type { Coordinate } from "@/domain/ride/types";
import {
  PRIZE_CELL_LON_DEGREES,
  prizeCellKey,
  prizeCellOf,
  type PrizeCell,
  type PrizeIndexPort,
  type PrizeKind,
} from "@/application/roads/prize-index";

/**
 * Road kilometres a loop covers per minute of riding, as the planner's own
 * bench measured them on the tuning loops (2026-12-13): dirt loops about 37
 * km/h, curvy loops about 48 km/h.
 */
const KM_PER_MINUTE: Readonly<Record<PrizeKind, number>> = { dirt: 0.62, curvy: 0.8, mixed: 0.8 };
/** Road kilometres per straight kilometre between the anchors. */
const CIRCUITY = 1.35;
/** How far a triangle's straight length may be from the target, as a share. */
const LENGTH_TOLERANCE = 0.12;
/** The anchors kept for pairing: the strongest, no two closer than 3 km. */
const MAX_ANCHORS = 90;
const ANCHOR_SPACING_KM = 3;
/** Anchors closer to the start than this are the start, not a direction. */
const MIN_ANCHOR_KM = 2;
/** Two anchors closer in bearing than this make a hairpin, not a loop. */
const MIN_ANCHOR_SPREAD_DEGREES = 25;
/** A leg sample with less road than this near it is crossing empty country. */
const EMPTY_ROAD_METERS = 500;
/** A triangle that crosses more empty country than this is not a ride. */
const MAX_EMPTY_SHARE = 0.25;
/** What a metre of mapped dirt is worth to a mixed loop, beside a metre of bends (there is about four times as much of it). */
const MIXED_DIRT_WORTH = 0.2;
/**
 * Road metres in a cell say town or country: about 4 km among farms, 14 in
 * Doylestown, 19 in Hatboro, 31 in Philadelphia. Up to the first the road is
 * open; from the second on it is streets, worth next to nothing to a loop.
 */
const OPEN_CELL_METERS = 4_000;
const TOWN_CELL_METERS = 16_000;
const TOWN_WORTH = 0.1;
/** Different directions must differ by at least this much. */
const MIN_HEADING_GAP_DEGREES = 60;
/** A repeat ask looks at least this far aside from every way an earlier ask took. */
const REPEAT_GAP_DEGREES = 25;

export interface PrizeLoopHeadingInput {
  readonly index: PrizeIndexPort;
  readonly origin: Coordinate;
  readonly targetMinutes: number;
  readonly kind: PrizeKind;
  /** Head for open country: streets count against a way. For a rider who asked for a ride, not for the most bends or dirt. */
  readonly avoidTowns?: boolean;
  /** How many directions to return at most (one per engine seed). */
  readonly count: number;
  /**
   * How many times this same loop was already asked for ("Try another loop").
   * Each repeat gets the best ways the earlier asks did not take.
   */
  readonly repeat?: number;
  /**
   * Whether the engine can start a loop along a bearing (see
   * `roundTripReaches`). A bearing it cannot is skipped for the next best.
   */
  readonly reaches?: (bearing: number) => boolean;
}

interface Anchor {
  readonly point: Coordinate;
  readonly prize: number;
}

export function kmBetween(a: Coordinate, b: Coordinate): number {
  const radians = Math.PI / 180;
  const dLat = (b.lat - a.lat) * radians;
  const dLon = (b.lon - a.lon) * radians;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearingBetween(a: Coordinate, b: Coordinate): number {
  const radians = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * radians) * Math.cos(b.lat * radians);
  const x = Math.cos(a.lat * radians) * Math.sin(b.lat * radians) -
    Math.sin(a.lat * radians) * Math.cos(b.lat * radians) * Math.cos((b.lon - a.lon) * radians);
  return ((Math.atan2(y, x) / radians) + 360) % 360;
}

export function angleBetween(a: number, b: number): number {
  const difference = Math.abs(a - b) % 360;
  return difference > 180 ? 360 - difference : difference;
}

function prizeOf(cell: PrizeCell | undefined, kind: PrizeKind): number {
  if (cell === undefined) return 0;
  if (kind === "mixed") return cell.bendMeters + MIXED_DIRT_WORTH * cell.dirtMeters;
  return kind === "dirt" ? cell.dirtMeters : cell.bendMeters;
}

/** 1 in open country, {@link TOWN_WORTH} in a town. Empty land counts as open. */
export function openness(cell: PrizeCell | undefined): number {
  const streets = ((cell?.roadMeters ?? 0) - OPEN_CELL_METERS) / (TOWN_CELL_METERS - OPEN_CELL_METERS);
  return Math.max(TOWN_WORTH, Math.min(1, 1 - streets));
}

/** The prize at a point: its cell in full and the eight around it at half. */
export function prizeNear(index: PrizeIndexPort, point: Coordinate, kind: PrizeKind): number {
  const [row, column] = prizeCellOf(point);
  let prize = 0;
  for (let di = -1; di <= 1; di += 1) {
    for (let dj = -1; dj <= 1; dj += 1) {
      prize += (di === 0 && dj === 0 ? 1 : 0.5) * prizeOf(index.cellAt(row + di, column + dj), kind);
    }
  }
  return prize;
}

function anchorsAround(index: PrizeIndexPort, origin: Coordinate, maxKm: number, kind: PrizeKind, avoidTowns: boolean): Anchor[] {
  const [row, column] = prizeCellOf(origin);
  const rows = Math.ceil(maxKm / 1.11);
  const columns = Math.ceil(maxKm / (111.32 * PRIZE_CELL_LON_DEGREES * Math.max(0.2, Math.cos((origin.lat * Math.PI) / 180))));
  const found: Anchor[] = [];
  for (let i = row - rows; i <= row + rows; i += 1) {
    for (let j = column - columns; j <= column + columns; j += 1) {
      const cell = index.cellAt(i, j);
      const point = kind === "dirt" ? cell?.dirtAnchor : cell?.curvyAnchor ?? (kind === "mixed" ? cell?.dirtAnchor : undefined);
      if (point === undefined) continue;
      const km = kmBetween(origin, point);
      if (km > maxKm || km < MIN_ANCHOR_KM) continue;
      found.push({ point, prize: prizeNear(index, point, kind) * (avoidTowns ? openness(cell) : 1) });
    }
  }
  found.sort((a, b) => b.prize - a.prize);
  const kept: Anchor[] = [];
  for (const anchor of found) {
    if (kept.every((other) => kmBetween(other.point, anchor.point) > ANCHOR_SPACING_KM)) kept.push(anchor);
    if (kept.length >= MAX_ANCHORS) break;
  }
  return kept;
}

/** How open the country is, and the prize, road and busy metres, within about a cell of a loop's straight legs. */
export function corridorOf(index: PrizeIndexPort, corners: readonly Coordinate[], kind: PrizeKind) {
  let prize = 0;
  let road = 0;
  let busy = 0;
  let empty = 0;
  let open = 0;
  let samples = 0;
  const seen = new Set<number>();
  for (let leg = 1; leg < corners.length; leg += 1) {
    const from = corners[leg - 1]!;
    const to = corners[leg]!;
    const steps = Math.max(1, Math.round(kmBetween(from, to)));
    for (let step = 0; step < steps; step += 1) {
      const t = (step + 0.5) / steps;
      const [row, column] = prizeCellOf({ lat: from.lat + (to.lat - from.lat) * t, lon: from.lon + (to.lon - from.lon) * t });
      samples += 1;
      open += openness(index.cellAt(row, column));
      let nearbyRoad = 0;
      for (let di = -1; di <= 1; di += 1) {
        for (let dj = -1; dj <= 1; dj += 1) {
          const cell = index.cellAt(row + di, column + dj);
          if (cell === undefined) continue;
          nearbyRoad += cell.roadMeters;
          const key = prizeCellKey(row + di, column + dj);
          if (seen.has(key)) continue;
          seen.add(key);
          prize += prizeOf(cell, kind);
          road += cell.roadMeters;
          busy += cell.busyMeters;
        }
      }
      if (nearbyRoad < EMPTY_ROAD_METERS) empty += 1;
    }
  }
  return { prize, road, busy, open: samples > 0 ? open / samples : 0, emptyShare: samples > 0 ? empty / samples : 1 };
}

interface ScoredLoop {
  readonly bearing: number;
  readonly score: number;
}

/**
 * Up to `count` start bearings for a loop of `targetMinutes`, best first and
 * at least 60° apart. Empty when the index has nothing near the start, or no
 * way left that an earlier ask did not take (the caller then lets the engine
 * choose).
 */
export function prizeLoopHeadings(input: PrizeLoopHeadingInput): readonly number[] {
  if (!input.index.availability().available || !(input.targetMinutes > 0) || input.count < 1) return [];
  const targetKm = KM_PER_MINUTE[input.kind] * input.targetMinutes;
  const straightTarget = targetKm / CIRCUITY;
  const avoidTowns = input.avoidTowns === true;
  const anchors = anchorsAround(input.index, input.origin, straightTarget / 2, input.kind, avoidTowns);
  const loops: ScoredLoop[] = [];
  for (let first = 0; first < anchors.length; first += 1) {
    for (let second = first + 1; second < anchors.length; second += 1) {
      const a = anchors[first]!.point;
      const b = anchors[second]!.point;
      // One turning sense (clockwise by bearing from the start), so each pair is one loop.
      const [p, q] = (bearingBetween(input.origin, b) - bearingBetween(input.origin, a) + 360) % 360 < 180 ? [a, b] : [b, a];
      const straight = kmBetween(input.origin, p) + kmBetween(p, q) + kmBetween(q, input.origin);
      if (Math.abs(straight - straightTarget) > LENGTH_TOLERANCE * straightTarget) continue;
      if (angleBetween(bearingBetween(input.origin, p), bearingBetween(input.origin, q)) < MIN_ANCHOR_SPREAD_DEGREES) continue;
      const corridor = corridorOf(input.index, [input.origin, p, q, input.origin], input.kind);
      if (corridor.emptyShare > MAX_EMPTY_SHARE) continue;
      const busyShare = corridor.road > 0 ? corridor.busy / corridor.road : 0;
      const bearing = bearingBetween(input.origin, { lat: (p.lat + q.lat) / 2, lon: (p.lon + q.lon) / 2 });
      loops.push({ bearing, score: (corridor.prize / straightTarget) * (1 - 0.5 * busyShare) * (1 - corridor.emptyShare) * (avoidTowns ? corridor.open : 1) });
    }
  }
  loops.sort((a, b) => b.score - a.score);
  const taken: number[] = [];
  let headings: number[] = [];
  for (let ask = 0; ask <= (input.repeat ?? 0); ask += 1) {
    headings = [];
    for (const loop of loops) {
      if (loop.score <= 0) break;
      const bearing = Math.round(loop.bearing) % 360;
      if (taken.some((heading) => angleBetween(heading, bearing) < REPEAT_GAP_DEGREES)) continue;
      if (input.reaches !== undefined && !input.reaches(bearing)) continue;
      if (headings.every((heading) => angleBetween(heading, bearing) >= MIN_HEADING_GAP_DEGREES)) headings.push(bearing);
      if (headings.length >= input.count) break;
    }
    if (headings.length === 0) break;
    taken.push(...headings);
  }
  return headings;
}

/** A road of the connected network in a point's cell or the eight around it. */
function connectedRoadNear(index: PrizeIndexPort, point: Coordinate): boolean {
  const [row, column] = prizeCellOf(point);
  for (let di = -1; di <= 1; di += 1) {
    for (let dj = -1; dj <= 1; dj += 1) {
      if ((index.cellAt(row + di, column + dj)?.throughMeters ?? 0) > 0) return true;
    }
  }
  return false;
}

/** The point `km` from `from` along `bearing`, on a sphere. */
function destination(from: Coordinate, km: number, bearing: number): Coordinate {
  const radians = Math.PI / 180;
  const angular = km / 6371.0088;
  const lat = from.lat * radians;
  const theta = bearing * radians;
  const toLat = Math.asin(Math.sin(lat) * Math.cos(angular) + Math.cos(lat) * Math.sin(angular) * Math.cos(theta));
  const toLon = from.lon * radians + Math.atan2(
    Math.sin(theta) * Math.sin(angular) * Math.cos(lat),
    Math.cos(angular) - Math.sin(lat) * Math.sin(toLat),
  );
  return { lat: toLat / radians, lon: toLon / radians };
}

/**
 * Whether the engine can place a round trip of `roundTripKm` that starts off
 * along `bearing`. GraphHopper's round trip puts 1 + floor(km / 50) points,
 * each a (points + 1)th of the distance on from the last and turning
 * 360 / points degrees each time, and refuses the loop ("Could not find a
 * valid point") when one lands with no usable road near. A prize loop may only
 * land on the connected network (`og_through`), so that is what is looked for.
 * Scorecard 2026-12-13: Green Buch's third best way pointed into Maryland, off
 * the graph, and every lane spent three calls finding that out.
 */
export function roundTripReaches(index: PrizeIndexPort, origin: Coordinate, bearing: number, roundTripKm: number): boolean {
  return roundTripPoints(origin, bearing, roundTripKm).every((point) => connectedRoadNear(index, point));
}

/** Where the engine's round trip along `bearing` puts its far points. */
export function roundTripPoints(origin: Coordinate, bearing: number, roundTripKm: number): readonly Coordinate[] {
  const points = Math.min(20, 2 + Math.floor(roundTripKm / 50));
  const legKm = roundTripKm / (points + 1);
  const placed: Coordinate[] = [];
  for (let step = 0; step < points - 1; step += 1) placed.push(destination(placed.at(-1) ?? origin, legKm, bearing + (360 * step) / points));
  return placed;
}

/** How open the country is that such a round trip crosses, from {@link TOWN_WORTH} to 1. */
export function roundTripOpenness(index: PrizeIndexPort, origin: Coordinate, bearing: number, roundTripKm: number): number {
  return corridorOf(index, [origin, ...roundTripPoints(origin, bearing, roundTripKm), origin], "curvy").open;
}

/**
 * `headings` grown to `count` bearings: each added one goes to the middle of
 * the widest gap left between those already chosen (in 10° steps), so the
 * extra engine seeds still look different ways. A gap counts for as much as
 * its bearing is `worth`: from a suburb the widest gap is often the city. Only
 * bearings the engine can start a loop along are added; when none is left,
 * fewer come back.
 */
export function spreadHeadings(
  headings: readonly number[],
  count: number,
  reaches: (bearing: number) => boolean = () => true,
  worth: (bearing: number) => number = () => 1,
): readonly number[] {
  const spread = [...headings];
  while (spread.length > 0 && spread.length < count) {
    let pick: number | undefined;
    let widest = -1;
    for (let bearing = 0; bearing < 360; bearing += 10) {
      const apart = Math.min(...spread.map((heading) => angleBetween(heading, bearing)));
      const gap = apart * worth(bearing);
      // A bearing the engine cannot start a loop along is no use as a seed.
      if (gap > widest && gap > 0 && reaches(bearing)) { widest = gap; pick = bearing; }
    }
    if (pick === undefined) break;
    spread.push(pick);
  }
  return spread;
}
