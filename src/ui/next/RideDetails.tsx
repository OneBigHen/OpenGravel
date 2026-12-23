"use client";

import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import { rideTruth } from "@/application/planner/ride-truth";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { toStartLine } from "@/application/ride-session/approach-request";
import type { RideDocument } from "@/domain/ride/types";
import { Icon } from "@/ui/next/icons";
import { LeavePicker } from "@/ui/next/LeavePicker";
import { PlannerElevationProfile } from "@/ui/planner/PlannerElevationProfile";
import { PlannerFuelAlong } from "@/ui/planner/PlannerFuelAlong";
import { RoutePlanNotices } from "@/ui/planner/RouteDecisionCard";
import { PlannerRouteWeather } from "@/ui/planner/PlannerRouteWeather";
import { RideTruthLines } from "@/ui/planner/RideTruthLines";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";

/** Everything about the chosen ride, in the order a rider asks it: climb, weather, road, fuel. */
export function RideDetails({ card, route, document, providers, onAddStop, onLeave, leavesAt, asksWhen, onEdit }: {
  readonly card: RouteCardVm;
  readonly route: PlannerActiveRoute;
  readonly document: RideDocument;
  readonly providers: PreparationProviderRegistry | undefined;
  readonly onAddStop?: ComponentAddStop;
  /** Sets when the ride leaves (`null` is now); absent while it is being ridden. */
  readonly onLeave: ((at: string | null) => void) | undefined;
  /** When it is set to leave, or `null` for now. */
  readonly leavesAt: string | null;
  /** A ride with its own places is asked here when it leaves; a loop is asked with the rest of its question. */
  readonly asksWhen: boolean;
  readonly onEdit: () => void;
}) {
  const { bike } = document.intent;
  const range = bike.fuelRangeMiles;
  return (
    <>
      {providers?.elevationProfile === undefined ? null : (
        <section>
          <PlannerElevationProfile route={route} source={providers.elevationProfile} intent={document.intent} tint={0} surface={card.surfaceRuns} expandedBySheet />
        </section>
      )}
      <section><h3>Weather and light</h3>
        <PlannerRouteWeather route={route} departure={document.intent.departure} time={document.intent.time} ride={document.intent}
          surfaceRuns={card.surfaceRuns} instructions={route.instructions}
          onDepartureChange={onLeave === undefined ? undefined : (next) => onLeave(next.kind === "future" ? next.at : null)}
          toStart={document.intent.departure.kind === "now" ? toStartLine(String(document.rideId)) : null} />
        {asksWhen && onLeave !== undefined ? <LeavePicker key={leavesAt ?? "now"} name="next-leave" legend="Leave" settle
          leaveAt={leavesAt} onChange={onLeave} /> : null}
      </section>
      <section><h3>The road</h3>
        <RoutePlanNotices card={card} />
        <RideTruthLines truth={card.truth ?? rideTruth({ distanceMeters: route.distanceMeters })} testId="next-ride-truth" />
      </section>
      {providers?.mapLayers === undefined ? null : (
        <section>
          <PlannerFuelAlong route={route} source={providers.mapLayers} onAddStop={onAddStop}
            usableRangeMiles={range !== undefined && Number.isFinite(range) ? Math.max(0, range - (bike.reserveMiles ?? 0)) : null} />
        </section>
      )}
      <button type="button" className="og-next__row" onClick={onEdit}><Icon name="draw" />Change stops or draw</button>
    </>
  );
}

type ComponentAddStop = ((coordinate: { readonly lon: number; readonly lat: number }, name: string) => void) | undefined;
