"use client";

import type { LibraryServicePort } from "@/application/library/library-service";
import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import { arrivalAlong } from "@/application/planner/arrival-along";
import { rideTruth } from "@/application/planner/ride-truth";
import type { PointRowVm, RouteCardVm } from "@/application/planner/planner-view-model";
import { longestUnknown, longestUnpaved, type Stretch } from "@/application/planner/stretch-extent";
import { milesWords } from "@/application/planner/surface-facts";
import { toStartLine } from "@/application/ride-session/approach-request";
import { haversine } from "@/domain/geometry/analysis";
import type { StopId } from "@/domain/ride/ids";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import { Icon } from "@/ui/next/icons";
import { LeavePicker } from "@/ui/next/LeavePicker";
import { NewToYou } from "@/ui/next/NewToYou";
import { OtherWay } from "@/ui/next/OtherWay";
import { surfaceLine } from "@/ui/next/RideCard";
import { RoadsOnRide } from "@/ui/next/RoadMarks";
import type { useRoadMarks } from "@/ui/next/useRoadMarks";
import type { BackBy, ReadRides } from "@/ui/next/useFreshHome";
import { PassportRideLine } from "@/ui/passport/PassportRideLine";
import { StreetPhotos } from "@/ui/place/StreetPhotos";
import { PlannerAlongOpportunities } from "@/ui/planner/PlannerAlongOpportunities";
import { PlannerElevationProfile } from "@/ui/planner/PlannerElevationProfile";
import { PlannerFuelAlong } from "@/ui/planner/PlannerFuelAlong";
import { PlannerGreatRoads } from "@/ui/planner/PlannerGreatRoads";
import { PlannerRouteWeather } from "@/ui/planner/PlannerRouteWeather";
import { RoadLooks } from "@/ui/planner/RoadLooks";
import { RideTruthLines } from "@/ui/planner/RideTruthLines";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";
import { WaterOnRide } from "@/ui/water/WaterOnRide";
import { usePlannerGreatRoads } from "@/ui/planner/hooks/usePlannerGreatRoads";

