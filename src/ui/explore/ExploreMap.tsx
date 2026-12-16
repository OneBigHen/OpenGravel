"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { createPortal } from "react-dom";

import type { MapInsets } from "@/application/map/insets";
import { useDialogFocus } from "@/ui/hooks/use-dialog-focus";

import type { CatalogEntry } from "@/application/explore/catalog";
import type { MapExtent } from "@/application/map/build-map-scene";
import type { BasemapMode, MapHostFactory } from "@/application/map/map-host";
import type { MapIntent, MapScene, RouteScene } from "@/application/map/types";
import type { RouteCandidateId } from "@/domain/route/ids";
import type { Coordinate } from "@/domain/ride/types";
import { PlannerMap } from "@/ui/map/PlannerMap";

export interface ExploreMapConfig {
  readonly hostFactory: MapHostFactory;
  readonly basemap: BasemapMode;
  readonly assetBasePath?: string;
  /** Public static-image credential supplied by the composition root. */
  readonly staticMapToken?: string;
}

export interface ExploreMapProps extends ExploreMapConfig {
  readonly entries: readonly CatalogEntry[];
  /** The card under the pointer or focus: its line is drawn as the chosen one. */
  readonly highlightedId: string | null;
  readonly onOpen: (entryId: string) => void;
  /**
   * A list needs to say how many rides it found and to fit them all again after
   * a pan. One route's own page needs neither count nor plural: just the way
   * back to its line.
   */
  readonly tools?: "count" | "recentre";
}

function lineOf(entry: CatalogEntry): readonly Coordinate[] {
  return entry.previewGeometry ?? entry.geometry;
}

function extentOf(entries: readonly CatalogEntry[]): MapExtent | null {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const entry of entries) {
    for (const point of lineOf(entry)) {
      minLon = Math.min(minLon, point.lon);
      minLat = Math.min(minLat, point.lat);
      maxLon = Math.max(maxLon, point.lon);
      maxLat = Math.max(maxLat, point.lat);
    }
    // A ride with no line of ours (a library ride that links out) still has a place.
    if (lineOf(entry).length === 0 && entry.bounds !== null) {
      minLon = Math.min(minLon, entry.bounds.west);
      minLat = Math.min(minLat, entry.bounds.south);
      maxLon = Math.max(maxLon, entry.bounds.east);
      maxLat = Math.max(maxLat, entry.bounds.north);
    }
  }
  return Number.isFinite(minLon) ? { minLon, minLat, maxLon, maxLat } : null;
}

/**
 * Explore's map (UX rework phase 5): the routes in the list, drawn in the route
 * colours, so a rider picks a ride by where it goes and not only by its name.
 * The card under the pointer is drawn as the chosen line, and tapping a line
 * opens that route. A read-only map: nothing here authors a ride.
 */
/**
 * A ride's own page runs its map up under the iPhone's status bar and the back
 * button: fit the line below them (QA 2026-12-15, iOS app: the route and its
 * name were drawn under the clock and the camera notch). Measured from the
 * safe-area inset, so a browser without one fits as before.
 */
let safeTopPx: number | null = null;

/** The status bar / notch height, read once from `env(safe-area-inset-top)`. */
function readSafeTop(): number {
  if (safeTopPx !== null) return safeTopPx;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)";
  document.body.appendChild(probe);
  safeTopPx = Number.parseFloat(getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  return safeTopPx;
}

const noSubscription = (): (() => void) => () => {};

function useTopChromeInsets(enabled: boolean): MapInsets | undefined {
  const safeTop = useSyncExternalStore(noSubscription, readSafeTop, () => null);
  return useMemo(
    // The back button row sits under the safe area: about 56px tall.
    () => (!enabled || safeTop === null ? undefined : { top: safeTop + 56, right: 16, bottom: 16, left: 16 }),
    [enabled, safeTop],
  );
}

