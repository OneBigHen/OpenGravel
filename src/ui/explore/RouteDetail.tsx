"use client";

import { ExploreMap, type ExploreMapConfig } from "@/ui/explore/ExploreMap";
import { Icon } from "@/ui/next/icons";
import { RidePage } from "@/ui/next/RidePage";
import { RideClimbs, RideGas, RideRoad } from "@/ui/next/RidePageDetails";
import { rideWords } from "@/application/route-library/ride-words";
import { useUiLayout } from "@/ui/stores/ui-layout";
import { RouteLinePreview } from "@/ui/explore/RouteLinePreview";
import { approachLabel } from "@/application/ride-session/approach-request";
import { exploreReturnHref, peekListPosition } from "@/ui/explore/list-position";
import { staticRouteMapUrl } from "@/application/map/static-map";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";

import { RoadLocationMap } from "@/ui/explore/RoadLocationMap";
import {
  LibraryFacts,
  LibraryTripDays,
  LibraryTripStops,
} from "@/ui/explore/LibraryRideSections";
import {
  deviceUserAgent,
  directionsActionLabel,
  directionsToPlaceUrl,
} from "@/application/explore/directions";
import { useDialogFocus } from "@/ui/hooks/use-dialog-focus";
import { useResolvedTheme } from "@/ui/appearance/use-appearance";

import { createExploreDerivative, type CatalogEntry, type CatalogVariantSummary } from "@/application/explore/catalog";
import { formatDistance as formatMiles } from "@/application/planner/measurements";
import {
  buildPlannedRouteGpx,
  downloadExport,
  exportFilename,
} from "@/application/export/gpx-export";
import type { CatalogRoadDetail } from "@/application/explore/catalog";
import {
  routeSurfaceLabel,
  type RouteRoadSummary,
} from "@/application/roads/route-road-summary";
import { aggregateRoadSurface } from "@/application/roads/surface-evidence";
import { aggregateSurface, type SurfaceAssessment } from "@/domain/roads/surface";
import { elevationSummaryOf } from "@/application/explore/elevation-summary";
import {
  prepareRoute,
  type RoutePreparation,
  type RoutePreparationContext,
} from "@/application/preparation/prepare-route";
import { thinLine, TRAFFIC_CORRIDOR_POINTS } from "@/application/preparation/planner-context";
import { METERS_PER_MILE } from "@/application/map-layers";
import type { LongTripBike } from "@/application/long-trip";
import type { PreparationProviderRegistry, RegisteredPreparationProviders } from "@/application/preparation/providers";
import { RoutePreparationSection } from "@/ui/preparation/RoutePreparationSection";
import { useRiderOrigin } from "@/ui/hooks/use-rider-origin";
import { distanceToStartKm } from "@/application/explore/query";
import { startDistanceLabel } from "@/ui/explore/rider-distance";
import { RouteCommunity } from "@/ui/explore/RouteCommunity";
import { RemoveRoute, ShareWithEveryone } from "@/ui/explore/RouteCommunityActions";
import { AlsoOnLine } from "@/ui/credit/AlsoOnLine";
import { RideCreditLine } from "@/ui/credit/RideCreditLine";
import { noticeText, stoppingNotices, stopsInShort } from "@/application/route-intelligence/line-check";
import { entryAround } from "@/application/planner/ride-around";
import type { BikeConstraintSnapshot, Coordinate } from "@/domain/ride/types";
import { haversine } from "@/domain/geometry/analysis";
import { ApproachChoices, type TripLines } from "@/ui/next/ApproachChoices";
import { useLineCheck } from "@/ui/explore/use-line-check";
import { RoadGate, aroundCost } from "@/ui/next/RoadGate";
import { useRoadGate } from "@/ui/next/useRoadGate";
import { libraryWorth, RideMore, RideWorth, worthEyebrow } from "@/ui/explore/RideWorth";
import { RouteStory } from "@/ui/explore/RouteStory";
import { routeFacts, type RideFact } from "@/ui/explore/route-facts";
import { surfaceReportAge } from "@/ui/explore/surface-report-copy";
import { usableRangeMiles } from "@/application/ride-session/fuel-ahead";
import {
  rideFuelLine,
  storedRideTruth,
  type RideFuelStop,
  type RideTruthBike,
} from "@/application/planner/ride-truth";
import { RideTruthLines } from "@/ui/planner/RideTruthLines";


export interface RouteDetailProps {
  readonly entry: CatalogEntry;
  readonly variants?: readonly CatalogVariantSummary[];
  /**
   * Open the ride on the map to start it. `fromAfar` is the metres to its start when the rider is
   * far from its start: Start then routes them to the start first.
   */
  readonly onUse: (entry: CatalogEntry, options?: { readonly fromAfar?: number }) => Promise<void> | void;
  /** Open the ride and plan the way from the rider to its start first. */
  readonly onRideToStart?: (entry: CatalogEntry) => Promise<void> | void;
  /** Keep this ride in the rider's own library without leaving the page. */
  readonly onSave?: (entry: CatalogEntry) => Promise<void> | void;
  /** Injected for later provider waves; absent means the honest zero-provider state. */
  readonly preparation?: RoutePreparation;
  /** The rider's active garage bike; the truth and fuel lines use it (EX-02, RS-01). */
  readonly activeBike?: (LongTripBike & RideTruthBike) | null;
  /** The bike a way around a closed road has to suit. */
  readonly bikeLimits?: () => BikeConstraintSnapshot;
  readonly preparationProviders?: RegisteredPreparationProviders;
  /** The live map the route is drawn on (towns, roads, terrain); absent falls back to an image. */
  readonly map?: ExploreMapConfig;
  /** A public Mapbox token, for the static map image when there is no live map. */
  readonly mapboxToken?: string;
}

