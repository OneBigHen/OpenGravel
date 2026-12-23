"use client";

import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import { rideTruth } from "@/application/planner/ride-truth";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { toStartLine } from "@/application/ride-session/approach-request";
import type { RideDocument } from "@/domain/ride/types";
import { Icon } from "@/ui/next/icons";
import { surfaceLine } from "@/ui/next/RideCard";
import { PlannerElevationProfile } from "@/ui/planner/PlannerElevationProfile";
import { PlannerFuelAlong } from "@/ui/planner/PlannerFuelAlong";
import { PlannerRouteWeather } from "@/ui/planner/PlannerRouteWeather";
import { RideTruthLines } from "@/ui/planner/RideTruthLines";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";

/** Everything about the chosen ride, in the order a rider asks it: climb, weather, road, fuel. */
export function RideDetails({ card, route, document, providers, onAddStop, onEdit }: {
  readonly card: RouteCardVm;
  readonly route: PlannerActiveRoute;
  readonly document: RideDocument;
  readonly providers: PreparationProviderRegistry | undefined;
  readonly onAddStop?: ComponentAddStop;
  readonly onEdit: () => void;
}) {
  const { bike } = document.intent;
  const range = bike.fuelRangeMiles;
  const [surface, ...checks] = card.truth ?? rideTruth({ distanceMeters: route.distanceMeters });
  // The same miles as the heading, not a percentage of them.
  const road = { ...surface, text: (card.measurements?.unpavedMi ?? 0) >= 0.1 ? surfaceLine(card) : surface.text };
  return (
    <>
      {providers?.elevationProfile === undefined ? null : (
        <section>
          <PlannerElevationProfile route={route} source={providers.elevationProfile} intent={document.intent} tint={0} surface={card.surfaceRuns} surfaceShares={card.surfaceStrip} expandedBySheet />
        </section>
      )}
      <section><h3>Weather and light</h3>
        <PlannerRouteWeather route={route} departure={document.intent.departure} time={document.intent.time} ride={document.intent}
          surfaceRuns={card.surfaceRuns} instructions={route.instructions}
          toStart={document.intent.departure.kind === "now" ? toStartLine(String(document.rideId)) : null} />
      </section>
      <section><h3>The road</h3>
        <RideTruthLines truth={[road, ...checks]} testId="next-ride-truth" />
      </section>
      {providers?.mapLayers === undefined ? null : (
        <section>
          <PlannerFuelAlong title="Gas" route={route} source={providers.mapLayers} onAddStop={onAddStop}
            usableRangeMiles={range !== undefined && Number.isFinite(range) ? Math.max(0, range - (bike.reserveMiles ?? 0)) : null} />
        </section>
      )}
      <button type="button" className="og-next__row" onClick={onEdit}><Icon name="draw" />Change stops or draw</button>
    </>
  );
}

type ComponentAddStop = ((coordinate: { readonly lon: number; readonly lat: number }, name: string) => void) | undefined;
