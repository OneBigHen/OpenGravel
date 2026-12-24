import { useEffect, useState } from "react";

import { defaultLoopToleranceMinutes } from "@/application/planner/build-plan-request";
import { createClientPlanningService } from "@/application/planner/client-planning-service";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { RIDE_HOURS, ROAD_TASTES, type RoadTaste } from "@/application/planner/ride-set";
import { surfaceVerdict } from "@/application/planner/surface-facts";
import { surfaceMeters, type SurfaceMeters } from "@/application/roads/engine-road-evidence";
import { newRideId } from "@/domain/ride/ids";
import type { RideDocument } from "@/domain/ride/types";

/** Less than this off pavement is a driveway, not the gravel a rider asked for. */
const WORTH_NAMING_METERS = 160;
/** A longer ride is only offered for this much more of it. */
const WORTH_OFFERING_METERS = 1_609;

const loose = (surface: SurfaceMeters | null | undefined): number => (surface == null ? 0 : surface.gravel + surface.dirt);

/** Every ride was measured, and none has the gravel that was asked for: said in words, or `null` when one does. */
export function noGravel(cards: readonly RouteCardVm[], taste: RoadTaste, loop: boolean): string | null {
  if (!loop || taste === "curvy" || cards.length === 0 || cards.some(({ surfaceMeters: surface }) => surfaceVerdict(surface) === "unmeasured" || loose(surface) >= WORTH_NAMING_METERS)) return null;
  // A card that says "<0.1 mi unpaved" is not contradicted under it.
  return cards.some(({ surfaceMeters: surface }) => surfaceVerdict(surface) === "loose") ? "Hardly any gravel in these rides." : "No mapped gravel in these rides.";
}

export interface GravelOffer {
  readonly minutes: number;
  readonly unpavedMeters: number;
}

/**
 * What a longer ride from the same place would have, planned out of sight and
 * said only once it is measured. It never touches the rides on the screen. It is
 * asked for exactly as the button asks, so the ride the button opens is the one it named.
 */
export function useMoreGravel(document: RideDocument, missing: boolean): GravelOffer | null {
  const key = missing ? `${document.rideId}:${document.revision}` : null;
  const [found, setFound] = useState<{ readonly key: string; readonly offer: GravelOffer } | null>(null);
  useEffect(() => {
    const { intent } = document;
    const minutes = RIDE_HOURS.find((hours) => intent.time.kind === "budget" && hours > intent.time.targetMinutes);
    if (key === null || minutes === undefined) return;
    const service = createClientPlanningService();
    let live = true;
    void service.begin({
      rideId: newRideId(), rideRevision: 1,
      intent: { ...intent, roadCharacter: ROAD_TASTES.dirt.roadCharacter, surface: { ...intent.surface, preference: ROAD_TASTES.dirt.surface }, time: { kind: "budget", targetMinutes: minutes, toleranceMinutes: defaultLoopToleranceMinutes(minutes) } },
    }).then(() => {
      const bundle = service.snapshot().committedBundle;
      const first = bundle?.candidates.find(({ id, eligibility }) => id === bundle.selectedRouteId && eligibility.eligible);
      const most = loose(surfaceMeters(first?.evidence["surfaceMix"]));
      if (live && most >= WORTH_OFFERING_METERS) setFound({ key, offer: { minutes, unpavedMeters: most } });
    }, () => undefined);
    return () => { live = false; service.dispose(); };
    // The ride and its revision say everything that is asked here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return found !== null && found.key === key ? found.offer : null;
}
