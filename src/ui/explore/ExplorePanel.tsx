"use client";

import { creditText } from "@/domain/ride/credit";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PA_RIDING_AREAS, parsePaRidingArea } from "@/application/explore/riding-areas";
import { staticRouteMapUrl } from "@/application/map/static-map";

import { AppBar } from "@/ui/nav/AppBar";
import { LibraryTabs, RowMiles } from "@/ui/next/LibraryTabs";
import { useUiLayout } from "@/ui/stores/ui-layout";
import { AppMenu } from "@/ui/nav/AppMenu";
import { useResolvedTheme } from "@/ui/appearance/use-appearance";
import { ExploreMap, type ExploreMapConfig } from "@/ui/explore/ExploreMap";
import { filterRows, sortBest, type LibraryChip, type RouteLibrary, type ViewBounds } from "@/application/route-library/client";
import { narrowed, resultsTitle, ridesNear, searchRows, type ResultsFilter } from "@/application/route-library/discover";
import { RoutesHome, RoutesResults, type Narrow } from "@/ui/explore/RoutesFind";
import { LibraryChips, LibraryRows, useIsPhone } from "@/ui/explore/RoutesList";
import { RoutesMap } from "@/ui/explore/RoutesMap";
import type { MapView } from "@/ui/explore/routes-overlay";
import { RouteLinePreview } from "@/ui/explore/RouteLinePreview";
import { RideCardFacts } from "@/ui/explore/RideCardFacts";
import { awayLabel } from "@/ui/explore/rider-distance";
import { rememberListPosition, takeListPosition } from "@/ui/explore/list-position";
import { RideRoadOpenings } from "@/ui/explore/RideRoadOpenings";
import { RideTimeLens } from "@/ui/explore/RideTimeLens";
import { ThingsFeed, type ThingsFeedProps } from "@/ui/explore/ThingsFeed";
import { RoadLocationMap } from "@/ui/explore/RoadLocationMap";
import { WeekendPicks } from "@/ui/explore/WeekendPicks";
import { localDateValue, type RideTimeLens as TimeLens } from "@/application/explore/time-lens";
import { haversine } from "@/domain/geometry/analysis";
import { useBackCloses } from "@/ui/hooks/use-back-closes";
import { readLastPlace, rememberLastPlace } from "@/ui/stores/last-place";
import { useDialogFocus } from "@/ui/hooks/use-dialog-focus";
import type { WeekendPickBike } from "@/application/explore/weekend-picks";


import type { CatalogEntry, CatalogSource } from "@/application/explore/catalog";
import { formatDistance } from "@/application/planner/measurements";
import {
  filterRoadCandidates,
  roadDiscoverySliceLabel,
  type RoadCandidate,
  type RoadDiscoverySlice,
  type RoadSurfaceFilter,
} from "@/application/roads/discovery";
import type { RoadEvidenceRecord } from "@/application/roads/road-evidence";
import { surfaceEvidenceFromRoadEvidence } from "@/application/roads/surface-evidence";
import { surfaceReportAge } from "@/ui/explore/surface-report-copy";
import {
  distanceToStartKm,
  filterAndSortCatalog,
  parseExploreQuery,
  serializeExploreQuery,
  type DistanceBucket,
  type ExploreQuery,
  type ExploreSort,
} from "@/application/explore/query";

export interface ExplorePanelProps {
  /** How Things learns the planned start and starts a ride there. */
  readonly things?: ThingsFeedProps;
  readonly entries: readonly CatalogEntry[];
  readonly roadCandidates?: readonly RoadCandidate[];
  readonly initialQuery?: ExploreQuery;
  /** The route map beside the list (UX rework phase 5); absent renders the list alone. */
  readonly map?: ExploreMapConfig & { readonly onOpen: (entryId: string) => void };
  /** A public Mapbox token: cards then show the route on a real map image. */
  readonly mapboxToken?: string;
  /** The active garage bike, for the weekend strip's mix rule. */
  readonly weekendBike?: WeekendPickBike | null;
  /** Routes the rider asked Explore not to show. */
  readonly hiddenIds?: ReadonlySet<string>;
  /** The national ride library, once loaded. Absent or null renders Explore as it was. */
  readonly library?: RouteLibrary | null;
  /** The catalog did not come: say so above the rider's own rides, with a way to ask again (#521). */
  readonly catalogFailed?: { readonly onRetry: () => void };
}

/**
 * The source of a result, in one honest phrase per source.
 *
 * `catalog` is a ride published on Explore itself, so it says "From Explore" —
 * the place the rider is reading it — rather than naming the store it is kept
 * in. It stays distinct from the rider's own saved and imported rides in both
 * the card and the source filter.
 */
const SOURCE_LABEL: Readonly<Record<CatalogSource, string>> = {
  catalog: "From Explore",
  personal: "Yours",
  import: "Imported",
};

/** Rides drawn in the list at first, and added by each "Show more". */
const EXPLORE_PAGE_SIZE = 20;

function queryWith(query: ExploreQuery, patch: Partial<ExploreQuery>): ExploreQuery {
  const next = { ...query, ...patch };
  return next;
}

function RoutePreview({ entry, mapboxToken }: { readonly entry: CatalogEntry; readonly mapboxToken?: string | undefined }) {
  // The route on a real map, so a rider sees where it is: towns, roads, terrain.
  // A night list gets the dark image, never a daylight one under dark chrome.
  const night = useResolvedTheme() === "night";
  // A map this small is mud; the redesign's rows show the ride's own line instead, as large as it fits.
  const next = useUiLayout() === "next";
  const mapUrl = mapboxToken === undefined || next
    ? null
    // Square maps keep the full route framed inside the compact thumbnail.
    : staticRouteMapUrl(entry.previewGeometry ?? entry.geometry, { token: mapboxToken, width: 256, height: 256, night });
  // No signal, no map image: the route's own line stands in for a broken picture.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (mapUrl !== null && mapUrl !== failedUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a remote static map, sized by CSS; next/image would proxy it.
      <img
        className="og-explore-card__preview og-explore-card__preview--map"
        src={mapUrl}
        alt={`${entry.name} on a map`}
        onError={() => setFailedUrl(mapUrl)}
        loading="lazy"
        decoding="async"
        width={256}
        height={256}
      />
    );
  }
  // No basemap on this device: the ride's own line still leads the card, in the
  // same compact thumbnail a map image fills. The shape is the route, not a map.
  const line = entry.previewGeometry ?? entry.geometry;
  if (line.length >= 2) {
    return <RouteLinePreview line={line} name={entry.name} className="og-explore-card__preview og-routes__shape" square={next} />;
  }
  return (
    <div
      className="og-explore-card__preview og-map-preview-unavailable"
      role="img"
      aria-label={`${entry.name} geographic route preview`}
    >
      <span className="og-map-preview-unavailable__glyph" aria-hidden="true">⌖</span>
      <span>Map preview unavailable</span>
    </div>
  );
}

