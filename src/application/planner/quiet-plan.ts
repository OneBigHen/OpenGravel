/**
 * Asking the planner something without touching the ride on the screen: the
 * roads are checked first, and only the rider's tap changes the ride.
 */

import { createClientPlanningService } from "@/application/planner/client-planning-service";
import { curvyMeters, surfaceMeters, type SurfaceMeters } from "@/application/roads/engine-road-evidence";
import { newRideId } from "@/domain/ride/ids";
import type { Coordinate, RideIntent } from "@/domain/ride/types";

export interface QuietRide {
  readonly line: readonly Coordinate[];
  readonly durationSeconds: number;
  readonly distanceMeters: number;
  /** What is under it and its metres of bends, or `null` when nobody measured them. */
  readonly surface: SurfaceMeters | null;
  readonly bendMeters: number | null;
  readonly deadEnd: boolean;
}

/** Answers that say nothing about the line they were asked to follow: the ride could not be checked, or a stand-in router drew another. */
const NO_WORD_ON_THE_LINE: ReadonlySet<string> = new Set(["kept-line-unanswered", "offline-routing", "basic-routing"]);

/** `blocked`: the roads do not allow it. `failed`: there was no answer. */
export type QuietAnswer = QuietRide | "blocked" | "failed";

/** The first ride the planner has for `intent`, along `keepLine` when one is given. */
export async function quietPlan(intent: RideIntent, signal: AbortSignal, keepLine?: readonly Coordinate[]): Promise<QuietAnswer> {
  const service = createClientPlanningService({ includeAlternatives: false });
  const stop = (): void => service.dispose();
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) return "failed";
    await service.begin({ rideId: newRideId(), rideRevision: 1, intent, ...(keepLine === undefined ? {} : { keepLine }) });
    const { committedBundle: bundle, error } = service.snapshot();
    if (bundle === null) return error?.recoverable === false ? "blocked" : "failed";
    const first = bundle.candidates.find(({ id }) => id === bundle.selectedRouteId);
    if (keepLine !== undefined && first?.warnings.some(({ code }) => NO_WORD_ON_THE_LINE.has(code))) return "failed";
    const payload = first === undefined ? null : await service.readGeometry(first.geometryRef);
    if (first === undefined || !first.eligibility.eligible || payload?.kind !== "line") return "blocked";
    return {
      line: payload.coordinates, durationSeconds: first.durationSeconds, distanceMeters: first.distanceMeters,
      surface: surfaceMeters(first.evidence["surfaceMix"]), bendMeters: curvyMeters(first.evidence["curvature"]),
      deadEnd: first.warnings.some(({ code }) => code === "dead-end-spur"),
    };
  } catch {
    return "failed";
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
