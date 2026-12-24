/**
 * The map extent of a stretch of a route, from metres along its line, so a tap
 * on a truth line or the surface bar can fly the map to that stretch (N3).
 */

import type { MapExtent } from "@/application/map/build-map-scene";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/**
 * A stretch is measured on the router's own length of the ride; the drawn line
 * is a little shorter. This is how far along the drawn one the same spot is.
 */
export function onLine(lineMeters: number, rideMeters: number | undefined): number {
  return rideMeters !== undefined && rideMeters > 0 && lineMeters > 0 ? lineMeters / rideMeters : 1;
}

/** `null` when the line is empty or the stretch is not on it. `rideMeters` is the length the stretch was measured on. */
export function stretchExtent(
  line: readonly Coordinate[],
  startMeters: number,
  endMeters: number,
  rideMeters?: number,
): MapExtent | null {
  if (line.length === 0 || !(endMeters >= startMeters)) return null;
  const scale = rideMeters === undefined ? 1 : onLine(line.reduce((sum, point, index) => (index === 0 ? 0 : sum + haversine(line[index - 1]!, point)), 0), rideMeters);
  const fromMeters = startMeters * scale;
  const toMeters = endMeters * scale;
  let walked = 0;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  const take = (point: Coordinate): void => {
    minLon = Math.min(minLon, point.lon);
    minLat = Math.min(minLat, point.lat);
    maxLon = Math.max(maxLon, point.lon);
    maxLat = Math.max(maxLat, point.lat);
  };
  for (let index = 0; index < line.length; index += 1) {
    const point = line[index]!;
    if (index > 0) walked += haversine(line[index - 1]!, point);
    if (walked >= fromMeters && walked <= toMeters) take(point);
    // The point just before and just after the stretch, so a stretch shorter
    // than one segment still has an extent.
    else if (walked < fromMeters && index + 1 < line.length) {
      const next = walked + haversine(point, line[index + 1]!);
      if (next >= fromMeters) take(point);
    } else if (walked > toMeters) {
      take(point);
      break;
    }
  }
  return Number.isFinite(minLon) ? { minLon, minLat, maxLon, maxLat } : null;
}

type SurfaceRuns = readonly { readonly kind: string; readonly from: number; readonly to: number }[] | undefined;
export interface Stretch { readonly fromMeters: number; readonly toMeters: number }

function longest(runs: SurfaceRuns, distanceMeters: number | undefined, counts: (kind: string) => boolean): Stretch | null {
  if (runs === undefined || distanceMeters === undefined || !(distanceMeters > 0)) return null;
  let best: Stretch | null = null;
  let open = null as Stretch | null;
  for (const run of runs) {
    // Gravel that turns to dirt is still one stretch off the pavement.
    open = !counts(run.kind) ? null : { fromMeters: open?.fromMeters ?? run.from * distanceMeters, toMeters: run.to * distanceMeters };
    if (open !== null && (best === null || open.toMeters - open.fromMeters > best.toMeters - best.fromMeters)) best = open;
  }
  return best;
}

/** The longest stretch whose kind is not paved or unknown, in metres. */
export const longestUnpaved = (runs: SurfaceRuns, distanceMeters: number | undefined): Stretch | null =>
  longest(runs, distanceMeters, (kind) => kind !== "paved" && kind !== "unknown");

/** The longest stretch nobody measured, in metres. */
export const longestUnknown = (runs: SurfaceRuns, distanceMeters: number | undefined): Stretch | null =>
  longest(runs, distanceMeters, (kind) => kind === "unknown");