function ExploreMapCanvas({ entries, highlightedId, onOpen, hostFactory, basemap, assetBasePath, tools = "count" }: ExploreMapProps) {
  const [fitRevision, setFitRevision] = useState(0);
  const topInsets = useTopChromeInsets(tools !== "count");
  const [cameraOwned, setCameraOwned] = useState(false);
  const available = useMemo(() => entries.filter((entry) => lineOf(entry).length >= 2), [entries]);
  const scene = useMemo<MapScene>(() => {
    // EX-10: one quiet colour for the catalog, and the route under the rider's
    // pointer or focus stands out with its name on the map. The list's own map
    // draws the catalog as `overview`: thin, uncased lines that show where the
    // good riding is without merging into one grey block. A single route's page
    // (tools "recentre") keeps the ordinary alternative treatment.
    const routes: RouteScene[] = available.map((entry) => {
      const line = lineOf(entry);
      const highlighted = entry.id === highlightedId;
      const at = line[Math.floor((line.length - 1) / 2)];
      return {
        id: entry.id as RouteCandidateId,
        role: null,
        geometry: line,
        state: highlighted ? "selected" : tools === "count" ? "overview" : "alternative",
        tint: highlighted ? 0 : 2,
        ...(highlighted && at !== undefined ? { label: { text: entry.name, at } } : {}),
      };
    });
    return {
      mode: "explore",
      routes,
      selectedRouteId: (highlightedId ?? null) as RouteCandidateId | null,
      points: [],
      preview: null,
      avoidAreas: [],
      roadSpans: [],
      sketch: null,
      avoidHandles: [],
      previewArea: null,
      selectedObject: null,
    };
  }, [available, highlightedId, tools]);
  // A ride with no line of ours (a library ride that links out) still has an area to frame.
  const fitExtent = useMemo(() => extentOf(available) ?? extentOf(entries), [available, entries]);
  const fitKey = useMemo(() => `${(available.length > 0 ? available : entries).map((entry) => entry.id).join("|")}:${fitRevision}`, [available, entries, fitRevision]);

  const onIntent = useCallback(
    (intent: MapIntent): void => {
      if (intent.type === "camera-changed") setCameraOwned(true);
      else if (intent.type === "object-click" && intent.ref.kind === "route") onOpen(intent.ref.routeId);
      else if (intent.type === "overlap-click") {
        const route = intent.candidates.find((ref) => ref.kind === "route");
        if (route !== undefined && route.kind === "route") onOpen(route.routeId);
      }
    },
    [onOpen],
  );

  return (
    <div className="og-explore-map" data-testid="explore-map">
      <div className="og-explore-map__tools">
        {tools === "count" ? (
          <span>{entries.length} {entries.length === 1 ? "ride" : "rides"}</span>
        ) : null}
        {/* A ride's page shows Recenter only once the rider has moved the map:
            on a freshly framed ride it was a big pill over the line with nothing to do. */}
        {tools === "count" || cameraOwned ? <button type="button" className="og-secondary" onClick={() => { setCameraOwned(false); setFitRevision((value) => value + 1); }}>
          {tools === "count" ? "Fit routes" : "Recenter"}
        </button> : null}
      </div>
      <PlannerMap
        scene={scene}
        label="Map of the routes in this list"
        onIntent={onIntent}
        hostFactory={hostFactory}
        {...(assetBasePath === undefined ? {} : { assetBasePath })}
        activeTool="pan"
        basemap={basemap}
        dimmed={false}
        fitKey={cameraOwned ? null : fitKey}
        fitExtent={fitExtent}
        {...(topInsets === undefined ? {} : { insets: topInsets })}
      />
    </div>
  );
}


function ExpandedExploreMap({ props, onClose }: { readonly props: ExploreMapProps; readonly onClose: () => void }) {
  const dialogRef = useRef<HTMLElement | null>(null);
  useDialogFocus(dialogRef, onClose);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);
  return createPortal(
    <section ref={dialogRef} className="og-explore-map-dialog" role="dialog" aria-modal="true" aria-labelledby="explore-map-title">
      <header>
        <div><h2 id="explore-map-title">Explore route map</h2><p>All matching routes. Tap a route to open its details.</p></div>
        <button type="button" className="og-secondary" onClick={onClose}>Close map</button>
      </header>
      <ExploreMapCanvas {...props} />
    </section>, document.body,
  );
}

export function ExploreMap(props: ExploreMapProps) {
  const [expanded, setExpanded] = useState(false);
  /*
    The panel — and with it the `Expand map` control — is unmounted while the
    large map is open, so the dialog's own "focus returns to the invoker" lands
    on a node that no longer exists and focus drops to the page. Closing
    therefore hands focus to the control that replaces it: the same corner
    button the rider pressed, which is what a keyboard or switch rider needs in
    order to carry on from where they were.
  */
  const expandRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);
  const closeExpanded = useCallback(() => {
    restoreFocusRef.current = true;
    setExpanded(false);
  }, []);
  useEffect(() => {
    if (expanded || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    expandRef.current?.focus();
  }, [expanded]);
  // The map owns the corner it is drawn in: expanding it is a small control on
  // that corner, not a pill above the map taking a row of its own (§3 chrome).
  return (
    <div className="og-explore-map-panel">
      {expanded ? null : (
        <div className="og-explore-map-panel__frame">
          <ExploreMapCanvas {...props} />
          <button
            ref={expandRef}
            type="button"
            className="og-explore-map-panel__expand"
            aria-label="Expand map"
            onClick={() => setExpanded(true)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 4H5a1 1 0 0 0-1 1v4M15 4h4a1 1 0 0 1 1 1v4M9 20H5a1 1 0 0 1-1-1v-4M15 20h4a1 1 0 0 0 1-1v-4" />
            </svg>
          </button>
        </div>
      )}
      {expanded ? <ExpandedExploreMap props={props} onClose={closeExpanded} /> : null}
    </div>
  );
}
