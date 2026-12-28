"use client";

import { type ExploreMapConfig } from "@/ui/explore/ExploreMap";
import { Icon } from "@/ui/next/icons";
import { RidePage } from "@/ui/next/RidePage";
import { RoadLooks } from "@/ui/planner/RoadLooks";
import { RideClimbs, RideGas, RideRoad } from "@/ui/next/RidePageDetails";
import { WaterOnRide } from "@/ui/water/WaterOnRide";
import { rideWords } from "@/application/route-library/ride-words";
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
import {
  prepareRoute,
  type RoutePreparation,
  type RoutePreparationContext,
} from "@/application/preparation/prepare-route";
import { thinLine, TRAFFIC_CORRIDOR_POINTS } from "@/application/preparation/planner-context";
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
import { estimatedRideMinutes } from "@/application/explore/ride-time-estimate";
import { ApproachChoices } from "@/ui/next/ApproachChoices";
import { useLineCheck } from "@/ui/explore/use-line-check";
import { RoadGate, aroundCost } from "@/ui/next/RoadGate";
import { useRoadGate } from "@/ui/next/useRoadGate";
import { libraryWorth, RideMore, worthEyebrow } from "@/ui/explore/RideWorth";
import { RouteStory } from "@/ui/explore/RouteStory";
import { routeFacts } from "@/ui/explore/route-facts";
import { surfaceReportAge } from "@/ui/explore/surface-report-copy";
import { usableRangeMiles } from "@/application/ride-session/fuel-ahead";
import {
  storedRideTruth,
  type RideTruthBike,
} from "@/application/planner/ride-truth";


