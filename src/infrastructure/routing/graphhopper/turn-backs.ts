/**
 * Rides that turn round in the road.
 *
 * The engine plans one for a street whose turn is banned, or to reach the other
 * side of a divided road: past the corner, across the gap and back. It costs the
 * engine two ordinary turns, so no router setting prices it out (tried on four
 * routers, 2026-12-25). A loop's own turning point does it too, pinned just past
 * the corner the ride needs. To a rider it is a U-turn in traffic: 21 of 94
 * planned rides had one, five of them the ride the app led with. So the way past
 * a corner is cut off, or the spot is closed and the engine asked again; nearly
 * always there is a block to go round (2026-12-25: 94 rides, 4 left).
 */

import type { ProviderRoadSpan } from "@/application/planner/route-provider";
import { haversine } from "@/domain/geometry/analysis";
import { findDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import type { Coordinate } from "@/domain/ride/types";
import { cumulativeMeters } from "@/domain/sketch/snap";
import { U_TURN_SIGNS, type GraphHopperPath } from "./response-parser";

/** Turning round this near a stop is how one leaves it. */
const AT_A_STOP_METERS = 60;
/** This near the start, closing the spot would close the road the rider stands on. */
const AT_THE_START_METERS = 25;
/** What going round the block may cost. */
const ROUND_THE_BLOCK_MAX_MS = 180_000;

const line = (path: GraphHopperPath): readonly (readonly [number, number])[] => path.points?.coordinates ?? [];

/** Where a path turns round on the road, away from the places the rider asked for. */
export function turnBackSpots(path: GraphHopperPath, start: Coordinate, stops: readonly Coordinate[]): readonly Coordinate[] {
  return (path.instructions ?? []).flatMap((instruction) => {
    if (!U_TURN_SIGNS.has(instruction.sign)) return [];
    const point = line(path)[instruction.interval?.[0] ?? -1];
    if (point === undefined) return [];
    const spot = { lon: point[0], lat: point[1] };
    return haversine(spot, start) <= AT_THE_START_METERS || stops.some((stop) => haversine(spot, stop) <= AT_A_STOP_METERS) ? [] : [spot];
  });
}

/** A road's end lies on the stretch ridden out and back when it is this near it. */
const ON_THE_STRETCH_METERS = 30;
/** Drawn in to just short of the junction, so the end is still on its own road. */
const SHORT_OF_THE_JUNCTION_METERS = 15;
/** The most of a picked road an end may give up. */
const MAX_DRAWN_IN_SHARE = 0.35;

/**
 * The roads the app picked, with an end drawn in where the ride overshot the way
 * on: a gravel road pinned to its last metre, 300 m past the turn the ride
 * takes, sent the rider down there and back. `null` when no end did that.
 */
export function drawnInEnds(spans: readonly ProviderRoadSpan[], ridden: readonly Coordinate[]): readonly ProviderRoadSpan[] | null {
  if (!spans.some((span) => span.looseEnds === true)) return null;
  const spurs = findDeadEndSpurs(ridden, SHORT_OF_THE_JUNCTION_METERS);
  if (spurs.length === 0) return null;
  const chain = cumulativeMeters(ridden);
  const at = (meters: number): Coordinate => {
    const next = chain.findIndex((along) => along >= meters);
    if (next <= 0) return ridden[next === 0 ? 0 : ridden.length - 1]!;
    const from = ridden[next - 1]!;
    const to = ridden[next]!;
    const share = (meters - chain[next - 1]!) / Math.max(1e-6, chain[next]! - chain[next - 1]!);
    return { lat: from.lat + (to.lat - from.lat) * share, lon: from.lon + (to.lon - from.lon) * share };
  };
  let changed = false;
  const drawn = spans.map((span) => {
    const entry = span.anchors[0];
    const exit = span.anchors.at(-1);
    if (span.looseEnds !== true || entry === undefined || exit === undefined || span.anchors.length < 2) return span;
    const most = (cumulativeMeters(span.corridor ?? span.anchors).at(-1) ?? 0) * MAX_DRAWN_IN_SHARE;
    const end = (anchor: Coordinate, side: 1 | -1): Coordinate => {
      const spur = spurs.find(({ turnaroundMeters, oneWayMeters }) => {
        if (oneWayMeters > most) return false;
        for (let back = 0; back <= oneWayMeters; back += SHORT_OF_THE_JUNCTION_METERS) {
          if (haversine(anchor, at(turnaroundMeters + side * back)) <= ON_THE_STRETCH_METERS) return true;
        }
        return false;
      });
      if (spur === undefined) return anchor;
      changed = true;
      return at(spur.turnaroundMeters + side * (spur.oneWayMeters + SHORT_OF_THE_JUNCTION_METERS));
    };
    // The road is ridden up to its exit, and on from its entry.
    return { ...span, anchors: [end(entry, 1), ...span.anchors.slice(1, -1), end(exit, -1)] };
  });
  return changed ? drawn : null;
}

/** Whether the way round is worth its time: a few minutes at most, and a timed ride keeps to its time. */
export function roundTheBlockFits(
  before: number | undefined,
  after: number | undefined,
  timed: { readonly targetMinutes: number; readonly toleranceMinutes: number } | undefined,
): boolean {
  if (before === undefined || after === undefined) return false;
  if (timed === undefined) return after <= before + ROUND_THE_BLOCK_MAX_MS;
  const off = (time: number): number => Math.abs(time - timed.targetMinutes * 60_000);
  return off(after) <= Math.max(timed.toleranceMinutes * 60_000, off(before) + ROUND_THE_BLOCK_MAX_MS);
}