function subscribeToDeviceTimeZone(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function serverTimeZone(): string {
  return "UTC";
}

/** A library ride the source never placed: no line and no area, so a live map would only show the app's default view. */
/** Past this, a ride's end is somewhere the rider still has to ride home from. */
const HOME_AFTER_METERS = 5_000;

/** Where the way home begins: the ride's end, when that is far from the rider (a far loop too); `null` when the ride ends near home. */
function homeFrom(line: readonly Coordinate[], rider: readonly [number, number]): Coordinate | null {
  const end = line.at(-1);
  const here = { lon: rider[0], lat: rider[1] };
  return end === undefined || haversine(end, here) < HOME_AFTER_METERS ? null : end;
}

function lineHasNoPoints(entry: CatalogEntry): boolean {
  return entry.geometry.length === 0 && (entry.previewGeometry ?? []).length === 0;
}

function UnknownMetric({ label }: { readonly label: string }) {
  return <span aria-label={`${label} unknown`}>—</span>;
}

const FEET_PER_METER = 3.28084;

/** `3,200 ft`: the same spelling the planner's elevation head uses. */
function feet(meters: number): string {
  return `${Math.round(meters * FEET_PER_METER).toLocaleString("en-US")} ft`;
}

/**
 * The source's own name: what it calls itself, without the file path it also
 * carries. The path and the rest of the paperwork stay in the disclosure.
 */
function provenanceSourceName(value: string): string {
  const separator = value.indexOf(" · ");
  return separator < 0 ? value : value.slice(0, separator);
}

function formatDistance(distanceKm: number | null): string | ReactNode {
  return distanceKm === null ? <UnknownMetric label="Distance" /> : formatMiles(distanceKm * 1000);
}

function surfaceAssessmentForRoad(road: CatalogRoadDetail): SurfaceAssessment {
  return road.evidenceSummary.surfaceAssessment
    ?? aggregateRoadSurface(road.evidence);
}

function surfaceChip(assessment: SurfaceAssessment) {
  const value = assessment.value === "unknown" ? "" : `: ${assessment.value}`;
  return (
    <span
      className="og-road-surface"
      data-surface-band={assessment.band}
      aria-label={`Surface ${assessment.band}${value}`}
    >
      {`Surface ${assessment.band}`}{value}
    </span>
  );
}

/**
 * The coverage line above the road list, in rider words: how much of the ride
 * runs on roads this app has a record for, and how many of those have no
 * surface report yet. "7.7 mi matched · 0 surface unknown" counted absence.
 */
function roadCoverageCopy(summary: RouteRoadSummary): string {
  const roadNoun = summary.roads.length === 1 ? "road" : "roads";
  const parts = [`${formatMiles(summary.matchedKm * 1000)} on ${summary.roads.length} known ${roadNoun}`];
  if (summary.unverifiedRoadCount > 0) {
    parts.push(`${summary.unverifiedRoadCount} with no surface report yet`);
  }
  return parts.join(" · ");
}

function surfaceCopy(assessment: SurfaceAssessment): string {
  return `Surface ${assessment.band}${assessment.value === "unknown" ? "" : ` · ${assessment.value}`}`;
}

function RoadDetailSheet({
  road,
  onClose,
}: {
  readonly road: CatalogRoadDetail;
  readonly onClose: () => void;
}) {
  const assessment = surfaceAssessmentForRoad(road);
  // One reading of the clock per open sheet, so every report's age is said
  // from the same moment.
  const [now] = useState(() => Date.now());
  const dialogRef = useRef<HTMLElement | null>(null);
  useDialogFocus(dialogRef, onClose);
  return (
    <section
      ref={dialogRef}
      className="og-road-detail-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="road-detail-title"
    >
      <div className="og-road-detail-sheet__head">
        <div>
          <p className="og-eyebrow">Road detail</p>
          <h2 id="road-detail-title">{road.entity.name}</h2>
        </div>
        <button type="button" className="og-secondary" onClick={onClose}>Close</button>
      </div>
      {road.aliases.length > 0 ? (
        <p className="og-road-detail-sheet__aliases">
          Also known as: {road.aliases.join(", ")}
        </p>
      ) : null}
      <p className="og-road-detail-sheet__surface" data-surface-band={assessment.band}>
        {surfaceCopy(assessment)}
      </p>
      <dl className="og-road-detail-sheet__facts">
        <div>
          <dt>On this ride</dt>
          <dd>{formatMiles(road.summary.distanceKm * 1000)} · {Math.round(road.summary.percentage)}%</dd>
        </div>
        <div>
          <dt>Ridden by</dt>
          <dd>{road.ridesThroughCount} {road.ridesThroughCount === 1 ? "ride" : "rides"}</dd>
        </div>
      </dl>
      <section aria-labelledby="road-surface-reports-title">
        <h3 id="road-surface-reports-title">Surface reports</h3>
        {assessment.conflicts.length > 0 || road.evidenceSummary.conflict ? (
          <p className="og-road-detail-sheet__conflict" role="status">
            Surface reports conflict. See each source below.
          </p>
        ) : null}
        {assessment.conflicts.length > 0 ? (
          <ul className="og-road-detail-sheet__conflicts" aria-label="Surface conflicts">
            {assessment.conflicts.map((conflict) => (
              <li key={conflict.evidenceIds.join("|")}>
                {conflict.values.join(" vs ")} ({conflict.evidenceIds.join(", ")})
              </li>
            ))}
          </ul>
        ) : null}
        {assessment.provenance.length === 0 ? (
          <p>— <span className="sr-only">No surface reports</span></p>
        ) : (
          <table className="og-road-detail-sheet__evidence">
            <caption className="sr-only">Surface reports for {road.entity.name}</caption>
            <thead>
              <tr><th scope="col">Source</th><th scope="col">Age</th><th scope="col">Surface</th></tr>
            </thead>
            <tbody>
              {assessment.provenance.map((record) => (
                <tr key={record.evidenceId}>
                  <td>{record.sourceLabel}</td>
                  <td>
                    {surfaceReportAge(record.observedAt, now)}
                    {record.stale ? " · out of date" : ""}
                  </td>
                  <td>{record.value === "unknown" ? <span aria-label="Surface unknown">Surface unknown</span> : record.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {/* Where the road's identity came from, in one plain line: a rider who
          opens this sheet wants the road, not its reconciliation log. */}
      {road.entity.lineage.length === 0 ? null : (
        <details className="og-road-detail-sheet__history">
          <summary>Where this road came from</summary>
          <p>This road has changed since it was first recorded.</p>
        </details>
      )}
    </section>
  );
}

/**
 * Share a route (launch kit): the phone's own share sheet where there is one,
 * otherwise the link copied. The page itself is the shared thing.
 */
function ShareRouteButton({ name, round = false }: { readonly name: string; readonly round?: boolean }) {
  const [note, setNote] = useState<string | null>(null);
  const share = async (): Promise<void> => {
    const url = window.location.href;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: `${name} · OpenGravel`, text: `${name} on OpenGravel`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setNote("Link copied");
    } catch (error) {
      // Closing the share sheet is not a failure.
      if (error instanceof DOMException && error.name === "AbortError") return;
      setNote("Couldn't share. Copy the address from the browser bar.");
    }
    window.setTimeout(() => setNote(null), 3_000);
  };
  return (
    <>
      {round ? <button type="button" className="og-next__round" data-testid="route-share" aria-label={`Share ${name}`} onClick={() => void share()}><Icon name="share" /></button>
      : <button type="button" className="og-secondary og-route-detail__share" data-testid="route-share" aria-label={`Share ${name}`} onClick={() => void share()}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
        </svg>
        <span className="og-route-detail__share-label">Share</span>
      </button>}
      {note === null ? null : <p className="og-route-detail__share-note" role="status">{note}</p>}
    </>
  );
}

/** True when the card summary is just the start of the post the story shows. */
function repeatsStory(summary: string, story: string | undefined): boolean {
  if (story === undefined) return false;
  const words = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase().replace(/[.…]+$/, "");
  const head = words(summary);
  return head.length > 0 && words(story).startsWith(head);
}

/** A library ride's surface class when no miles of it were measured. */
function unmeasuredSurface(value: "paved" | "unpaved" | "mixed" | null | undefined): string | null {
  return value === "unpaved" ? "Unpaved" : value === "mixed" ? "Paved and unpaved" : null;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A short instrument value; the complete source wording remains accessible. */
function statOf(fact: RideFact): { label: string; value: string } {
  switch (fact.key) {
    case "distance": return { label: "Distance", value: fact.text };
    case "time": return { label: "Time", value: fact.text.replace(/ h/g, "h").replace(/ min/g, "m") };
    case "curvature": return { label: "Curves", value: fact.text.replace(/ of curves$/, "") };
    case "surface": {
      // The catalog's surface summary names the unpaved class and its mileage:
      // "Mostly paved, 1.6 mi dirt". Reading it as "paved" (the old gravel-only
      // match) made the tile contradict the truth line right under it.
      // The tile reads like its neighbours, a class over a number ("Gravel 42 mi"),
      // not a bare lowercase "gravel" beside "104 mi" and "17 mi".
      const unpaved = fact.text.match(/(?:^|[·,])\s*([\d.,]+)\s*mi\s+(gravel|dirt|unpaved)\b/i);
      if (unpaved !== null) return { label: capitalize(unpaved[2]!.toLowerCase()), value: `${unpaved[1]} mi` };
      return { label: "Surface", value: capitalize(fact.text.split(",")[0]!.replace(/^Mostly /i, "").trim()) };
    }
  }
}

export function RouteDetail({
  entry,
  variants = [],
  onUse,
  onRideToStart,
  onSave,
  preparation: providedPreparation,
  preparationProviders,
  activeBike,
  bikeLimits,
  map,
  mapboxToken,
}: RouteDetailProps) {
  const next = useUiLayout() === "next";
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Whether the way back leads to a list that knows where to stand: the list
  // restores that offset itself, so the router must not scroll it to the top.
  const [listKnowsPosition] = useState(() => peekListPosition() !== null);
  const [selectedRoad, setSelectedRoad] = useState<CatalogRoadDetail | null>(null);
  /** Gas stations along this ride; `null` stops means the answer did not load. */
  const [fuelStops, setFuelStops] = useState<{
    readonly id: string;
    readonly stops: readonly RideFuelStop[] | null;
  } | null>(null);
  const [, setWeatherRefresh] = useState(0);
  const [, setTrafficRefresh] = useState(0);
  // A rider who already let OpenGravel see their location does not get asked
  // again; without it the start distance is simply absent.
  const { origin: riderOrigin } = useRiderOrigin();
  // The ways there and home the rider picked on a far ride's page, drawn on its map (#532, #533).
  const [tripLines, setTripLines] = useState<TripLines>({ there: null, home: null });
  const tripWays = useMemo(() => [tripLines.there, tripLines.home].filter((line): line is readonly Coordinate[] => line !== null), [tripLines]);
  const night = useResolvedTheme() === "night";
  const riderTimeZone = useSyncExternalStore(
    subscribeToDeviceTimeZone,
    deviceTimeZone,
    serverTimeZone,
  );
  const staticMapUrl = mapboxToken === undefined
    ? null
    : staticRouteMapUrl(entry.geometry.length >= 2 ? entry.geometry : entry.previewGeometry ?? [], { token: mapboxToken, width: 640, height: 400, night });
  // A list entry carries only the card's preview line. Plan, export and share
  // must wait for the route page's full geometry (ExploreClient shows the
  // load state when the full line cannot be fetched).
  const fullGeometry = entry.geometryComplete !== false;
  const canExport = fullGeometry && entry.geometry.length >= 2;
  /** The line the detail page draws when there is neither a live map nor an image. */
  const mapLine = entry.geometry.length >= 2 ? entry.geometry : entry.previewGeometry ?? [];
  const registeredProviders: RegisteredPreparationProviders = preparationProviders ?? {};
  const weatherCandidate = Array.isArray(registeredProviders)
    ? registeredProviders.find((provider) => provider.kind === "weather")
    : (registeredProviders as PreparationProviderRegistry).weather;
  const weatherProvider = weatherCandidate?.kind === "weather" ? weatherCandidate : undefined;
  const trafficCandidate = Array.isArray(registeredProviders)
    ? registeredProviders.find((provider) => provider.kind === "traffic")
    : (registeredProviders as PreparationProviderRegistry).traffic;
  const trafficProvider = trafficCandidate?.kind === "traffic" ? trafficCandidate : undefined;
  const registry = Array.isArray(registeredProviders) ? {} : (registeredProviders as PreparationProviderRegistry);
  const mapLayersSource = registry.mapLayers;
  const plannedDeparture = entry.sourceDocument?.intent.departure.kind === "future"
    ? entry.sourceDocument.intent.departure.at
    : null;
  const preparationContext = useMemo<RoutePreparationContext>(() => {
    const firstPoint = entry.geometry[0];
    const durationMinutes = entry.estimatedTimeMinutes;
    const tripWindow = plannedDeparture !== null && durationMinutes !== undefined && Number.isFinite(durationMinutes)
      ? {
          start: plannedDeparture,
          end: new Date(Date.parse(plannedDeparture) + durationMinutes * 60_000).toISOString(),
        }
      : null;
    return {
      distanceKm: entry.distanceKm,
      rideDurationMinutes: durationMinutes,
      ...(plannedDeparture === null ? {} : { departure: plannedDeparture }),
      ...(tripWindow === null ? {} : { tripWindow }),
      routeTouchesMappedCorridor: true,
      trafficCorridor: thinLine(entry.geometry, TRAFFIC_CORRIDOR_POINTS),
      weatherLocation: firstPoint === undefined ? null : { lat: firstPoint.lat, lon: firstPoint.lon },
      riderTimeZone,
    };
  }, [entry.distanceKm, entry.estimatedTimeMinutes, entry.geometry, plannedDeparture, riderTimeZone]);

  const routeSurfaceAssessment = entry.roadSummary?.surfaceAssessment
    ?? (entry.stats?.surfaceHint === undefined
      ? aggregateSurface([])
      : aggregateSurface([{
          id: `legacy-route:${entry.id}`,
          value: entry.stats.surfaceHint,
          source: "legacy-route-record",
          sourceLabel: entry.provenance,
          confidence: null,
          weight: 0.2,
        }]));

  useEffect(() => {
    if (providedPreparation !== undefined || weatherProvider === undefined) return;
    const refresh = weatherProvider.refresh;
    if (typeof refresh !== "function") return;
    let active = true;
    void refresh(preparationContext).then(() => {
      if (active) setWeatherRefresh((value) => value + 1);
    });
    return () => { active = false; };
  }, [preparationContext, providedPreparation, riderTimeZone, weatherProvider]);

  useEffect(() => {
    if (providedPreparation !== undefined || trafficProvider?.refresh === undefined) return;
    let active = true;
    void trafficProvider.refresh(preparationContext).then(() => {
      if (active) setTrafficRefresh((value) => value + 1);
    });
    return () => { active = false; };
  }, [preparationContext, providedPreparation, trafficProvider]);

  // Fuel is only worth checking when the ride is longer than the tank can take
  // after its reserve. The line itself is decided in the pure module; this keeps
  // the one network answer the page needs, once per ride.
  const fuelSource = next ? undefined : mapLayersSource;
  const fuelUsableMiles = usableRangeMiles(activeBike?.fuelRangeMiles, activeBike?.reserveMiles);
  const rideDistanceMiles = entry.distanceKm === null ? null : entry.distanceKm / 1.609344;
  const rideNeedsFuel = fuelUsableMiles !== null && rideDistanceMiles !== null && rideDistanceMiles > fuelUsableMiles;
  useEffect(() => {
    if (!rideNeedsFuel || fuelSource?.along === undefined || entry.geometry.length < 2) return;
    const controller = new AbortController();
    const line = entry.geometry.map((point) => [point.lon, point.lat] as const);
    void fuelSource.along(line, "fuel", controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setFuelStops({
          id: entry.id,
          stops: result.available
            ? result.stops.map((stop) => ({ mile: stop.alongMeters / METERS_PER_MILE, name: stop.feature.name }))
            : null,
        });
      },
      () => {
        if (!controller.signal.aborted) setFuelStops({ id: entry.id, stops: null });
      },
    );
    return () => controller.abort();
  }, [entry.geometry, entry.id, fuelSource, rideNeedsFuel]);

  const startDistance = riderOrigin === undefined ? null : startDistanceLabel(distanceToStartKm(riderOrigin, entry));
  // The header says the two things a rider decides with: how far the start is,
  // and where the route came from. Everything else waits below (§7 copy).
  // A credited route names its author and source in the credit line instead.
  const provenanceSource = entry.credit === undefined ? provenanceSourceName(entry.provenance) : "";
  const toStartMeters = riderOrigin === undefined ? Number.NaN : distanceToStartKm(riderOrigin, entry) * 1000;
  const toStartLabel = approachLabel(toStartMeters);
  // The bike the ways there must suit (#532), read once: a new object each render would ask the router again.
  const approachBike = useMemo(() => bikeLimits?.() ?? null, [bikeLimits]);
  const showHeaderMeta = startDistance !== null || provenanceSource !== "";
  // A library ride says whether it is worth the trip: its score in words, the
  // library's reason, and the source's claims, all from the pack.
  const worth = libraryWorth(entry.libraryDetail);

  // The instrument panel uses the same evidence-backed facts as the route
  // summary; compact values retain the complete wording for screen readers.
  // A fact this route does not know is left out — an absence is not a value,
  // and the page does not print "unknown" four times under the name.
  const surfaceFact = entry.surfaceSummary !== undefined
    ? entry.surfaceSummary
    : entry.roadSummary === undefined || (entry.roadSummary.surfaceBand ?? "unknown") === "unknown"
      ? null
      : routeSurfaceLabel(entry.roadSummary);
  const rideFacts = routeFacts({
    distanceKm: entry.distanceKm,
    estimatedTimeMinutes: entry.estimatedTimeMinutes,
    surfaceLabel: surfaceFact,
    curvatureSummary: entry.curvatureSummary,
    formatDistance: (metres) => formatMiles(metres),
  });
  // Climb, descent and the highest point, in the units a US rider reads; the
  // section is absent when the stored profile cannot say.
  const elevation = elevationSummaryOf(entry.stats?.elevationProfile);

  const preparation = providedPreparation ?? prepareRoute({
    ...preparationContext,
    providers: registeredProviders,
    ...(entry.stats?.surfaceHint === undefined
      ? {}
      : {
          surface: {
            state: "ready" as const,
            reason: "Surface label comes from the route record.",
            provenance: entry.provenance,
            data: { display: surfaceCopy(routeSurfaceAssessment) },
          },
        }),
  });
  const lineCheck = useLineCheck(entry.id, entry.geometry, fullGeometry && entry.libraryDetail?.kind !== "area");
  const notices = lineCheck === null || lineCheck === "checking" ? [] : lineCheck.notices;
  const stopping = lineCheck === null || lineCheck === "checking" ? [] : stoppingNotices(lineCheck);
  // Only a ride somebody else drew can lead onto a shut road: ours are planned around them.
  const rideIntent = useCallback(() => createExploreDerivative(entry, undefined, bikeLimits?.()).intent, [entry, bikeLimits]);
  const gate = useRoadGate(next && fullGeometry && entry.libraryDetail?.kind !== "area" ? entry.geometry : null, rideIntent);
  const truth = storedRideTruth({
    check: lineCheck,
    surfaceSummary: entry.surfaceSummary,
    distanceMeters: entry.distanceKm === null ? null : entry.distanceKm * 1000,
    bike: activeBike ?? undefined,
  });
  const fuel = rideFuelLine({
    distanceMeters: entry.distanceKm === null ? null : entry.distanceKm * 1000,
    usableRangeMiles: fuelUsableMiles,
    stops: fuelStops !== null && fuelStops.id === entry.id ? fuelStops.stops : null,
  });
  async function runAction(action: string, callback: () => Promise<void> | void): Promise<void> {
    setBusy(action);
    setStatus(null);
    try {
      await callback();
    } catch {
      setStatus("That action could not be completed.");
    } finally {
      setBusy(null);
    }
  }

  /** Start, once the roads are known to be open or the rider has chosen what to do about them. */
  async function start(ride: (entry: CatalogEntry) => Promise<void> | void): Promise<void> {
    const answer = await gate.ask();
    if (answer !== false) await ride(answer === true ? entry : entryAround(entry, answer));
  }

  const noMatchedRoads = entry.roadDetails === undefined || entry.roadDetails.length === 0;
  // A ride that came from the catalog is not in the rider's library yet, so it
  // can be kept there. One that came from the library has nothing to add.
  const canSave = onSave !== undefined && entry.source === "catalog" && fullGeometry;
  // L7 and L8: a library trip reads as days and sections, a trail area as a
  // place to ride to. Both blocks read the pack's own copy; absent means an
  // ordinary road page, exactly as before.
  const libraryRide = entry.libraryDetail?.kind === "trip" || entry.libraryDetail?.kind === "area" ? entry.libraryDetail : undefined;
  // Main's own eyebrow ("Standout · Twisty"); a trail area says it is one instead of its type.
  const libraryEyebrow = worth === null ? "" : libraryRide?.kind === "area" ? [worth.quality, "Trail area"].filter((part) => part !== null).join(" · ") : worthEyebrow(worth);
  // The trip and area blocks above carry the stops and the quoted facts, so the
  // pack's own "Good to know" keeps only what they do not: riders' notes and groups.
  const moreWorth = worth === null || libraryRide === undefined ? worth : { ...worth, goodToKnow: [], stops: [] };
  const libraryPlace = libraryRide?.kind === "area" ? (libraryRide.place ?? null) : null;
  const libraryDirections = libraryPlace === null
    ? null
    : directionsToPlaceUrl(libraryPlace, deviceUserAgent());

  function exportGpx(): void {
    const xml = buildPlannedRouteGpx({ title: entry.name, geometry: entry.geometry, ...(entry.credit === undefined ? {} : { credit: entry.credit }) });
    downloadExport(new TextEncoder().encode(xml), exportFilename(entry.name, "planned-route"));
  }

  /** Keep a copy in My rides and stay here: the ride page is for reading. */
  async function saveRide(): Promise<void> {
    if (onSave === undefined) return;
    await onSave(entry);
    setSaved(true);
    setStatus("Saved to My rides.");
  }

  const visual = (
    <>
      {libraryPlace !== null ? (
          <RoadLocationMap
            anchor={[libraryPlace.lon, libraryPlace.lat]}
            name={entry.name}
            {...(mapboxToken === undefined ? {} : { token: mapboxToken })}
            {...(map === undefined ? {} : { live: map })}
          />
        ) : map !== undefined && !(entry.referenceTrack === true && entry.bounds === null && lineHasNoPoints(entry)) ? (
          <ExploreMap {...map} entries={[entry]} highlightedId={entry.id} onOpen={() => undefined} tools="recentre" />
        ) : staticMapUrl !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- a remote static map; next/image would proxy it.
          <img className="og-route-detail__map-image" src={staticMapUrl} alt={`${entry.name} on a map`} width={640} height={400} />
        ) : mapLine.length >= 2 ? (
          // No basemap on this device: the ride's own line takes the map's place
          // rather than a sentence about a missing picture.
          <RouteLinePreview line={mapLine} name={entry.name} />
        ) : (
          <div className="og-map-preview-unavailable" role="img" aria-label={`${entry.name} map preview`}>
            <span className="og-map-preview-unavailable__glyph" aria-hidden="true">⌖</span>
            <span>{entry.referenceTrack === true ? "No map position for this ride" : "Map preview unavailable"}</span>
          </div>
        )}
    </>
  );
  const worthPart = (
    <>
      {worth === null ? null : <RideWorth worth={libraryRide?.kind === "area" ? { ...worth, truth: worth.truth.filter((line) => line.key !== "track" && line.key !== "legal") } : worth} />}
    </>
  );
  const words = next && entry.libraryDetail !== undefined ? rideWords(entry.libraryDetail) : null;
  /* The group post usually opens with the same words; say them once.
     "104 mi route" is the catalog's filler for a ride with no blurb: the distance already says it. */
  const summary = words !== null ? words.about : repeatsStory(entry.summary, entry.story?.description) || /^[\d,.]+ mi route$/.test(entry.summary.trim()) ? null : entry.summary;
  // The rating already names the source in the heading, so who made the ride is said with the rest about it.
  const creditBelow = words !== null && words.rating !== null;
  const credits = <><RideCreditLine credit={entry.credit} /><AlsoOnLine primary={entry.credit} alsoOn={entry.alsoOn} />{provenanceSource === "" ? null : <p className="og-ride-credit">{provenanceSource}</p>}</>;
  const aboutPart = (
    <>
      {next ? (summary === null && !creditBelow ? null : <section><h2>About this ride</h2>{summary === null ? null : <p>{summary}</p>}{creditBelow ? credits : null}</section>) : summary === null ? null : <p className="og-route-detail__summary">{summary}</p>}

      {/* L7: a trip's days and sections, its fuel and camps. L8: a trail area's
          permit and season. The rest of "Good to know" is the pack's own. */}
      {libraryRide === undefined ? null : libraryRide.kind === "trip" ? (
        <>
          <LibraryTripDays route={libraryRide} summary={entry.summary} />
          <LibraryTripStops stops={libraryRide.stops} />
          <LibraryFacts facts={libraryRide.facts} title="Good to know" />
        </>
      ) : libraryRide.kind === "area" ? (
        <LibraryFacts facts={libraryRide.facts} title="Ride here" />
      ) : null}
      {worth === null || entry.libraryDetail === undefined ? null : <RideMore worth={moreWorth ?? worth} detail={entry.libraryDetail} heading={libraryRide === undefined ? undefined : "More from the library"} />}

      {entry.story === undefined ? null : <RouteStory story={entry.story} routeName={entry.name} credit={entry.credit} />}
    </>
  );
  const variantsPart = (
    <>
      {variants.length > 0 ? (
        <section className="og-route-detail__variants" aria-label="Other versions of this ride">
          <h2>Other versions</h2>
          <ul>
            {variants.map((variant) => (
              <li key={variant.id}>
                <Link href={`/explore/${encodeURIComponent(variant.id)}`}>
                  <strong>{variant.label ? `${variant.label} · ` : ""}{variant.name}</strong>
                  <span>{formatDistance(variant.distanceKm)} · {variant.copyCount} {variant.copyCount === 1 ? "version" : "versions"}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
  const elevationPart = (
    <>
      {elevation === null ? null : (
        <section className="og-route-detail__elevation" aria-label="Elevation">
          <h2>Elevation</h2>
          <dl className="og-route-detail__elevation-facts">
            <div><dt>Climb</dt><dd>{feet(elevation.climbMeters)}</dd></div>
            <div><dt>Descent</dt><dd>{feet(elevation.descentMeters)}</dd></div>
            <div><dt>Highest point</dt><dd>{feet(elevation.highPointMeters)}</dd></div>
          </dl>
        </section>
      )}
    </>
  );
  const roadsPart = (
    <>
      {noMatchedRoads ? null : (
        <section className="og-route-detail__roads" aria-labelledby="roads-on-this-ride-title">
          <div className="og-route-detail__roads-head">
            <div>
              <h2 id="roads-on-this-ride-title">Roads on this ride</h2>
              {entry.roadSummary === undefined ? null : (
                <p className="og-route-detail__coverage">{roadCoverageCopy(entry.roadSummary)}</p>
              )}
              <p className="og-route-detail__surface-summary">{routeSurfaceLabel(entry.roadSummary ?? {
                roads: [],
                totalKm: 0,
                matchedKm: 0,
                unmatchedKm: 0,
                coveragePercent: 0,
                unverifiedRoadCount: 0,
              })}</p>
            </div>
          </div>
          <ul className="og-route-detail__roads-list" aria-label="Roads on this ride">
            {entry.roadDetails.map((road) => (
              <li key={road.entity.id} className="og-route-detail__road-row">
                <button
                  type="button"
                  className="og-route-detail__road-open"
                  onClick={() => setSelectedRoad(road)}
                  aria-label={`Open ${road.entity.name} road details`}
                >
                  <span>
                    <strong>{road.entity.name}</strong>
                    <span className="og-route-detail__road-meta">
                      {formatMiles(road.summary.distanceKm * 1000)} · {road.summary.percentage.toFixed(0)}% of route
                    </span>
                  </span>
                  {surfaceChip(road.summary.surfaceAssessment ?? surfaceAssessmentForRoad(road))}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
  const provenancePart = (
    <>
      {entry.provenanceDetail === undefined && !entry.provenance.includes(" · ") && !(next && worth?.quality) ? null : (
          <details className="og-route-detail__provenance-detail">
            <summary>Where this route came from</summary>
            {entry.provenance.includes(" · ") ? <p>From the file: {entry.provenance}</p> : null}
            {entry.provenanceDetail === undefined ? null : <p>{entry.provenanceDetail}</p>}
            {next && worth?.quality ? <p>“{worth.quality}” is the library’s own score, from its sources. Not a rider vote.</p> : null}
          </details>
        )}
    </>
  );
  // A trail area is ridden to, and a ride with no line of ours is read at its source.
  const ridesHere = !(libraryRide?.kind === "area" && libraryDirections !== null && libraryPlace !== null) && !(entry.referenceTrack === true && entry.geometry.length < 2);
  const placeAction = libraryRide?.kind === "area" && libraryDirections !== null && libraryPlace !== null ? (
          // A trail area is a place to ride to: the device's maps app takes the
          // source's own point, because we have no checked line to it.
          <a
            className={next ? "og-next__go" : "og-primary"}
            data-testid="ride-to-trailhead"
            href={libraryDirections}
            target="_blank"
            rel="noopener noreferrer"
          >
            {directionsActionLabel(libraryPlace.precision)}
            <span className="sr-only"> (opens your maps app)</span>
          </a>
        ) : entry.referenceTrack === true && entry.geometry.length < 2 ? (
          // A library ride with no line of ours: the source's own page is the way on.
          entry.credit?.sourceUrl === undefined ? null : (
            <a className={next ? "og-next__go" : "og-primary"} data-testid="ride-source-link" href={entry.credit.sourceUrl} target="_blank" rel="noopener noreferrer">
              See it on {entry.credit.sourceName.split(" — ")[0]}
              <span className="sr-only"> (opens the original in a new tab)</span>
            </a>
          )) : null;

  if (next) {
    const live = map !== undefined && libraryPlace === null && !(entry.referenceTrack === true && entry.bounds === null && lineHasNoPoints(entry));
    const ridable = ridesHere;
    const startsHere = ridable && libraryRide?.kind !== "area" && onRideToStart !== undefined;
    const open = (ride: CatalogEntry = entry): Promise<void> | void => (toStartLabel === null ? onUse(ride) : onUse(ride, { fromAfar: toStartMeters }));
    const farStart = !startsHere || toStartLabel === null ? null : `${toStartLabel.replace(/^.* · /, "")} away. Start guides you there first.`;
    // A followed track was never planned on today's roads: said right under Start, where the rider decides.
    const trackYear = entry.libraryDetail?.track.year ?? null;
    const unchecked = !ridable || entry.referenceTrack !== true ? null
      : `${trackYear === null ? "A shared track" : `Track from ${trackYear}`}: some roads may have changed since.`;
    // One road in the authorities' words; several, or one with a way around it, in short. "The road" has them all.
    const short = stopping.length > 1 || gate.around != null ? stopsInShort(stopping) : null;
    const stops = !ridable || stopping.length === 0 ? null
      : `${short ?? noticeText(stopping[0]!)}${gate.around == null ? "" : ` A way around ${aroundCost(gate.around)}.`}`;
    const note = [farStart, unchecked].filter((part) => part !== null).join("\n");
    const curves = rideFacts.find((fact) => fact.key === "curvature")?.text ?? null;
    return (
      <RidePage entry={entry} line={mapLine} rating={words?.rating ?? null} kind={[libraryEyebrow, words?.setting ?? ""].filter((part) => part !== "").join(" · ")} surface={surfaceFact ?? unmeasuredSurface(entry.libraryDetail?.facts.surface.value)} curves={curves} away={farStart === null ? startDistance : null}
        back={{ href: exploreReturnHref(entry.id), label: "Back to the Library" }} backScroll={!listKnowsPosition}
        map={live ? map : null} stillMap={visual}
        credit={creditBelow ? null : credits}
        share={<ShareRouteButton name={entry.name} round />}
        primary={!ridable ? placeAction : (
          <button type="button" className="og-next__go" data-testid={startsHere ? "ride-page-start" : "ride-this"} aria-busy={busy === "start"} disabled={busy !== null || !fullGeometry}
            aria-describedby={[stops === null ? "" : "ride-page-warning", note === "" ? "" : "ride-page-note"].filter((part) => part !== "").join(" ") || undefined}
            onClick={() => void runAction("start", () => start(startsHere ? onRideToStart : open))}>
            {busy === "start" ? lineCheck === "checking" ? "Checking the roads…" : "Getting it ready…" : startsHere ? "Start" : entry.referenceTrack === true ? "Follow this track" : "Ride this"}
          </button>
        )}
        save={canSave && ridable ? (
          <button type="button" className="og-next__square" data-testid="ride-page-save" aria-pressed={saved} aria-label={saved ? "Saved to your library" : "Save this ride"} disabled={busy !== null}
            onClick={() => { if (!saved) void runAction("save", saveRide); }}><Icon name="save" /></button>
        ) : null}
        warning={stops}
        note={note === "" ? null : note}
        farStart={farStart !== null}
        ways={tripWays}
        approach={farStart === null || riderOrigin === undefined || mapLine[0] === undefined || !fullGeometry ? null
          : <ApproachChoices entryId={entry.id} rider={{ lon: riderOrigin[0], lat: riderOrigin[1] }} start={mapLine[0]} bike={approachBike}
            end={homeFrom(mapLine, riderOrigin)} onLines={setTripLines} rideSeconds={entry.estimatedTimeMinutes === undefined || !Number.isFinite(entry.estimatedTimeMinutes) ? null : entry.estimatedTimeMinutes * 60} />}
        problem={saved ? null : status}
        overlay={<>{gate.question === null ? null : <RoadGate question={gate.question} around={gate.around} />}{selectedRoad !== null ? <RoadDetailSheet road={selectedRoad} onClose={() => setSelectedRoad(null)} /> : null}</>}
      >
        {fullGeometry ? <RideClimbs entry={entry} source={registry.elevationProfile} /> : null}
        <RoutePreparationSection variant="brief" preparation={preparation} />
        {libraryRide?.kind === "area" ? null : <RideRoad truth={truth} worth={worth} notices={notices} />}
        {fullGeometry ? <RideGas entry={entry} source={mapLayersSource} usableRangeMiles={fuelUsableMiles} /> : null}
        {aboutPart}
        {roadsPart}
        {variantsPart}
        {entry.source === "catalog" ? <RouteCommunity routeId={entry.id} /> : null}
        {startsHere ? <button type="button" className="og-next__row" data-testid="ride-page-open" disabled={busy !== null || !fullGeometry} onClick={() => void runAction("use", () => open())}>
          <Icon name="draw" />{busy === "use" ? "Opening…" : "Change stops or see other rides"}</button> : null}
        {canExport ? <button type="button" className="og-next__row" disabled={busy !== null} onClick={exportGpx}><Icon name="file" />Export GPX</button> : null}
        {fullGeometry && (entry.source === "personal" || entry.source === "import") ? <ShareWithEveryone name={entry.name} geometry={entry.geometry} /> : null}
        {entry.source === "catalog" ? <RemoveRoute routeId={entry.id} name={entry.name} /> : null}
        {entry.region.trim().length === 0 ? null : <p className="og-route-detail__region">{entry.region}</p>}
        {provenancePart}
      </RidePage>
    );
  }

  return (
    <main id="main" className="og-route-detail">
      <header className="og-route-detail__header">
        <div className="og-route-detail__heading">
          {libraryEyebrow === "" ? null : <p className="og-eyebrow og-worth__eyebrow" data-testid="worth-eyebrow">{libraryEyebrow}</p>}
          <h1>{entry.name}</h1>
        </div>
        <RideCreditLine credit={entry.credit} />
        <AlsoOnLine primary={entry.credit} alsoOn={entry.alsoOn} />
        {rideFacts.length === 0 ? null : (
          <dl className="og-route-detail__facts" data-testid="route-facts">
            {rideFacts.map((fact) => {
              const stat = statOf(fact);
              // One reading per number: when the short value is already the
              // whole fact ("77 mi"), the spoken copy would say it twice. Only
              // a value that drops words gets the full sentence alongside it.
              const needsSpokenCopy = fact.text !== stat.value;
              return (
                <div key={fact.key} className="og-route-detail__stat" data-stat={fact.key}>
                  <dt>{stat.label}</dt>
                  <dd {...(fact.note === undefined ? {} : { title: fact.note })}>
                    <span className="og-route-detail__stat-value" {...(needsSpokenCopy ? { "aria-hidden": "true" } : {})}>{stat.value}</span>
                    {needsSpokenCopy ? <span className="og-route-detail__fact og-visually-hidden">{fact.text}</span> : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
        {/* The truth under the four numbers: known surface miles, the bike's
            fit, whether anyone checked closures, and fuel only when the ride is
            longer than the tank. Unknown reads as unknown. A trail area is a
            place, not a line, so its facts block carries the truth instead. */}
        {libraryRide?.kind === "area" ? null : (
          <>
            <RideTruthLines truth={truth} fuel={fuel} riderReports={false} />
            {notices.map((notice) => <p key={notice.message} className="og-truth__line" data-truth="notice">{noticeText(notice)}</p>)}
          </>
        )}
        {showHeaderMeta ? (
          <p className="og-route-detail__meta" data-testid="route-meta">
            {startDistance === null ? null : (
              <span data-testid="route-start-distance">{startDistance}</span>
            )}
            {startDistance === null || provenanceSource === "" ? null : " · "}
            {provenanceSource}
          </p>
        ) : null}
      </header>

      {/* The route where it is comes next, then the one commitment: a rider
          decides with the map and the line, in that order. */}
      <div className="og-route-detail__body">
        <div className="og-route-detail__visual">
        {/* Back floats above the map on phones, with a full-size touch target. */}
        <Link className="og-route-detail__back" href={exploreReturnHref(entry.id)} scroll={!listKnowsPosition} aria-label="Back to Explore">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </Link>

          <span className="og-route-detail__map-title" aria-hidden="true">{entry.name}</span>
      <section className="og-route-detail__map" aria-label="Map preview">
        {/* The route where it is: a live map to pan, else a map image. A trail
            area is a place, not a line, so its pin leads instead. */}
        {visual}

            </section>
        </div>
        <div className="og-route-detail__content">
      {/* ONE action a rider takes on this page: it opens the ride ready to
          start. Saving and sharing sit beside it as the quiet choices, together
          on their own row so the commitment is the only thing that stands out. */}
      {fullGeometry && libraryRide?.kind !== "area" ? (
        <p className="og-route-detail__action-hint" id="route-open-hint">{toStartLabel === null ? "Opens on the map. You choose when to start." : "Opens on the map. Start takes you to the start first."}</p>
      ) : null}
      <section className="og-route-detail__actions" aria-label="Route actions">
        {!ridesHere ? placeAction : (
          <button
            type="button"
            className="og-primary"
            data-testid="ride-this"
            aria-describedby={fullGeometry ? "route-open-hint" : undefined}
            aria-busy={busy === "use"}
            disabled={busy !== null || !fullGeometry}
            onClick={() => void runAction("use", () => (toStartLabel === null ? onUse(entry) : onUse(entry, { fromAfar: toStartMeters })))}
          >
            {busy === "use" ? "Getting this ride ready…" : entry.referenceTrack === true ? "Follow this track" : "Ride this"}
          </button>
        )}
        <div className="og-route-detail__alternates">
          {canSave && libraryRide?.kind !== "area" ? (
            // Already saved is a state, not a dead end: the button keeps its
            // focus and says what it did rather than going grey under the thumb.
            <button
              type="button"
              className="og-secondary"
              aria-pressed={saved}
              disabled={busy !== null}
              onClick={() => {
                if (saved) return;
                void runAction("save", saveRide);
              }}
            >
              {saved ? "Saved" : "Save"}
            </button>
          ) : null}
        </div>
      </section>

      {onRideToStart !== undefined && toStartLabel !== null ? (
        <button
          type="button"
          className="og-secondary og-route-detail__to-start"
          data-testid="ride-to-start"
          disabled={busy !== null || !fullGeometry}
          onClick={() => void runAction("approach", () => onRideToStart(entry))}
        >
          {busy === "approach" ? "Finding the way to the start…" : toStartLabel}
        </button>
      ) : null}

      {status !== null ? <p className="og-route-detail__status" role="status">{status}</p> : null}

      {worthPart}

      {aboutPart}

      {variantsPart}

      <RoutePreparationSection variant="brief" preparation={preparation} />

      {elevationPart}

      {roadsPart}

      {entry.source === "catalog" ? <RouteCommunity routeId={entry.id} /> : null}

      {/* Taking the ride elsewhere is a quieter job than riding it: the file for
          a device, and the public listing for a shared ride. */}
      <section className="og-route-detail__take-away" aria-label="Take this ride with you">
        <h2>Take it with you</h2>
        <div className="og-route-detail__alternates">
          {canExport ? <button type="button" className="og-secondary" disabled={busy !== null} onClick={exportGpx}>Export GPX</button> : null}
          <ShareRouteButton name={entry.name} />
          {fullGeometry && (entry.source === "personal" || entry.source === "import") ? <ShareWithEveryone name={entry.name} geometry={entry.geometry} /> : null}
        </div>
      </section>

      {entry.source === "catalog" ? <RemoveRoute routeId={entry.id} name={entry.name} /> : null}
        </div>
      </div>
      {/* Credits close the page: who made the place the ride goes through, and
          — one press away — what produced its line (09 §6 step 8). */}
      <footer className="og-route-detail__credits" aria-label="Route credits">
        {entry.region.trim().length === 0 ? null : (
          <p className="og-route-detail__region">{entry.region}</p>
        )}
        {provenancePart}

      </footer>
      {selectedRoad !== null ? <RoadDetailSheet road={selectedRoad} onClose={() => setSelectedRoad(null)} /> : null}
    </main>
  );
}
