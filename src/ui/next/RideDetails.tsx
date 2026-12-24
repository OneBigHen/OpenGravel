"use client";

import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import { rideTruth } from "@/application/planner/ride-truth";
import type { PointRowVm, RouteCardVm } from "@/application/planner/planner-view-model";
import { toStartLine } from "@/application/ride-session/approach-request";
import type { StopId } from "@/domain/ride/ids";
import type { RideDocument } from "@/domain/ride/types";
import { Icon } from "@/ui/next/icons";
import { LeavePicker } from "@/ui/next/LeavePicker";
import { surfaceLine } from "@/ui/next/RideCard";
import { PlannerElevationProfile } from "@/ui/planner/PlannerElevationProfile";
import { PlannerFuelAlong } from "@/ui/planner/PlannerFuelAlong";
import { PlannerRouteWeather } from "@/ui/planner/PlannerRouteWeather";
import { RideTruthLines } from "@/ui/planner/RideTruthLines";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";

/** Everything about the chosen ride, in the order a rider asks it: climb, weather, road, fuel. */
export function RideDetails({ card, route, document, providers, stops, onAddStop, onFindStop, onRemoveStop, onLeave, leavesAt, asksWhen, onEdit, onKeepDrawing }: {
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
  /** Takes the pen up again where a drawn ride ends. */
  readonly onKeepDrawing: () => void;
}) {
  const { bike } = document.intent;
  const range = bike.fuelRangeMiles;
  const [surface, ...checks] = card.truth ?? rideTruth({ distanceMeters: route.distanceMeters });
  // The same miles as the heading, not a percentage of them: a few yards of gravel are not "1%" under "all paved".
  const loose = card.measurements?.unpavedMi ?? null;
  const road = { ...surface, text: loose !== null && loose >= 0.1 ? surfaceLine(card) : loose === null ? surface.text : surface.text.replace(/^\d+%/, "<0.1 mi") };
  const between = stops.flatMap(({ ref, label }) => (ref.kind === "stop" ? [{ id: ref.stopId, label }] : []));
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
      {providers?.elevationProfile === undefined ? null : (
        <section>
          <PlannerElevationProfile route={route} source={providers.elevationProfile} intent={document.intent} tint={0} surface={card.surfaceRuns} surfaceShares={card.surfaceStrip} expandedBySheet />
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
        <RideTruthLines truth={[road, ...checks]} testId="next-ride-truth" />
      </section>
      {providers?.mapLayers === undefined ? null : (
        <section>
          <PlannerFuelAlong title="Gas" route={route} source={providers.mapLayers} onAddStop={onAddStop}
            usableRangeMiles={range !== undefined && Number.isFinite(range) ? Math.max(0, range - (bike.reserveMiles ?? 0)) : null} />
        </section>
      )}
      {onFindStop === undefined ? null : <button type="button" className="og-next__row" onClick={onFindStop} data-testid="next-add-stop"><Icon name="pin" />Add a stop</button>}
      <button type="button" className="og-next__row" onClick={onEdit}><Icon name="draw" />Change stops or draw</button>
    </>
  );
}

type ComponentAddStop = ((coordinate: { readonly lon: number; readonly lat: number }, name: string) => void) | undefined;
