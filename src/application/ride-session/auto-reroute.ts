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
 * Riding closer moves the spot along, so a rider who gets nearer and then
 * follows a parallel road is still planned for (Codex review).
 * Pure: no clock, no store. The rider's own "New route from here" never asks.
 */

import { nearestOnLine } from "@/application/map/ride-camera";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Nearer than this to the spot is parked, or GPS drift. */
export const REROUTE_LEFT_SPOT_METERS = 40;
/** Closer to the line than the spot was, by this much: the rider is on the way to it. */
export const REROUTE_APPROACH_METERS = 10;

/** Neither closer nor farther for this long: a road beside the line, not the way to it. */
export const REROUTE_ALONGSIDE_METERS = 150;

/** `plan`: re-plan now. `closer`: hold, and make this the new spot. `hold`: wait. */
export type AutoRerouteVerdict = "plan" | "closer" | "hold";

export function autoRerouteVerdict(input: {
  /** Where the current plan was made from; null when the rider has been on the line since. */
  readonly plannedFrom: Coordinate | null;
  readonly position: Coordinate;
  readonly accuracyMeters: number | null;
  readonly line: readonly Coordinate[];
}): AutoRerouteVerdict {
  if (input.plannedFrom === null) return "plan";
  const drift = Math.max(REROUTE_LEFT_SPOT_METERS, (input.accuracyMeters ?? 0) * 2);
  const travelled = haversine(input.plannedFrom, input.position);
  if (travelled < drift) return "hold";
  const before = nearestOnLine(input.line, input.plannedFrom);
  const here = nearestOnLine(input.line, input.position);
  if (before === null || here === null) return "plan";
  const gained = before.meters - here.meters;
  if (gained >= REROUTE_APPROACH_METERS) return "closer";
  return gained <= -REROUTE_APPROACH_METERS || travelled >= REROUTE_ALONGSIDE_METERS ? "plan" : "hold";
}
