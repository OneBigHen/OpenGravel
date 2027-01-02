"use client";

/**
 * A Library ride's own page in the redesign: the home's map and
 * the home's one sheet, holding this one ride. RouteDetail works out the facts
 * and hands over the parts; this file only frames them.
 */

import Link from "next/link";
import { useCallback, useMemo, useState, type ReactNode } from "react";

import type { CatalogEntry } from "@/application/explore/catalog";
import { estimatedRideMinutes } from "@/application/explore/ride-time-estimate";
import { sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import { sceneExtent } from "@/application/map/build-map-scene";
import { MapFailure } from "@/ui/next/MapFailure";
import type { MapLoadStatus } from "@/application/map/map-host";
import type { MapInsets } from "@/application/map/insets";
import type { MapIntent, MapScene, PointScene } from "@/application/map/types";
import { METERS_PER_MILE, formatDuration } from "@/application/planner/measurements";
import { minutesAfterDark } from "@/application/planner/ride-set";
import { haversine } from "@/domain/geometry/analysis";
import type { PointId } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteCandidateId } from "@/domain/route/ids";
import type { ExploreMapConfig } from "@/ui/explore/ExploreMap";
import { PlannerMap } from "@/ui/map/PlannerMap";
import { SettingsIcon } from "@/ui/nav/PrimaryNav";
import { Icon } from "@/ui/next/icons";
import { clockLength, storedSurface } from "@/ui/next/ride-numbers";
import { isMapTap, useRideSheet, type SheetLevel } from "@/ui/next/useRideSheet";
import { useMinuteClock } from "@/ui/planner/hooks/usePlannerDaylight";
import { hasSidePanel, useSidePanel } from "@/ui/planner/usePhonePlanner";

const NO_WAYS: readonly (readonly Coordinate[])[] = [];
const REST: MapInsets = { top: 88, right: 30, bottom: 320, left: 30 };

/** The ride's line with its two ends, on the same map the home draws. */
function RidePageMap({ ways, retryToken, onLoadStatus, entry, line, map, insets, moved, onMoved, onTap }: {
  /** The ways there and back the rider picked, quieter than the ride. */
  readonly ways: readonly (readonly Coordinate[])[];
  readonly retryToken: number;
  readonly onLoadStatus: (status: MapLoadStatus) => void;
  readonly entry: CatalogEntry;
  readonly line: readonly Coordinate[];
  readonly map: ExploreMapConfig;
  readonly insets: MapInsets;
  readonly moved: boolean;
  readonly onMoved: () => void;
  readonly onTap: () => void;
}) {
  const scene = useMemo<MapScene>(() => {
    const [first, last] = [line[0], line.at(-1)];
    const loop = first !== undefined && last !== undefined && haversine(first, last) < 400;
    const points: PointScene[] = [];
    if (first !== undefined) points.push({ id: "ride-page-start" as PointId, kind: "start", coordinate: first, label: null });
    if (last !== undefined && !loop) points.push({ id: "ride-page-finish" as PointId, kind: "finish", coordinate: last, label: null });
    const id = entry.id as RouteCandidateId;
    return {
      mode: "explore", routes: line.length < 2 ? [] : [{ id, role: null, geometry: line, state: "selected", tint: 0 }, ...ways.map((geometry, index) => ({ id: `${entry.id}-way-${index}` as RouteCandidateId, role: null, geometry, state: "alternative" as const, tint: 0 }))], selectedRouteId: id, points,
      preview: null, avoidAreas: [], roadSpans: [], sketch: null, avoidHandles: [], previewArea: null, selectedObject: null,
    };
  }, [entry.id, line, ways]);
  // A ride with no line of ours still has an area to frame.
  const extent = useMemo(() => sceneExtent(scene) ?? (entry.bounds === null ? null
    : { minLon: entry.bounds.west, minLat: entry.bounds.south, maxLon: entry.bounds.east, maxLat: entry.bounds.north }), [scene, entry.bounds]);
  const onIntent = useCallback((intent: MapIntent): void => { if (intent.type === "camera-changed") onMoved(); else if (isMapTap(intent)) onTap(); }, [onMoved, onTap]);
  return (
    <PlannerMap retryToken={retryToken} onLoadStatus={onLoadStatus} scene={scene} label={`Map of ${entry.name}`} onIntent={onIntent} hostFactory={map.hostFactory} basemap={map.basemap} activeTool="pan"
      longPressEnabled={false} insets={insets} fitKey={moved ? null : `${entry.id}|${insets.bottom}|${insets.left}|${ways.map((way) => way.length).join()}`} fitExtent={extent}
      {...(map.assetBasePath === undefined ? {} : { assetBasePath: map.assetBasePath })} />
  );
}