/** Everything about the chosen ride, in the order a rider asks it: climb, weather, road, fuel, what is on the way. */
export function RideDetails({ card, route, document, providers, stops, onAddStop, onFindStop, onRemoveStop, onLeave, leavesAt, asksWhen, onEdit, onDraw, onKeepDrawing, onShowStretch, onTurnRound, readRides, onTakeHome, backBy, roads, libraryService }: {
  readonly card: RouteCardVm;
  readonly route: PlannerActiveRoute;
  readonly document: RideDocument;
  readonly providers: PreparationProviderRegistry | undefined;
  /** The ride from start to finish; only the stops between are listed here. */
  readonly stops: readonly PointRowVm[];
  readonly onAddStop?: ComponentAddStop;
  /** Opens the search for a stop on this ride; absent without a place search. */
  readonly onFindStop: (() => void) | undefined;
  readonly onRemoveStop: (stopId: StopId) => void;
  /** Sets when the ride leaves (`null` is now); absent while it is being ridden. */
  readonly onLeave: ((at: string | null) => void) | undefined;
  /** When it is set to leave, or `null` for now. */
  readonly leavesAt: string | null;
  /** A ride with its own places is asked here when it leaves; a loop is asked with the rest of its question. */
  readonly asksWhen: boolean;
  readonly onEdit: () => void;
  /** A blank map with the pen in hand; Cancel there brings this ride back. */
  readonly onDraw: () => void;
  /** Takes the pen up again where a drawn ride ends. */
  readonly onKeepDrawing: () => void;
  /** Shows one stretch of the ride on the map. */
  readonly onShowStretch: (stretch: Stretch) => void;
  /** Rides the loop the other way, along a line that was checked; absent when this ride only goes one way. */
  readonly onTurnRound: ((line: readonly Coordinate[]) => void) | undefined;
  /** The rides recorded on this phone. */
  readonly readRides: ReadRides | undefined;
  /** Takes the ride with another way home; absent when this ride is not the planner's to change. */
  readonly onTakeHome: ((line: readonly Coordinate[]) => void) | undefined;
  readonly backBy: BackBy;
  /** The rider's own roads, and marking one. */
  readonly roads: Pick<ReturnType<typeof useRoadMarks>, "marks" | "mark" | "forget">;
  /** Which passport places the rider already has. */
  readonly libraryService: Pick<LibraryServicePort, "listExploreRides"> | undefined;
}) {
  const { bike } = document.intent;
  const { greatRoads } = usePlannerGreatRoads(route, document.provenance);
  const range = bike.fuelRangeMiles;
  const [surface, ...checks] = card.truth ?? rideTruth({ distanceMeters: route.distanceMeters });
  // The same words as the heading, not a percentage of the miles in it.
  const road = { ...surface, text: card.surfaceMeters === undefined ? surface.text : surfaceLine(card) };
  const stretches = ([["unpaved", longestUnpaved(card.surfaceRuns, card.distanceMeters)], ["unknown", longestUnknown(card.surfaceRuns, card.distanceMeters)]] as const)
    .flatMap(([kind, stretch]) => (stretch === null ? [] : [{ kind, stretch, text: `Longest ${kind} stretch: ${milesWords(Math.min(stretch.toMeters - stretch.fromMeters, kind === "unknown" ? card.surfaceMeters?.unknown ?? Infinity : Infinity))} mi, from mile ${milesWords(stretch.fromMeters)}` }]));
  const between = stops.flatMap(({ ref, label }) => (ref.kind === "stop" ? [{ id: ref.stopId, label }] : []));
  // A loop ends where it began: only a ride to somewhere has a place to know on sight.
  const finish = document.intent.finish;
  const begin = document.intent.start;
  const arriving = finish === null || (begin !== null && haversine(begin.coordinate, finish.coordinate) < 400) ? null
    : { at: finish.coordinate, name: stops.find(({ ref }) => ref.kind === "finish")?.label ?? "the finish" };
  const toStart = document.intent.departure.kind === "now" ? toStartLine(String(document.rideId)) : null;
  return (
    <>
      {document.intent.sketch === null ? null : <button type="button" className="og-next__row" onClick={onKeepDrawing} data-testid="next-keep-drawing"><Icon name="draw" />Keep drawing</button>}
      {between.length === 0 ? null : (
        <section aria-label="Stops">
          {between.map(({ id, label }) => (
            <div key={id} className="og-next__row og-next__row--stop" data-testid="next-stop"><Icon name="pin" /><span>{label}</span>
              <button type="button" className="og-next__square" aria-label={`Remove ${label}`} onClick={() => onRemoveStop(id)}><Icon name="remove" /></button></div>
          ))}
        </section>
      )}
      <section><h3>Weather and light</h3>
        <PlannerRouteWeather route={route} departure={document.intent.departure} time={document.intent.time} ride={document.intent}
          surfaceRuns={card.surfaceRuns} instructions={route.instructions}
          onDepartureChange={onLeave === undefined ? undefined : (next) => onLeave(next.kind === "future" ? next.at : null)}
          toStart={toStart} />
        {onTurnRound === undefined ? null : <OtherWay document={document} route={route} skyKnown={toStart === null} surface={card.surfaceMeters ?? null} backBy={backBy} onTurn={onTurnRound} />}
        {asksWhen && onLeave !== undefined ? <LeavePicker key={leavesAt ?? "now"} name="next-leave" legend="Leave" settle
          leaveAt={leavesAt} onChange={onLeave} /> : null}
      </section>
      {providers?.elevationProfile === undefined ? null : (
        <section>
          <PlannerElevationProfile route={route} source={providers.elevationProfile} intent={document.intent} tint={0} surface={card.surfaceRuns} surfaceShares={card.surfaceStrip} expandedBySheet />
        </section>
      )}
      <section><h3>The road</h3>
        <RideTruthLines truth={[road, ...checks]} testId="next-ride-truth" onShowStretch={onShowStretch} />
        <WaterOnRide line={route.geometry} onShowStretch={onShowStretch} />
        {stretches.map(({ kind, stretch, text }) => (
          <button key={kind} type="button" className="og-next__row og-next__row--jump" data-testid={`next-longest-${kind}`} onClick={() => onShowStretch(stretch)}>
            <i data-surface={kind} aria-hidden="true" /><span>{text}</span><Icon name="frame" /></button>
        ))}
        <RoadLooks routeId={route.routeId} line={route.geometry} surfaceRuns={card.surfaceRuns} distanceMeters={card.distanceMeters}
          turnIndexes={route.instructions?.flatMap((turn) => (turn.geometryIndex === undefined ? [] : [turn.geometryIndex]))} />
        <RoadsOnRide line={route.geometry} instructions={route.instructions} distanceMeters={card.distanceMeters} marks={roads.marks} onMark={roads.mark} onForget={roads.forget} onShow={onShowStretch} />
        <NewToYou document={document} route={route} readRides={readRides} onTake={onTakeHome} backBy={backBy} looseMeters={card.surfaceMeters === undefined ? null : card.surfaceMeters.gravel + card.surfaceMeters.dirt} />
      </section>
      {providers?.mapLayers === undefined ? null : (
        <section>
          <PlannerFuelAlong title="Gas" route={route} arrivesAt={(meters) => arrivalAlong(leavesAt ?? new Date().toISOString(), route, meters)} source={providers.mapLayers} onAddStop={onAddStop}
            usableRangeMiles={range !== undefined && Number.isFinite(range) ? Math.max(0, range - (bike.reserveMiles ?? 0)) : null} />
        </section>
      )}
      {arriving === null ? null : <section><StreetPhotos coordinate={arriving.at} name={arriving.name} title={`Where you arrive: ${arriving.name}`} /></section>}
      <section>
        <PassportRideLine line={route.geometry} libraryService={libraryService} />
        <PlannerAlongOpportunities route={route} departure={document.intent.departure} source={providers?.mapLayers} onAddStop={onAddStop} />
        {greatRoads === undefined ? null : <PlannerGreatRoads rides={greatRoads.rides} sources={greatRoads.sources} />}
      </section>
      {onFindStop === undefined ? null : <button type="button" className="og-next__row" onClick={onFindStop} data-testid="next-add-stop"><Icon name="pin" />Add a stop</button>}
      <button type="button" className="og-next__row" onClick={onDraw} data-testid="next-draw"><Icon name="draw" />Draw a new route</button>
      <button type="button" className="og-next__row" onClick={onEdit}><Icon name="ride" />Change stops</button>
    </>
  );
}

type ComponentAddStop = ((coordinate: { readonly lon: number; readonly lat: number }, name: string) => void) | undefined;