/**
 * One ride in a list (design system v2 §4).
 *
 * Compact route rows keep the preview beside a two-line title, a facts line
 * and a source caption. The entire row opens the ride.
 */
function RouteCard({
  entry,
  onHighlight,
  mapboxToken,
  awayKm,
}: {
  readonly entry: CatalogEntry;
  readonly onHighlight?: (entryId: string | null) => void;
  readonly mapboxToken?: string | undefined;
  /** Kilometres from the rider to the start, once their location is known. */
  readonly awayKm?: number | undefined;
}) {
  const away = awayKm === undefined ? null : awayLabel(awayKm);
  // Distance, ride time and road character fit on one scanning line; the
  // distance to the start lives with the source caption. A fact the
  // catalog does not know is left out rather than printed on every card: the
  // honest-unknown rule forbids claiming a value, not saying "unknown" sixteen
  // times down a list.
  //
  // The surface evidence arrives as "Mostly paved · 2.1 mi gravel". On the card
  // the middot is the line's own separator, so that fact keeps its two halves
  // as a comma rather than introducing another separator.
  const next = useUiLayout() === "next";
  const teaser = entry.storyTeaser;
  // Who shared it is the one thing a rider needs from the story on a card; the
  // comment and photo counts are on the ride page, where the story itself is.
  const baseByline = entry.credit !== undefined
    ? creditText(entry.credit)
    : teaser === undefined
    ? null
    : teaser.sharedBy === undefined
      ? `From ${teaser.sourceName}`
      : `Shared by ${teaser.sharedBy}`;
  const alsoOnNames = [...new Set((entry.alsoOn ?? []).map((other) => other.sourceName))];
  const byline = alsoOnNames.length === 0 || baseByline === null ? baseByline : `${baseByline} · also on ${alsoOnNames.join(", ")}`;
  const versionCount = Math.max(entry.variantCount ?? 0, entry.exportCount ?? 0);
  const versions = versionCount > 1 ? `${versionCount} versions` : null;
  return (
    <li
      className="og-explore-card og-explore-card--ride"
      // A mouse only: iOS drops the tap when the page redraws under a finger, so the ride never opened.
      onPointerEnter={onHighlight === undefined ? undefined : (event) => { if (event.pointerType === "mouse") onHighlight(entry.id); }}
      onPointerLeave={onHighlight === undefined ? undefined : (event) => { if (event.pointerType === "mouse") onHighlight(null); }}
      onFocus={onHighlight === undefined ? undefined : () => onHighlight(entry.id)}
      onBlur={onHighlight === undefined ? undefined : () => onHighlight(null)}
    >
      <Link
        className={mapboxToken === undefined ? "og-explore-card__link" : "og-explore-card__link og-explore-card__link--map"}
        href={`/explore/${encodeURIComponent(entry.id)}`}
        onClick={(event) => {
          // Remember where the rider was standing so the way back lands on this
          // card. A modified click opens its own tab and leaves the list alone.
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          rememberListPosition(window.scrollY, Date.now(), { routeId: entry.id, search: window.location.search });
        }}
      >
        <RoutePreview entry={entry} mapboxToken={mapboxToken} />
        <span className="og-explore-card__body">
          <strong className="og-explore-card__title">{entry.name}</strong>
          <RideCardFacts
            entry={entry}
            className="og-explore-card__facts"
            factClassName="og-explore-card__fact"
            durationClassName="og-explore-card__duration"
            row={next}
          />
          <span className="og-explore-card__credit">
            {away === null ? null : <span data-testid="explore-card-away">{away}</span>}
            <span className="og-explore-card__source" data-source={entry.source}>{SOURCE_LABEL[entry.source]}</span>
            {byline === null ? null : <span className="og-explore-card__byline">{byline}</span>}
            {versions === null ? null : <span className="og-explore-card__versions">{versions}</span>}
          </span>
        </span>
        {next ? <RowMiles meters={(entry.distanceKm ?? 0) * 1000} minutes={entry.estimatedTimeMinutes} timed /> : null}
      </Link>
    </li>
  );
}

function roadLengthLabel(lengthKm: number): string {
  return lengthKm > 0 ? formatDistance(lengthKm * 1000) : "—";
}

function roadSurfaceLabel(candidate: RoadCandidate): string {
  return candidate.surfaceValue === "unknown"
    ? "Surface unknown"
    : `Surface ${candidate.surfaceBand} · ${candidate.surfaceValue}`;
}

/**
 * Who reported a road's surface, in the words the report's own source uses.
 * The record carries a source key (`osm`, `recorded-ride`); the adapter beside
 * the aggregation owns the rider-facing name for it.
 */
function roadReportSource(record: RoadEvidenceRecord): string {
  return surfaceEvidenceFromRoadEvidence(record).sourceLabel ?? "Other reports";
}

function RoadCard({ candidate, onOpen, mapboxToken }: { readonly candidate: RoadCandidate; readonly onOpen: () => void; readonly mapboxToken?: string | undefined }) {
  return (
    <li className="og-explore-card og-road-discovery-card">
      <button
        type="button"
        className="og-explore-card__link og-road-discovery-card__button"
        onClick={onOpen}
        aria-label={`Open ${candidate.entity.name} road details`}
      >
        <RoadLocationMap anchor={candidate.geometry.length === 0 ? null : [candidate.geometry[0]!.lon, candidate.geometry[0]!.lat]} name={candidate.entity.name} token={mapboxToken} />
        <span className="og-explore-card__body">
          <span className="og-explore-card__topline">
            <span className="og-explore-card__source">Road</span>
            <span className="og-explore-card__distance">{roadLengthLabel(candidate.lengthKm)}</span>
          </span>
          <strong>{candidate.entity.name}</strong>
          {candidate.region === null || candidate.region === "" ? null : (
            <span className="og-explore-card__region">{candidate.region}</span>
          )}
          <span className="og-road-surface" data-surface-band={candidate.surfaceBand}>
            {roadSurfaceLabel(candidate)}
          </span>
          <span className="og-explore-card__why">{candidate.whyLine}</span>
        </span>
      </button>
    </li>
  );
}