export interface RouteDetailProps {
  readonly entry: CatalogEntry;
  readonly variants?: readonly CatalogVariantSummary[];
  /**
   * Open the ride on the map to start it. `fromAfar` is the metres to its start when the rider is
   * far from its start: Start then routes them to the start first.
   */
  readonly onUse: (entry: CatalogEntry, options?: { readonly fromAfar?: number; readonly addStop?: boolean }) => Promise<void> | void;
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
function lineHasNoPoints(entry: CatalogEntry): boolean {
  return entry.geometry.length === 0 && (entry.previewGeometry ?? []).length === 0;
}

function UnknownMetric({ label }: { readonly label: string }) {
  return <span aria-label={`${label} unknown`}>—</span>;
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
function ShareRouteButton({ name }: { readonly name: string }) {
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
      <button type="button" className="og-next__round" data-testid="route-share" aria-label={`Share ${name}`} onClick={() => void share()}><Icon name="share" /></button>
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
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Whether the way back leads to a list that knows where to stand: the list
  // restores that offset itself, so the router must not scroll it to the top.
  const [listKnowsPosition] = useState(() => peekListPosition() !== null);
  const [selectedRoad, setSelectedRoad] = useState<CatalogRoadDetail | null>(null);
  const [, setWeatherRefresh] = useState(0);
  const [, setTrafficRefresh] = useState(0);
  // A rider who already let OpenGravel see their location does not get asked
  // again; without it the start distance is simply absent.
  const { origin: riderOrigin } = useRiderOrigin();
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

  const fuelUsableMiles = usableRangeMiles(activeBike?.fuelRangeMiles, activeBike?.reserveMiles);

  const startDistance = riderOrigin === undefined ? null : startDistanceLabel(distanceToStartKm(riderOrigin, entry));
  // The header says the two things a rider decides with: how far the start is,
  // and where the route came from. Everything else waits below (§7 copy).
  // A credited route names its author and source in the credit line instead.
  const provenanceSource = entry.credit === undefined ? provenanceSourceName(entry.provenance) : "";
  const toStartMeters = riderOrigin === undefined ? Number.NaN : distanceToStartKm(riderOrigin, entry) * 1000;
  const toStartLabel = approachLabel(toStartMeters);
  // The bike the ways there must suit (#532), read once: a new object each render would ask the router again.
  const approachBike = useMemo(() => bikeLimits?.() ?? null, [bikeLimits]);
  const [ways, setWays] = useState<readonly (readonly Coordinate[])[]>([]);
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
  const gate = useRoadGate(fullGeometry && entry.libraryDetail?.kind !== "area" ? entry.geometry : null, rideIntent);
  const truth = storedRideTruth({
    check: lineCheck,
    surfaceSummary: entry.surfaceSummary,
    distanceMeters: entry.distanceKm === null ? null : entry.distanceKm * 1000,
    bike: activeBike ?? undefined,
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
    void downloadExport(new TextEncoder().encode(xml), exportFilename(entry.name, "planned-route"))
      .catch(() => setStatus("The GPX file could not be saved."));
  }

  /** Keep a copy in My rides and stay here: the ride page is for reading. */
  async function saveRide(): Promise<void> {
    if (onSave === undefined) return;
    await onSave(entry);
    setSaved(true);
    setStatus("Saved to your Library.");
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
  const words = entry.libraryDetail !== undefined ? rideWords(entry.libraryDetail) : null;
  /* The group post usually opens with the same words; say them once.
     "104 mi route" is the catalog's filler for a ride with no blurb: the distance already says it. */
  const summary = words !== null ? words.about : repeatsStory(entry.summary, entry.story?.description) || /^[\d,.]+ mi route$/.test(entry.summary.trim()) ? null : entry.summary;
  // The rating already names the source in the heading, so who made the ride is said with the rest about it.
  const creditBelow = words !== null && words.rating !== null;
  const credits = <><RideCreditLine credit={entry.credit} /><AlsoOnLine primary={entry.credit} alsoOn={entry.alsoOn} />{provenanceSource === "" ? null : <p className="og-ride-credit">{provenanceSource}</p>}</>;
  const aboutPart = (
    <>
      {(summary === null && !creditBelow ? null : <section><h2>About this ride</h2>{summary === null ? null : <p>{summary}</p>}{creditBelow ? credits : null}</section>)}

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
      {entry.provenanceDetail === undefined && !entry.provenance.includes(" · ") && !(worth?.quality) ? null : (
          <details className="og-route-detail__provenance-detail">
            <summary>Where this route came from</summary>
            {entry.provenance.includes(" · ") ? <p>From the file: {entry.provenance}</p> : null}
            {entry.provenanceDetail === undefined ? null : <p>{entry.provenanceDetail}</p>}
            {worth?.quality ? <p>“{worth.quality}” is the library’s own score, from its sources. Not a rider vote.</p> : null}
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
            className="og-next__go"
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
            <a className="og-next__go" data-testid="ride-source-link" href={entry.credit.sourceUrl} target="_blank" rel="noopener noreferrer">
              See it on {entry.credit.sourceName.split(" — ")[0]}
              <span className="sr-only"> (opens the original in a new tab)</span>
            </a>
          )) : null;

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
  const rideMinutes = entry.estimatedTimeMinutes ?? estimatedRideMinutes(entry.distanceKm);
  const curves = rideFacts.find((fact) => fact.key === "curvature")?.text ?? null;
  return (
    <RidePage entry={entry} line={mapLine} rating={words?.rating ?? null} kind={[libraryEyebrow, words?.setting ?? ""].filter((part) => part !== "").join(" · ")} surface={surfaceFact ?? unmeasuredSurface(entry.libraryDetail?.facts.surface.value)} curves={curves} away={farStart === null ? startDistance : null}
      back={{ href: exploreReturnHref(entry.id), label: "Back to the Library" }} backScroll={!listKnowsPosition}
      map={live ? map : null} stillMap={visual}
      credit={creditBelow ? null : credits}
      share={<ShareRouteButton name={entry.name} />}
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
      stop={!startsHere ? null : <button type="button" className="og-next__pill og-next__to" data-testid="ride-page-add-stop" disabled={busy !== null || !fullGeometry}
        onClick={() => void runAction("use", () => onUse(entry, { addStop: true, ...(toStartLabel === null ? {} : { fromAfar: toStartMeters }) }))}><Icon name="search" /><span>Add a stop</span></button>}
      approach={farStart === null || riderOrigin === undefined || mapLine[0] === undefined || !fullGeometry ? null
        : <ApproachChoices entryId={entry.id} rider={{ lon: riderOrigin[0], lat: riderOrigin[1] }} start={mapLine[0]} end={mapLine.at(-1)} bike={approachBike} onLines={setWays}
            rideSeconds={rideMinutes === null ? null : rideMinutes * 60} />}
      ways={ways}
      problem={saved ? null : status}
      overlay={<>{gate.question === null ? null : <RoadGate question={gate.question} around={gate.around} />}{selectedRoad !== null ? <RoadDetailSheet road={selectedRoad} onClose={() => setSelectedRoad(null)} /> : null}</>}
    >
      {fullGeometry ? <RideClimbs entry={entry} source={registry.elevationProfile} /> : null}
      <RoutePreparationSection variant="brief" preparation={preparation} />
      {libraryRide?.kind === "area" ? null : <RideRoad truth={truth} worth={worth} notices={notices} water={fullGeometry ? <WaterOnRide line={entry.geometry} /> : null} />}
      {fullGeometry && libraryRide?.kind !== "area" ? <RoadLooks routeId={entry.id} line={entry.geometry} distanceMeters={entry.distanceKm === null ? undefined : entry.distanceKm * 1000} /> : null}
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
