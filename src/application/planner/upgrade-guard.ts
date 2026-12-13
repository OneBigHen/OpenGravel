/**
 * "Found a better ride" may only swap the route on screen for one that is at
 * least as good at what the rider asked for (live QA 2026-12-13: a Curvy ride
 * was swapped for a straighter one). The later answer's pick can be better on
 * other counts — closures, busy roads — but it does not get to quietly take
 * away the bends or the dirt the rider chose. It stays one tap away in the
 * choices.
 */

import type { RouteCandidate } from "@/domain/route/types";
import { curvyMeters } from "@/application/roads/engine-road-evidence";
import type { ProviderRouteRequest } from "./route-provider";
import { seeksDirt } from "./ride-search";

/** The swap must not give up more than this share of the rider's objective… */
const KEEP_SHARE = 0.85;
/** …and the loss must be real road, not rounding: half a mile. */
const MIN_LOSS_METERS = 800;

function unpavedMeters(candidate: RouteCandidate): number | null {
  const value = candidate.evidence["surfaceMix"]?.value;
  if (typeof value !== "object" || value === null) return null;
  const mix = value as Record<string, unknown>;
  const gravel = mix["gravelMeters"];
  const dirt = mix["dirtMeters"];
  return typeof gravel === "number" && typeof dirt === "number" && Number.isFinite(gravel + dirt)
    ? Math.max(0, gravel + dirt)
    : null;
}

/** The rider's own objective for this request, in metres, or null when it has none we can measure. */
function objective(options: ProviderRouteRequest["options"]): ((candidate: RouteCandidate) => number | null) | null {
  if (seeksDirt(options)) return unpavedMeters;
  if (options.roadCharacter === "curvy" || options.roadCharacter === "backroads") {
    return (candidate) => curvyMeters(candidate.evidence["curvature"]);
  }
  return null;
}

/** True when `next` would take away a real part of what the rider asked for on `shown`. */
export function keepsShownRide(
  options: ProviderRouteRequest["options"],
  shown: RouteCandidate,
  next: RouteCandidate,
): boolean {
  const measure = objective(options);
  if (measure === null || !shown.eligibility.eligible) return false;
  const had = measure(shown);
  const gets = measure(next);
  if (had === null || gets === null) return false;
  return gets < had * KEEP_SHARE && had - gets >= MIN_LOSS_METERS;
}
