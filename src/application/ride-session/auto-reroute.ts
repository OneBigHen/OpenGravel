/**
 * When may the app re-plan by itself? Off the line is not enough: a rider who
 * is parked (Start pressed in a parking lot, a stop at a gas station) stays off
 * the line for minutes, and planning again from the same spot can only give the
 * same answer. Live QA 2026-12-22: a parked rider was re-planned every 10
 * seconds, forever, with the card flipping between three messages.
 *
 * So each spot is planned from once. The spot is the last place a plan began:
 * where the ride started, or where the last reroute was made. The app plans
 * again once the rider has really left it and is not simply riding to the line.
 * Pure: no clock, no store. The rider's own "New route from here" never asks.
 */

import { nearestOnLine } from "@/application/map/ride-camera";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Nearer than this to the spot is parked, or GPS drift. */
export const REROUTE_LEFT_SPOT_METERS = 40;
/** Closer to the line than the spot was, by this much: the rider is on the way to it. */
export const REROUTE_APPROACH_METERS = 10;

export function autoRerouteAllowed(input: {
  /** Where the current plan was made from; null when the rider has been on the line since. */
  readonly plannedFrom: Coordinate | null;
  readonly position: Coordinate;
  readonly accuracyMeters: number | null;
  readonly line: readonly Coordinate[];
}): boolean {
  if (input.plannedFrom === null) return true;
  const drift = Math.max(REROUTE_LEFT_SPOT_METERS, (input.accuracyMeters ?? 0) * 2);
  if (haversine(input.plannedFrom, input.position) < drift) return false;
  const before = nearestOnLine(input.line, input.plannedFrom);
  const here = nearestOnLine(input.line, input.position);
  if (before === null || here === null) return true;
  return here.meters > before.meters - REROUTE_APPROACH_METERS;
}
