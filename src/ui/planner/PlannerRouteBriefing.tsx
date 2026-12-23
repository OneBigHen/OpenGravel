"use client";

import type { BikeProfile } from "@/application/garage/garage-model";
import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import type { PlannerPreparationRoute } from "@/application/preparation/planner-context";
import type { SelectedOfflineRoute } from "@/application/offline/selected-offline-route";
import { toStartLine } from "@/application/ride-session/approach-request";
import { arrivalTargetOf } from "@/application/planner/arrive-by";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import { PlannerPreparation } from "@/ui/planner/PlannerPreparation";
import type { RideStyleActions } from "@/ui/planner/RideStyleControls";
import type { RoadOpeningSummary } from "@/application/route-intelligence/opening-calendar-contract";
import type { ExploreMapConfig } from "@/ui/explore/ExploreMap";
import type { RouteTrafficLabel } from "@/ui/planner/PlannerPreparation";
import type { AlongRouteRide } from "@/application/route-library/along-route";

export interface PlannerRouteBriefingProps {
  /** `instructions`: the engine's turns, so a turn at a crossroads is never shown as a bend. */
  readonly route: (PlannerPreparationRoute & { readonly routeId: string; readonly instructions?: readonly { readonly geometryIndex?: number }[] | undefined }) | null;
  readonly ride: RideDocument;
  readonly bikes: readonly BikeProfile[];
  readonly providers?: PreparationProviderRegistry;
  /** Adds a stop at a coordinate (fuel on the way); the same typed command. */
  readonly opportunityMap?: ExploreMapConfig;
  readonly onRouteThrough?: (road: RoadOpeningSummary) => void | Promise<void>;
  readonly onAddStopAt?: (coordinate: Coordinate, name: string) => void;
  readonly offlineRoute: SelectedOfflineRoute | null;
  readonly actions: Pick<RideStyleActions, "setBike" | "setDeparture" | "setArriveBy">;
  readonly onWeatherLine?: (line: string | null) => void;
  readonly onRouteTraffic: (traffic: RouteTrafficLabel | null) => void;
  /** Great roads from the national library near this route (L6). */
  readonly greatRoads?: {
    readonly rides: readonly AlongRouteRide[];
    readonly sources: readonly string[];
  } | undefined;
}

/** Binds the active ride's typed controls and garage choices to its briefing. */
export function PlannerRouteBriefing({
  route,
  ride,
  bikes,
  providers,
  onAddStopAt,
  onRouteThrough,
  opportunityMap,
  offlineRoute,
  actions,
  onRouteTraffic,
  onWeatherLine,
  greatRoads,
}: PlannerRouteBriefingProps) {
  return (
    <PlannerPreparation
      route={route}
      departure={ride.intent.departure}
      timeTarget={ride.intent.time}
      ride={ride.intent}
      farStart={ride.intent.departure.kind === "now" && toStartLine(String(ride.rideId)) !== null}
      bike={ride.intent.bike}
      bikes={bikes}
      providers={providers}
      onAddStopAt={onAddStopAt}
      onRouteThrough={onRouteThrough}
      opportunityMap={opportunityMap}
      offlineRoute={offlineRoute}
      onDepartureChange={actions.setDeparture}
      arrival={arrivalTargetOf(ride.intent.time)}
      onArrivalChange={ride.intent.shape === "destination" ? actions.setArriveBy : undefined}
      onBikeChange={actions.setBike}
      onRouteTraffic={onRouteTraffic}
      onWeatherLine={onWeatherLine}
      {...(greatRoads === undefined ? {} : { greatRoads })}
    />
  );
}