/** Time, miles and what is under the wheels, as the home's cards say them. Nothing unknown is guessed. */
function RideNumbers({ entry, surface }: { readonly entry: CatalogEntry; readonly surface: string | null }) {
  const stated = entry.estimatedTimeMinutes;
  const known = stated !== undefined && Number.isFinite(stated);
  const minutes = known ? stated : estimatedRideMinutes(entry.distanceKm);
  const time = minutes === null ? null : clockLength(minutes * 60);
  const miles = entry.distanceKm === null ? null : (entry.distanceKm * 1000) / METERS_PER_MILE;
  const ground = storedSurface(surface);
  // Nothing measured at all: the details say it in words, not a lone "unpaved" where the numbers go.
  if (time === null && miles === null) return null;
  return (
    <p className="og-next__nums" data-testid="ride-page-numbers">
      {time === null ? null : <span><b>{known ? "" : "~"}{time.value}</b> {time.unit}</span>}
      {miles === null ? null : <span><b>{miles >= 10 ? Math.round(miles) : miles.toFixed(1)}</b> mi</span>}
      <span>{ground.value === null ? null : <b>{ground.value}</b>} {ground.unit}</span>
    </p>
  );
}

export function RidePage({ entry, line, rating = null, kind, surface, curves, away, back, backScroll, place = "library", map, stillMap, credit, share, primary, save, warning = null, note, farStart = false, problem, approach = null, stop = null, ways = NO_WAYS, children, overlay }: {
  readonly entry: CatalogEntry;
  readonly line: readonly Coordinate[];
  /** "4.5 of 5 on BestBikingRoads": riders' own rating there, never ours. */
  readonly rating?: string | null;
  /** "Standout · Twisty" or "Trail area", in the library's own words. */
  readonly kind: string | null;
  readonly surface: string | null;
  readonly curves: string | null;
  /** "Starts 40 mi from you", only when this phone already shares where it is. */
  readonly away: string | null;
  readonly back: { readonly href: string; readonly label: string };
  readonly backScroll: boolean;
  /** A ride a friend sent belongs to neither place until it is opened. */
  readonly place?: "library" | "shared";
  readonly map: ExploreMapConfig | null;
  /** Stands in for the live map: a place with no line, or a device with no map. */
  readonly stillMap: ReactNode;
  readonly credit: ReactNode;
  readonly share: ReactNode;
  readonly primary: ReactNode;
  readonly save: ReactNode;
  /** What Start does first, when the ride begins far away. The way there takes time nobody has measured. */
  readonly note: string | null;
  /** A road on the ride that is closed: under Start, where it moves nothing the thumb is on. */
  readonly warning?: string | null;
  /** The start is far enough away that Start leads there first, so the ride's own times shift. */
  readonly farStart?: boolean;
  readonly problem: string | null;
  /** "How do you want to get there?" for a start far away (#532). */
  readonly approach?: ReactNode;
  /** "Add a stop", on the map where the home has its search. */
  readonly stop?: ReactNode;
  readonly ways?: readonly (readonly Coordinate[])[];
  readonly children: ReactNode;
  readonly overlay: ReactNode;
}) {
  const [insets, setInsets] = useState(REST);
  const [moved, setMoved] = useState(false);
  const onMoved = useCallback((): void => setMoved(true), []);
  // "Add a stop" floats over the panel's edge: the ride's start is not to hide behind it.
  const above = stop === null || stop === undefined ? 24 : 78;
  const onRest = useCallback((covered: number, at: SheetLevel, element: HTMLElement): void => {
    const wide = hasSidePanel();
    if (at === "full" && !wide) return;
    // A short phone has no room below the two round buttons: the ride goes between them.
    const short = window.innerHeight < 640;
    const next = wide ? { top: 32, right: 72, bottom: 40, left: Math.round(element.getBoundingClientRect().right + 28) }
      : short ? { top: 18, right: 76, bottom: Math.round(covered + 14), left: 76 }
      : { top: 88, right: 30, bottom: Math.round(Math.min(covered + above, window.innerHeight - 200)), left: 30 };
    setInsets((now) => (now.bottom === next.bottom && now.left === next.left && now.right === next.right ? now : next));
  }, [above]);
  const { sheetRef, headRef, tabsRef, bodyRef, level, setLevel, step, onPointerDown, justDragged } = useRideSheet(onRest);
  const wide = useSidePanel();
  /** A tap on the map wants the map. */
  const [status, setStatus] = useState<MapLoadStatus>({ state: "loading", reason: null });
  const [retry, setRetry] = useState(0);
  const onMapTap = useCallback((): void => setLevel("low"), [setLevel]);
  const open = level !== "low" || wide;
  const about = [kind, curves, away].filter((part): part is string => part !== null && part !== "").flatMap((part) => part.split(" · "));

  // The same arithmetic as the home's cards, so a ride never loses its warning on the way in.
  const minute = useMinuteClock(line.length > 1);
  const start = line[0];
  const minutes = entry.estimatedTimeMinutes ?? estimatedRideMinutes(entry.distanceKm);
  const sunset = useMemo(() => (minute === null || start === undefined ? null : sunsetOnDepartureDay(start, minute)?.sunset ?? null), [minute, start]);
  const late = minute === null || minutes === null ? null : minutesAfterDark(sunset, Date.parse(minute), minutes * 60);
  const end = line.at(-1);
  const loop = start !== undefined && end !== undefined && haversine(start, end) < 400;

  return (
    <main id="main" className="og-next og-ride-page" data-layout="next" data-testid="ride-page" data-sheet={wide ? "low" : level}>
      <div className="og-next__map">
        {map === null ? stillMap : <RidePageMap ways={ways} onLoadStatus={setStatus} retryToken={retry} entry={entry} line={line} map={map} insets={insets} moved={moved} onMoved={onMoved} onTap={onMapTap} />}
      </div>
      <header className="og-next__top">
        <Link className="og-next__round" href={back.href} scroll={backScroll} aria-label={back.label}><Icon name="back" /></Link>
        {share}
      </header>
      <section ref={sheetRef} className="og-next__sheet" data-side={wide || undefined} aria-label="This ride"
        onClickCapture={(event) => { if (justDragged()) { event.stopPropagation(); event.preventDefault(); } }}>
        {map !== null && moved ? <button type="button" className="og-next__round og-next__find" aria-label="Show the whole ride" onClick={() => setMoved(false)}><Icon name="frame" /></button> : null}
        {stop}
        <div ref={headRef} onPointerDown={onPointerDown}>
          <button type="button" className="og-next__grip" data-testid="ride-page-grip" aria-expanded={level !== "low"} onClick={step}
            aria-label={level === "low" ? "More about this ride" : level === "mid" ? "Everything about this ride" : "Back to the map"}><i /></button>
          <div className="og-ride-page__head">
            <h1 data-long={entry.name.length > 36 ? "" : undefined}>{entry.name}</h1>
            {rating === null && about.length === 0 && late === null ? null : <p className="og-next__facts" data-testid="ride-page-facts">
              {late === null ? null : <span data-tone="warn">{`${loop ? "Home" : "There"} ${!farStart && late <= 90 ? `${formatDuration(late * 60)} after sunset` : "after dark"}`}</span>}
              {rating === null ? null : <span data-testid="ride-page-rating"><b>{rating}</b></span>}
              {about.map((part) => <span key={part}>{part}</span>)}
            </p>}
            {credit}
            <RideNumbers entry={entry} surface={surface} />
          </div>
          <MapFailure status={status} retry={() => setRetry((value) => value + 1)} />
          {problem === null ? null : <p className="og-next__problem" role="alert">{problem}</p>}
          {primary === null && save === null ? null : <div className="og-next__act">{primary}{save}</div>}
          {warning === null ? null : <p className="og-ride-page__note" data-tone="warn" id="ride-page-warning" role="status">{warning}</p>}
          {note === null ? null : <p className="og-ride-page__note" id="ride-page-note">{note}</p>}
          {approach}
        </div>
        <div ref={bodyRef} className="og-next__more" inert={!open} data-testid="ride-page-details">{children}</div>
      </section>
      <nav ref={tabsRef} className="og-next__tabs" aria-label="Main">
        <Link href="/"><Icon name="ride" />Ride</Link>
        <Link href="/explore" aria-current={place === "library" ? "page" : undefined} onClick={() => setLevel("low")}><Icon name="library" />Library</Link>
        <Link href="/settings"><SettingsIcon />Settings</Link>
      </nav>
      {overlay}
    </main>
  );
}