function RoadDiscoveryDetailSheet({ candidate, onClose, map }: { readonly candidate: RoadCandidate; readonly onClose: () => void; readonly map?: ExploreMapConfig | undefined }) {
  const records = candidate.evidenceSummary.records.length > 0
    ? candidate.evidenceSummary.records
    : candidate.evidence;
  // One reading of the clock per open sheet, so every row's age is said from
  // the same moment.
  const [now] = useState(() => Date.now());
  const dialogRef = useRef<HTMLElement | null>(null);
  useDialogFocus(dialogRef, onClose);
  return (
    <section
      ref={dialogRef}
      className="og-road-detail-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="road-discovery-detail-title"
    >
      <div className="og-road-detail-sheet__head">
        <div>
          <p className="og-eyebrow">Road detail</p>
          <h2 id="road-discovery-detail-title">{candidate.entity.name}</h2>
        </div>
        <button type="button" className="og-secondary" onClick={onClose}>Close</button>
      </div>
      <RoadLocationMap anchor={candidate.geometry.length === 0 ? null : [candidate.geometry[0]!.lon, candidate.geometry[0]!.lat]} name={candidate.entity.name} live={map} />
      {candidate.aliases.length > 0 ? (
        <p className="og-road-detail-sheet__aliases">Also known as: {candidate.aliases.join(", ")}</p>
      ) : null}
      <dl className="og-road-detail-sheet__facts">
        <div><dt>Length</dt><dd>{roadLengthLabel(candidate.lengthKm)}</dd></div>
        <div><dt>Surface</dt><dd>{roadSurfaceLabel(candidate)}</dd></div>
        <div><dt>Region</dt><dd>{candidate.region ?? "—"}</dd></div>
      </dl>
      <section aria-labelledby="road-discovery-why-title">
        <h3 id="road-discovery-why-title">Why it appears</h3>
        <p>{candidate.whyLine}</p>
      </section>
      <section aria-labelledby="road-discovery-surface-reports-title">
        <h3 id="road-discovery-surface-reports-title">Surface reports</h3>
        {records.length === 0 ? (
          <p>— <span className="sr-only">No surface reports</span></p>
        ) : (
          <table className="og-road-detail-sheet__evidence">
            <caption className="sr-only">Surface reports for {candidate.entity.name}</caption>
            <thead><tr><th scope="col">Source</th><th scope="col">When</th><th scope="col">Surface</th></tr></thead>
            <tbody>
              {records.map((record) => (
                <tr key={record.id}>
                  <td>{roadReportSource(record)}</td>
                  <td>{surfaceReportAge(record.observedAt, now)}</td>
                  <td>{record.value ?? "Surface unknown"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {candidate.conflict ? <p className="og-road-detail-sheet__conflict" role="status">Surface reports conflict. See each source above.</p> : null}
      </section>
    </section>
  );
}

function RoadSlice({
  slice,
  candidates,
  onOpen,
  mapboxToken,
}: {
  readonly mapboxToken?: string | undefined;
  readonly slice: RoadDiscoverySlice;
  readonly candidates: readonly RoadCandidate[];
  readonly onOpen: (candidate: RoadCandidate) => void;
}) {
  const items = candidates.filter((candidate) => candidate.slices.includes(slice));
  if (items.length === 0) return null;
  return (
    <section className="og-road-discovery__slice" aria-labelledby={`road-slice-${slice}`}>
      <div className="og-road-discovery__slice-head">
        <h2 id={`road-slice-${slice}`}>{roadDiscoverySliceLabel(slice)}</h2>
        <span>{items.length} {items.length === 1 ? "road" : "roads"}</span>
      </div>
      <ul className="og-explore__list" aria-label={roadDiscoverySliceLabel(slice)}>
        {items.map((candidate) => <RoadCard key={`${slice}-${candidate.id}`} candidate={candidate} mapboxToken={mapboxToken} onOpen={() => onOpen(candidate)} />)}
      </ul>
    </section>
  );
}

/** One distance name, spelled the same on the chip and in the sheet. */
const DISTANCE_LABEL: Readonly<Record<DistanceBucket, string>> = {
  short: "Under 30 mi",
  medium: "30–90 mi",
  long: "90+ mi",
};

const SURFACE_LABEL: Readonly<Record<"paved" | "gravel", string>> = {
  paved: "Paved",
  gravel: "Gravel",
};

/**
 * The filters the chip row does not show. The count belongs to the sheet, so it
 * never counts the chips the rider can already see pressed.
 */
function activeFilterCount(query: ExploreQuery): number {
  return [query.source, query.region, query.area].filter(
    (value) => value !== undefined && value !== "",
  ).length;
}

/** Whether a road filter is narrowing the roads list. */
/** Farther than this from where the list was made for, it is made again. */
const SAME_PLACE_METERS = 5_000;

/** A fix as `[lon, lat]`, kept for the next visit. */
function hereFrom({ coords }: GeolocationPosition): readonly [number, number] {
  rememberLastPlace({ lat: coords.latitude, lon: coords.longitude }, "fix");
  return [coords.longitude, coords.latitude];
}

function roadFilterOn(state: { readonly surface: RoadSurfaceFilter; readonly nearMe: boolean }): boolean {
  return state.surface !== "any" || state.nearMe;
}

/** Whether any route filter at all is on, chips included: the way out appears with it. */
function anyFilterOn(query: ExploreQuery): boolean {
  return query.source !== undefined
    || query.distance !== undefined
    || query.surface !== undefined
    || query.curvy === true
    || query.region !== undefined
    || query.area !== undefined
    || (query.types?.length ?? 0) > 0;
}

export function ExplorePanel({ entries, roadCandidates = [], initialQuery, map, mapboxToken, weekendBike, hiddenIds, library, things, catalogFailed }: ExplorePanelProps) {
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // Search, the distance chips and one Filters button; every other filter is
  // one press away in the sheet (phone) or popover (desktop).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersToggleRef = useRef<HTMLButtonElement | null>(null);
  const lengthRef = useRef<HTMLSelectElement | null>(null);
  const surfaceRef = useRef<HTMLSelectElement | null>(null);
  // `/explore?lens=things` is how the redesign's Library links to Things from the other page.
  const askedThings = useSearchParams()?.get("lens") === "things";
  const [lens, setLens] = useState<"ride" | "things">(askedThings ? "things" : "ride");
  const next = useUiLayout() === "next";
  const [timeLens, setTimeLens] = useState<TimeLens>("now");
  const [rideDate, setRideDate] = useState(() => localDateValue(new Date()));
  const [query, setQuery] = useState<ExploreQuery>(initialQuery ?? { sort: "recommended" });
  const readUrlOnMount = useRef(initialQuery === undefined);
  /** The address bar has been read: the library map opens where it says. */
  const [urlRead, setUrlRead] = useState(initialQuery !== undefined);
  const [viewBounds, setViewBounds] = useState<ViewBounds | null>(null);
  const phone = useIsPhone();
  /** A discrete filter change is a history entry; typing replaces (EX-12). */
  const pushNext = useRef(false);
  const [origin, setOrigin] = useState<readonly [number, number] | undefined>();
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [roadSurface, setRoadSurface] = useState<RoadSurfaceFilter>("any");
  const [roadOrigin, setRoadOrigin] = useState<readonly [number, number] | undefined>();
  const [roadNearMe, setRoadNearMe] = useState(false);
  const [roadLocationNote, setRoadLocationNote] = useState<string | null>(null);
  const [selectedRoad, setSelectedRoad] = useState<RoadCandidate | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (readUrlOnMount.current) {
      readUrlOnMount.current = false;
      setQuery(parseExploreQuery(window.location.search));
      setUrlRead(true);
      return;
    }
    const nextSearch = serializeExploreQuery(query);
    if (window.location.search !== nextSearch) {
      const url = `${window.location.pathname}${nextSearch}`;
      if (pushNext.current) window.history.pushState({}, "", url);
      else window.history.replaceState({}, "", url);
    }
    pushNext.current = false;
  }, [query]);

  // Back and Forward restore the filters the address bar shows (EX-01, EX-12).
  useEffect(() => {
    const onPop = (): void => setQuery(parseExploreQuery(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const visibleEntries = useMemo(
    () => filterAndSortCatalog(entries, query, origin),
    [entries, origin, query],
  );
  const libraryOn = library !== undefined && library !== null;
  const chips = useMemo<readonly LibraryChip[]>(() => query.types ?? [], [query.types]);
  const hereOrigin = useMemo<readonly [number, number] | undefined>(() => (origin === undefined ? undefined : [origin[1], origin[0]]), [origin]);
  // A state or a name the rider asked for says where to look; otherwise the map opens around them.
  const mapNear = query.state === undefined && (query.search ?? "") === "" ? hereOrigin : undefined;
  const nearOn = libraryOn && query.sort === "near" && hereOrigin !== undefined;
  const libraryFilter: ResultsFilter = { types: chips, standout: query.standout === true, state: query.state, search: query.search ?? "", near: nearOn };
  const libraryNarrowed = libraryOn && narrowed(libraryFilter);
  const libraryRows = useMemo(() => {
    if (!libraryOn) return [];
    const chosen = filterRows(library.rows, { types: chips, ...(query.standout === true ? { standoutOnly: true } : {}), ...(query.state === undefined ? {} : { state: query.state }) });
    return searchRows(chosen, query.search ?? "", hereOrigin);
  }, [libraryOn, library, chips, query.search, query.standout, query.state, hereOrigin]);
  const nearResult = useMemo(() => (nearOn && hereOrigin !== undefined ? ridesNear(libraryRows, hereOrigin) : null), [nearOn, libraryRows, hereOrigin]);
  const libraryList = useMemo(() => {
    if (query.here !== undefined) return sortBest(filterRows(libraryRows, { bounds: query.here }), hereOrigin);
    if (nearResult !== null) return nearResult.rows;
    return (query.search ?? "").trim() === "" ? sortBest(libraryRows, hereOrigin) : libraryRows;
  }, [libraryRows, query.here, query.search, nearResult, hereOrigin]);
  const hereCount = useMemo(
    () => (viewBounds === null ? filterRows(libraryRows, {}).filter((row) => row.p !== null).length : filterRows(libraryRows, { bounds: viewBounds }).length),
    [libraryRows, viewBounds],
  );
  const canShowMap = libraryOn && map !== undefined;
  const mapView = canShowMap && phone && query.view === "map" && query.here === undefined;
  const updateRef = useRef<(patch: Partial<ExploreQuery>, push?: boolean) => void>(() => undefined);
  const onMapView = useCallback((next: MapView) => {
    setViewBounds(next.bounds);
    updateRef.current({ at: { lat: next.center.lat, lon: next.center.lon, zoom: next.zoom } }, false);
  }, []);
  // The list shows the nearest rides first and the rest on request: 100+ cards
  // in the page at once made Explore slow to open on a phone. The window starts
  // over whenever the filters or the sort change the list.
  const [listWindow, setListWindow] = useState({ query, count: EXPLORE_PAGE_SIZE });
  const shownCount = listWindow.query === query ? listWindow.count : EXPLORE_PAGE_SIZE;
  const listedEntries = useMemo(() => visibleEntries.slice(0, shownCount), [shownCount, visibleEntries]);
  const hasCatalogEntries = entries.some((entry) => entry.source === "catalog");
  const hasPersonalEntries = entries.some((entry) => entry.source === "personal");
  const hasSurfaceEvidence = entries.some((entry) => entry.surfaceSummary !== undefined
    || entry.catalogMembers?.some((member) => member.surfaceSummary !== undefined));
  const hasCurvatureEvidence = entries.some((entry) => entry.curvatureSummary !== undefined
    || entry.catalogMembers?.some((member) => member.curvatureSummary !== undefined));
  const visibleRoads = useMemo(
    () => filterRoadCandidates(roadCandidates, {
      surface: roadSurface,
      ...(roadOrigin === undefined ? {} : { origin: roadOrigin }),
      ...(roadNearMe ? { maxDistanceKm: 30 * 1.609344 } : {}),
    }),
    [roadCandidates, roadNearMe, roadOrigin, roadSurface],
  );

  // Why the list is empty, said once each: nothing loaded at all, nothing in
  // the rider's own rides when they asked for those, or nothing matching the
  // filters they set. Only the last one has a way out worth offering.
  const noRidesAtAll = !hasCatalogEntries && !hasPersonalEntries && !libraryOn;
  const noPersonalRidesYet = !hasPersonalEntries && query.source === "personal";
  const noMatch = visibleEntries.length === 0 && !noRidesAtAll && !noPersonalRidesYet && libraryRows.length === 0;

  const filterCount = activeFilterCount(query);
  const regions = useMemo(() => [...new Set(entries.flatMap((entry) =>
    entry.catalogMembers?.map((member) => member.region) ?? [entry.region],
  ))].filter((region) => region !== "Region not identified").sort(), [entries]);
  const areaCounts = useMemo(() => PA_RIDING_AREAS.map((area) => ({
    ...area,
    count: filterAndSortCatalog(entries, { ...query, region: undefined, area: area.id }).length,
  })), [entries, query]);

  // The rides near the rider come first, without asking: from where this phone
  // last knew them to be, then from a fresh look when the browser allows one.
  // Nothing known: the page asks, and never passes far rides off as theirs.
  useEffect(() => {
    let cancelled = false;
    const last = readLastPlace();
    // After the first paint, which must match what the server sent.
    if (last !== null) queueMicrotask(() => { if (!cancelled) setOrigin((current) => current ?? [last.lon, last.lat]); });
    if (typeof navigator === "undefined" || navigator.permissions?.query === undefined || !navigator.geolocation) return () => { cancelled = true; };
    navigator.permissions.query({ name: "geolocation" as PermissionName }).then((status) => {
      if (cancelled || status.state !== "granted") return;
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (cancelled) return;
          const here = hereFrom(position);
          // Close to where the list already starts from: it does not shuffle under a finger.
          setOrigin((current) => (current !== undefined && haversine({ lon: current[0], lat: current[1] }, { lon: here[0], lat: here[1] }) < SAME_PLACE_METERS ? current : here));
        },
        () => undefined,
        { enableHighAccuracy: false, maximumAge: 600_000, timeout: 10_000 },
      );
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // A rider who opened a ride comes back to the card they left, not the top of
  // the list. The card noted the offset on the way out; here it is put back,
  // once, and only until the rider scrolls or presses a key themselves.
  useEffect(() => {
    const target = takeListPosition(Date.now(), window.location.search);
    if (target === null) return;
    let frame = 0;
    let attempts = 0;
    let stopped = false;
    const stop = (): void => {
      stopped = true;
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchstart", stop);
      window.removeEventListener("keydown", stop);
    };
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchstart", stop, { passive: true });
    window.addEventListener("keydown", stop);
    const apply = (): void => {
      if (stopped) return;
      window.scrollTo(0, target);
      attempts += 1;
      // The first frame lands before the cards have their height; ask again for
      // the next two frames so the offset survives a late layout.
      if (attempts < 3 && window.scrollY !== target) frame = window.requestAnimationFrame(apply);
      else stop();
    };
    frame = window.requestAnimationFrame(apply);
    return () => {
      window.cancelAnimationFrame(frame);
      stop();
    };
  }, []);

  /** Closing the filters puts the rider back on the button that opened them. */
  function closeFilters(): void {
    setFiltersOpen(false);
    filtersToggleRef.current?.focus();
  }

  /**
   * A chip for a filter with more than one answer opens the sheet on it: the
   * next frame is after the sheet is laid out, so the control takes focus and a
   * gloved tap lands in the row the chip named.
   */
  function openFiltersOn(target: "length" | "surface"): void {
    setFiltersOpen(true);
    window.requestAnimationFrame(() => {
      (target === "length" ? lengthRef.current : surfaceRef.current)?.focus();
    });
  }

  // The filter sheet/popover closes on Escape, like any sheet, and the rider
  // lands back on the button that opened it.
  useEffect(() => {
    if (!filtersOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setFiltersOpen(false);
      filtersToggleRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtersOpen]);

  useBackCloses(filtersOpen && phone ? [() => setFiltersOpen(false)] : []);

  function updateQuery(patch: Partial<ExploreQuery>, pushHistory = !("search" in patch) && !("region" in patch)): void {
    pushNext.current = pushHistory;
    setQuery((current) => queryWith(current, patch));
  }
  useEffect(() => { updateRef.current = updateQuery; });

  /** A home section or state tile opens the matching result list. */
  function narrowTo(narrow: Narrow): void {
    if (narrow.near === true) {
      if (origin === undefined) sortByLocation();
      else updateQuery({ sort: "near" });
      return;
    }
    updateQuery({ ...(narrow.state === undefined ? {} : { state: narrow.state }), ...(narrow.standout === true ? { standout: true } : {}), ...(narrow.types === undefined ? {} : { types: narrow.types }) });
    window.scrollTo(0, 0);
  }

  /** Reset what the sheet shows, route filters and road filters alike. */
  function clearFilters(): void {
    pushNext.current = true;
    setQuery({ sort: query.sort, ...(query.view === undefined ? {} : { view: query.view }) });
    setRoadSurface("any");
    setRoadsNearMe(false);
  }

  /** Asks for the rider's place; `list` also opens the whole list of rides near it. */
  function sortByLocation(list = true): void {
    setLocationNote(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationNote("Location is unavailable on this device.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setOrigin(hereFrom(position));
        if (list) updateQuery({ sort: "near" });
      },
      () => setLocationNote("Your location permission was not granted. You can keep browsing without it."),
      { enableHighAccuracy: false, maximumAge: 300_000, timeout: 10_000 },
    );
  }

  function filterRoadsByLocation(): void {
    setRoadLocationNote(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setRoadLocationNote("Location is unavailable on this device.");
      setRoadNearMe(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setRoadOrigin(hereFrom(position));
        setRoadNearMe(true);
      },
      () => {
        setRoadNearMe(false);
        setRoadLocationNote("Your location permission was not granted. Roads remain unfiltered.");
      },
      { enableHighAccuracy: false, maximumAge: 300_000, timeout: 10_000 },
    );
  }

  /** One control for "roads near me": it asks for the location it needs. */
  function setRoadsNearMe(near: boolean): void {
    if (!near) {
      setRoadNearMe(false);
      setRoadOrigin(undefined);
      setRoadLocationNote(null);
      return;
    }
    if (roadOrigin !== undefined) {
      setRoadNearMe(true);
      return;
    }
    filterRoadsByLocation();
  }

  const filtersChip = (
    <button
      ref={filtersToggleRef}
      type="button"
      className="og-explore__quick-chip og-explore__filters-toggle"
      data-filter={filterCount > 0 ? "on" : undefined}
      aria-expanded={filtersOpen}
      aria-controls="og-explore-filters"
      aria-label={`Filters${filterCount > 0 ? `, ${filterCount} on` : ""}`}
      onClick={() => setFiltersOpen((open) => !open)}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="10" cy="17" r="2" />
      </svg>
      <span className="og-explore__filters-label">Filters</span>
      {filterCount > 0 ? <span className="og-explore__filters-count" aria-hidden="true">{filterCount}</span> : null}
    </button>
  );
  const nearChip = (
    <button type="button" className="og-explore__quick-chip" aria-pressed={query.sort === "near"} data-testid="chip-near" onClick={() => {
      if (query.sort === "near") updateQuery({ sort: "recommended" });
      else if (origin === undefined) sortByLocation();
      else updateQuery({ sort: "near" });
    }}>Near me</button>
  );
  const lengthChip = (
    <button
      type="button"
      className="og-explore__quick-chip"
      data-filter={query.distance === undefined ? undefined : "on"}
      aria-expanded={filtersOpen}
      aria-controls="og-explore-filters"
      onClick={() => openFiltersOn("length")}
    >
      {query.distance === undefined ? "Length" : DISTANCE_LABEL[query.distance]}
    </button>
  );
  const surfaceChip = (
    <button
      type="button"
      className="og-explore__quick-chip"
      data-filter={query.surface === undefined ? undefined : "on"}
      aria-expanded={filtersOpen}
      aria-controls="og-explore-filters"
      disabled={!hasSurfaceEvidence}
      title={!hasSurfaceEvidence ? "No surface information for these routes yet." : undefined}
      onClick={() => openFiltersOn("surface")}
    >
      {query.surface === undefined ? "Paved/gravel" : SURFACE_LABEL[query.surface]}
    </button>
  );
  const libraryChips = libraryOn ? <LibraryChips chips={chips} onChange={(types) => updateQuery({ types: types.length === 0 ? undefined : types }, true)} standout={query.standout === true} onStandout={(on) => updateQuery({ standout: on ? true : undefined }, true)} /> : null;

  const hideCatalog = libraryOn && (chips.length > 0 || query.standout === true || query.state !== undefined || nearOn);
  const catalogList = (
    visibleEntries.length > 0 && !hideCatalog ? (
      <div className="og-explore__listing">
        <ul className="og-explore__list" aria-label="Explore routes">
          {listedEntries.map((entry) => (
            <RouteCard
              key={entry.id}
              entry={entry}
              mapboxToken={mapboxToken}
              awayKm={origin === undefined ? undefined : distanceToStartKm(origin, entry)}
              {...(map === undefined ? {} : { onHighlight: setHighlightedId })}
            />
          ))}
        </ul>
        {listedEntries.length < visibleEntries.length ? (
          <button
            type="button"
            className="og-secondary og-explore__more"
            data-testid="explore-show-more"
            onClick={() => setListWindow({ query, count: shownCount + EXPLORE_PAGE_SIZE })}
          >
            Show {Math.min(EXPLORE_PAGE_SIZE, visibleEntries.length - listedEntries.length)} more rides
            <span className="og-explore__more-count"> · {visibleEntries.length - listedEntries.length} left</span>
          </button>
        ) : null}
      </div>
    ) : null
  );

  // The redesign keeps Map in the head: floating, it always stood on somebody's ride.
  const docked = next && canShowMap && phone;
  const pill = (label: string, patch: Partial<ExploreQuery>, testId: string, cls = ""): React.ReactNode => (
    <div className={`og-routes__pillbar ${cls}`.trim()}>
      <button type="button" className="og-routes__pill" data-testid={testId} onClick={() => updateQuery(patch, true)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {patch.view === "map" ? <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" /> : <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />}
        </svg>
        {label}
      </button>
    </div>
  );

  // Phone map view: the whole screen is the map, with its chips floating on top.
  if (mapView && library !== undefined && library !== null && map !== undefined) {
    return (
      <main id="main" className="og-explore og-routes">
        <AppBar current="/explore" />
        <div className="og-routes__stage" data-testid="routes-stage">
          <h1 className="og-visually-hidden">Explore rides across the country</h1>
          {urlRead ? (
            <RoutesMap
              library={library}
              rows={libraryRows}
              chips={chips}
              standoutOnly={false}
              camera={query.at ?? null}
              {...(mapNear === undefined ? {} : { near: mapNear })}
              strip
              onView={onMapView}
              onOpen={map.onOpen}
              hostFactory={map.hostFactory}
              basemap={map.basemap}
              {...(map.assetBasePath === undefined ? {} : { assetBasePath: map.assetBasePath })}
            />
          ) : null}
          <div className="og-routes__chrome">
            <div className="og-explore__quick og-routes__chips" role="group" aria-label="Ride types">
              {libraryChips}
            </div>
          </div>
          {pill(`${hereCount} ${hereCount === 1 ? "ride" : "rides"} here · List`, { view: "list", ...(viewBounds === null ? {} : { here: viewBounds }) }, "routes-pill")}
        </div>
      </main>
    );
  }

  // The list of what was in view: only those rides, best first.
  if (libraryOn && query.here !== undefined) {
    return (
      <main id="main" className="og-explore og-routes">
        <AppBar current="/explore" />
        <header className="og-explore__header">
          <div className="og-explore__heading-row">
            <div className="og-explore__heading"><h1 data-testid="routes-here-title">{libraryList.length} {libraryList.length === 1 ? "ride" : "rides"} here</h1></div>
            {docked ? pill("Map", { view: "map", here: undefined }, "routes-pill", "og-routes__pillbar--docked") : null}
            <AppMenu className="og-page-menu" />
          </div>
          <div className="og-explore__quick" role="group" aria-label="Ride types">
            <button type="button" className="og-explore__quick-chip" onClick={() => updateQuery({ here: undefined, view: "list" }, true)}>All rides</button>
            {libraryChips}
          </div>
        </header>
        <LibraryRows rows={libraryList} sources={library.sources} label="Rides in view" />
        {canShowMap && phone && !next ? pill("Map", { view: "map", here: undefined }, "routes-pill") : null}
      </main>
    );
  }

  return (
    <main id="main" className="og-explore" data-layout={next ? "next" : undefined}>
      <AppBar current="/explore" />
      <header className="og-explore__header">
        <div className="og-explore__heading-row">
        {/* The bar at the bottom already says Library: on screen the tabs are the title. */}
        {next ? <><h1 className="og-visually-hidden">Library</h1>
          <LibraryTabs current={lens} here={["ride", "things"]} onSelect={(tab) => setLens(tab === "things" ? "things" : "ride")} /></>
          : <div className="og-explore__heading"><h1>Explore</h1></div>}
        <AppMenu className="og-page-menu" />
        {/* AQ-06, AQ-07: a real tab list — arrow keys move, one tab stop, and
            each tab owns the panel below. */}
        {next ? null : <div
          className="og-explore__lens"
          role="tablist"
          aria-label="Explore lens"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
            event.preventDefault();
            const lenses = ["ride", "things"] as const;
            const current = lenses.indexOf(lens);
            const next = event.key === "Home"
              ? lenses[0]
              : event.key === "End"
                ? lenses.at(-1)!
                : event.key === "ArrowRight"
                  ? lenses[(current + 1) % lenses.length]!
                  : lenses[(current - 1 + lenses.length) % lenses.length]!;
            setLens(next);
            document.getElementById(`og-explore-tab-${next}`)?.focus();
          }}
        >
          {(["ride", "things"] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`og-explore-tab-${id}`}
              aria-selected={lens === id}
              aria-controls="og-explore-panel"
              tabIndex={lens === id ? 0 : -1}
              className={lens === id ? "og-primary" : "og-secondary"}
              onClick={() => setLens(id)}
            >
              {id === "ride" ? "Ride" : "Things"}
            </button>
          ))}
        </div>}
        </div>
      {lens === "ride" ? <div className="og-explore__toolbar">
        <label className="og-explore__search">
          <span className="og-visually-hidden">Search</span>
          <input aria-label="Search routes" type="search" value={query.search ?? ""} onChange={(event) => updateQuery({ search: event.target.value || undefined })} placeholder={libraryOn ? "Search rides or a state" : "Search routes"} />
        </label>
        {docked ? pill("Map", { view: "map", here: undefined }, "routes-pill", "og-routes__pillbar--docked") : null}
        {/* One row of chips at every width: the two decisions a rider makes
            while scanning (how far, how far from me), one surface choice, and
            "twisty". Everything else is one press away in Filters, which leads
            the row so it never scrolls out of reach and search keeps the whole
            width above it; no decision is asked for twice. */}
        <div className="og-explore__quick" role="group" aria-label="Quick filters">
          {/* With the library on, Near me and the ride types lead (they are the
              ways in) and Filters follows at the end of the one swipeable row;
              without it, Filters leads as before. */}
          {libraryOn ? <>{nearChip}{libraryChips}{lengthChip}{surfaceChip}{filtersChip}</> : <>{filtersChip}{nearChip}{lengthChip}{surfaceChip}</>}
          {libraryOn ? null : (
            <button
              type="button"
              className="og-explore__quick-chip"
              aria-pressed={query.curvy === true}
              disabled={!hasCurvatureEvidence}
              title={!hasCurvatureEvidence ? "Curvature evidence is not available for these routes." : undefined}
              onClick={() => updateQuery({ curvy: query.curvy === true ? undefined : true })}
            >
              Twisty
            </button>
          )}
        </div>
        {filtersOpen ? (
          <button type="button" className="og-explore__backdrop" aria-label="Close filters" tabIndex={-1} onClick={closeFilters} />
        ) : null}
      <section className="og-explore__controls" id="og-explore-filters" data-open={filtersOpen} aria-label="Explore filters">
        <div className="og-explore__sheet-head">
          <h2>Filters</h2>
          <button type="button" className="og-explore__sheet-reset" disabled={!anyFilterOn(query) && !roadFilterOn({ surface: roadSurface, nearMe: roadNearMe })} onClick={clearFilters}>Reset</button>
        </div>
        {/* Length and surface live here, not beside the chips: the chips open
            this sheet on them, so each decision has exactly one control. */}
        <label>
          <span>Length</span>
          <span className="og-select">
            <select
              ref={lengthRef}
              aria-label="Filter by distance"
              value={query.distance ?? "all"}
              onChange={(event) => updateQuery({ distance: event.target.value === "all" ? undefined : event.target.value as DistanceBucket })}
            >
              <option value="all">Any length</option>
              <option value="short">Under 30 mi</option>
              <option value="medium">30–90 mi</option>
              <option value="long">90+ mi</option>
            </select>
          </span>
        </label>
        <label>
          <span>Surface</span>
          <span className="og-select">
            <select ref={surfaceRef} aria-label="Filter by surface" value={query.surface ?? "all"} disabled={!hasSurfaceEvidence} title={!hasSurfaceEvidence ? "No surface information for these routes yet." : undefined} onChange={(event) => updateQuery({ surface: event.target.value === "all" ? undefined : event.target.value as "paved" | "gravel" })}>
              <option value="all">Paved or gravel</option>
              <option value="paved">Paved</option>
              <option value="gravel">Gravel or unpaved</option>
            </select>
          </span>
        </label>
        <label>
          <span>Source</span>
          <span className="og-select">
            <select
              aria-label="Filter by source"
              value={query.source ?? "all"}
              onChange={(event) => updateQuery({ source: event.target.value === "all" ? undefined : event.target.value as CatalogSource })}
            >
              <option value="all">All sources</option>
              <option value="catalog">From Explore</option>
              <option value="personal">Yours</option>
              <option value="import">Imported</option>
            </select>
          </span>
        </label>
        <label>
          <span>Sort</span>
          <span className="og-select">
            <select
              aria-label="Sort routes"
              value={query.sort}
              onChange={(event) => updateQuery({ sort: event.target.value as ExploreSort })}
            >
              {/* Near me is the chip above; when it is the order in force, the
                  select says so rather than claiming "Recommended". */}
              {query.sort === "near" ? <option value="near">Nearest to me</option> : null}
              <option value="recommended">Recommended</option>
              <option value="name">Name</option>
              <option value="distance-asc">Distance, shortest first</option>
              <option value="distance-desc">Distance, longest first</option>
            </select>
          </span>
        </label>
        <label htmlFor="og-explore-region-picker">
          <span>Region</span>
          <span className="og-select">
            <select id="og-explore-region-picker" aria-label="Filter by region" value={query.region ?? ""} onChange={(event) => updateQuery({ region: event.target.value || undefined, area: undefined }, true)}>
              <option value="">All regions</option>
              {query.region && !regions.includes(query.region) ? <option value={query.region}>{query.region}</option> : null}
              {regions.map((region) => <option key={region} value={region}>{region}</option>)}
            </select>
          </span>
        </label>
        <label htmlFor="og-explore-area-picker">
          <span>PA riding area</span>
          <span className="og-select">
            <select id="og-explore-area-picker" aria-label="PA riding area" value={query.area ?? ""} onChange={(event) => updateQuery({ area: parsePaRidingArea(event.target.value), region: undefined }, true)}>
              <option value="">All riding areas</option>
              {areaCounts.map((area) => <option key={area.id} value={area.id}>{area.label} · {area.count}</option>)}
            </select>
          </span>
        </label>
        <RideTimeLens value={timeLens} date={rideDate} onChange={setTimeLens} onDateChange={setRideDate} />
        {/* Roads worth riding live in the same sheet, under their own heading:
            the page used to carry a second filter bar above that list. */}
        {roadCandidates.length === 0 ? null : (
          <div className="og-explore__sheet-group" role="group" aria-label="Worth riding filters">
            <h3>Roads worth riding</h3>
            <label>
              <span>Road surface</span>
              <span className="og-select">
                <select aria-label="Filter roads by surface" value={roadSurface} onChange={(event) => setRoadSurface(event.target.value as RoadSurfaceFilter)}>
                  <option value="any">Any surface</option>
                  <option value="gravel">Gravel</option>
                  <option value="unknown">Unknown surface</option>
                </select>
              </span>
            </label>
            <label className="og-explore__check">
              <input type="checkbox" checked={roadNearMe} onChange={(event) => setRoadsNearMe(event.target.checked)} />
              <span>Roads within 30 mi of me</span>
            </label>
            {roadLocationNote === null ? null : <p className="og-explore__note" role="status">{roadLocationNote}</p>}
          </div>
        )}
        <button type="button" className="og-primary og-explore__sheet-done" onClick={closeFilters}>
          {visibleEntries.length === 1 ? "Show 1 route" : `Show ${visibleEntries.length} routes`}
        </button>
      </section>
      </div> : null}
      </header>

      <div role={next ? undefined : "tabpanel"} id="og-explore-panel" aria-labelledby={next ? undefined : `og-explore-tab-${lens}`}>
      {lens === "ride" ? <>
        {/* Where to ride this weekend, above the list: three rides within reach,
            each with the day's forecast and the truth about its surface. No
            position, no strip; nor over the results of a typed search. */}
        {(query.search ?? "") !== "" ? null : <WeekendPicks
          entries={entries}
          {...(origin === undefined ? {} : { origin })}
          {...(weekendBike === undefined ? {} : { bike: weekendBike })}
          {...(hiddenIds === undefined ? {} : { hiddenIds })}
          {...(mapboxToken === undefined ? {} : { mapboxToken })}
        />}
        {locationNote !== null && !(libraryOn && !libraryNarrowed && origin === undefined) ? <p className="og-explore__note" role="status">{locationNote}</p> : null}
        {noRidesAtAll ? (
          // Nothing to browse yet: say what is missing and offer the one action.
          <section className="og-empty-state" aria-labelledby="explore-empty-title">
            <div className="og-empty-state__body">
              <h2 id="explore-empty-title">No rides here yet</h2>
              <p>The ride collection could not be loaded on this device. You can still plan one.</p>
              <div className="og-empty-state__actions">
                <Link className="og-primary" href="/">Plan a ride</Link>
              </div>
            </div>
          </section>
        ) : null}
        {catalogFailed === undefined ? null : (
          <p className="og-explore-status og-explore-status--error" role="alert" data-testid="explore-catalog-failed">
            The library&apos;s rides didn&apos;t load. Your own rides are still here.{" "}
            <button type="button" className="og-secondary" data-testid="explore-retry" onClick={catalogFailed.onRetry}>Try again</button>
          </p>
        )}
        {/* EX-05, FT-08: the "no personal rides" note only matters when the
            rider asked for their own rides; it never heads a list of catalog routes. */}
        {noPersonalRidesYet ? (
          <p className="og-explore__empty">No personal rides yet. <Link href="/">Plan and save a ride</Link> to see it here.</p>
        ) : null}
        {noMatch ? (
          // CL-04, EX-04, AQ-08: say it, announce it, and offer the way out.
          <p className="og-explore__empty" role="status" data-testid="explore-no-match">
            No routes match these filters.{" "}
            {anyFilterOn(query) || (query.search ?? "") !== "" ? (
              <button type="button" className="og-secondary og-explore__reset" data-testid="explore-clear-filters" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
          </p>
        ) : null}
        {visibleEntries.length > 0 || libraryOn ? (
          <div className={map === undefined ? undefined : "og-explore__split"}>
            <div className="og-routes__col">
              {libraryOn && libraryNarrowed ? (
                <RoutesResults title={resultsTitle(libraryFilter)} rows={libraryList} sources={library.sources} origin={hereOrigin} near={nearResult} onClear={() => clearFilters()} />
              ) : null}
              {libraryOn && libraryNarrowed ? catalogList : null}
              {libraryOn && !libraryNarrowed ? (
                <RoutesHome rows={library.rows} sources={library.sources} origin={hereOrigin} onNarrow={narrowTo} onLocate={() => sortByLocation(false)} locationFailed={locationNote !== null}>
                  {catalogList}
                  {libraryList.length > 0 ? (
                    <section className="og-routes__section" aria-labelledby="routes-title" data-testid="routes-section">
                      <h2 id="routes-title" className="og-road-discovery__title">{visibleEntries.length > 0 ? "Across the country" : `${libraryList.length.toLocaleString("en-US")} rides across the country`}</h2>
                      <LibraryRows rows={libraryList} sources={library.sources} label="Rides across the country" origin={hereOrigin} />
                    </section>
                  ) : null}
                </RoutesHome>
              ) : catalogList}
            </div>
            {map === undefined ? null : libraryOn ? (
              phone ? null : (
                <div className="og-explore-map-panel">
                  {urlRead ? (
                    <RoutesMap
                      library={library}
                      rows={libraryRows}
                      chips={chips}
                      standoutOnly={false}
                      camera={query.at ?? null}
                      {...(mapNear === undefined ? {} : { near: mapNear })}
                      onView={onMapView}
                      onOpen={map.onOpen}
                      hostFactory={map.hostFactory}
                      basemap={map.basemap}
                      {...(map.assetBasePath === undefined ? {} : { assetBasePath: map.assetBasePath })}
                    />
                  ) : null}
                </div>
              )
            ) : (
              <ExploreMap
                {...map}
                entries={visibleEntries}
                highlightedId={highlightedId}
              />
            )}
            {mapboxToken === undefined ? null : (
              <p className="og-explore__attribution">Map images © Mapbox © OpenStreetMap</p>
            )}
          </div>
        ) : null}
        {/* Road windows and the roads worth riding follow the rides: a rider who
            opened Explore to pick a ride is not asked about authority paperwork first. */}
        <RideRoadOpenings lens={timeLens} date={rideDate} token={mapboxToken} map={map} />
        {roadCandidates.length === 0 ? null : <>
        <h2 className="og-road-discovery__title">Worth riding</h2>
        {visibleRoads.length === 0 ? (
          <p className="og-explore__empty" role="status">
            No roads match.{" "}
            <button type="button" className="og-secondary og-explore__reset" onClick={() => { setRoadSurface("any"); setRoadNearMe(false); setRoadOrigin(undefined); setRoadLocationNote(null); }}>
              Clear filters
            </button>
          </p>
        ) : (
          <div className="og-road-discovery" aria-label="Road discovery results">
            <RoadSlice slice="great" candidates={visibleRoads} onOpen={setSelectedRoad} mapboxToken={mapboxToken} />
            <RoadSlice slice="gravel" candidates={visibleRoads} onOpen={setSelectedRoad} mapboxToken={mapboxToken} />
            <RoadSlice slice="new-to-me" candidates={visibleRoads} onOpen={setSelectedRoad} mapboxToken={mapboxToken} />
          </div>
        )}
        {selectedRoad !== null ? <RoadDiscoveryDetailSheet candidate={selectedRoad} map={map} onClose={() => setSelectedRoad(null)} /> : null}
        </>}
      </> : <ThingsFeed {...things} />}
      </div>
      {/* Nothing matched: no map of nothing, and no pill over "Clear filters". */}
      {canShowMap && phone && !next && lens === "ride" && !noMatch && !filtersOpen ? pill("Map", { view: "map", here: undefined }, "routes-pill") : null}
    </main>
  );
}
