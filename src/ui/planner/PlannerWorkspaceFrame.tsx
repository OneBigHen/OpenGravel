"use client";


/**
 * The planner's page frame: identity header, map canvas and responsive body.
 *
 * The child surfaces compose inside the body; the map remains a declarative
 * renderer and receives the existing MapIntent callback from the workspace.
 */

import { PhoneMapFocus } from "./PhoneMapFocus";
import { RideHomeHint } from "./RideHomeHint";
import { HikeActivityControls } from "@/ui/planner/HikeActivityControls";
import { useEffect, useState, type ComponentProps, type ReactNode, type RefObject } from "react";

import type { RideDocument } from "@/domain/ride/types";
import type { LibraryServicePort } from "@/application/library/library-service";
import { PlannerMap, TOOL_HINTS, TOOL_MOVE_HINTS } from "@/ui/map/PlannerMap";
import type { MapLayersProps } from "@/ui/layers/LayeredMap";
import { PlannerPlacesMap, type PlannerPlacesProps } from "@/ui/places/PlannerPlacesMap";
import { PrimaryNav } from "@/ui/nav/PrimaryNav";
import { PlannerMapEditBar, type PlannerMapEditBarProps } from "@/ui/planner/MapEditBar";
import type { PlannerLocateMe } from "@/ui/planner/usePlannerPlaces";
import { useCompactPlanner, useDesktopPlanner, useMarkLayoutReady, usePhonePlanner } from "@/ui/planner/usePhonePlanner";
import { useRouteScrub } from "@/ui/stores/route-scrub-store";
import { useRouteComparing } from "@/ui/stores/route-compare-store";
import { useActivityMode } from "@/ui/stores/activity-mode";

type PlannerMapProps = ComponentProps<typeof PlannerMap>;

export type HikeActivityProps = ComponentProps<typeof HikeActivityControls>;

export interface PlannerWorkspaceFrameProps {
  readonly document: RideDocument;
  readonly needsPanel?: boolean;
  readonly libraryService?: LibraryServicePort;
  readonly headerRef: RefObject<HTMLElement | null>;
  readonly mapSlotRef: RefObject<HTMLDivElement | null>;
  readonly map: Omit<PlannerMapProps, "hint">;
  readonly armedTool: keyof typeof TOOL_HINTS | null;
  readonly retryingMap: boolean;
  /** The places overlay (sample places provider), when the app composes a source. */
  readonly places?: PlannerPlacesProps | undefined;
  /** The rider's map layers (phase 8), when the app composes a source. */
  readonly layers?: MapLayersProps | undefined;
  readonly onShowWholeRide: () => void;
  /** "Center on me", when the surface can locate the rider. */
  readonly locateMe?: PlannerLocateMe | undefined;
  /**
   * The glance strip: the live ride summary, rendered over the map itself rather
   * than in the sheet (`MapRideGlance`). Absent when the composition has no ride
   * summary to show.
   */
  readonly glance?: ReactNode;
  /** The route-editing bar over the map (Draw, Add stop, the pen's controls). */
  readonly editBar?: PlannerMapEditBarProps | undefined;
  readonly topSearch?: ReactNode;
  /** The ride/hike switch and the hike drawing controls. */
  readonly activity?: HikeActivityProps | undefined;
  /** The phone's From / To card, while a ride is on the map; it replaces the search. */
  readonly trip?: ReactNode;
  readonly toast?: ReactNode;
  /** Whether a ride is still open; the phone map then offers a way back to it. */
  readonly rideInProgress?: (() => Promise<boolean>) | undefined;
  readonly children: ReactNode;
}

/** Where the open ride came from, in words; internal ids stay out. */
const PROVENANCE_TEXT: Readonly<Record<RideDocument["provenance"]["type"], string>> = {
  new: "Planned here",
  import: "Imported from a file",
  catalog: "Copied from the catalog",
  shared: "Shared with you",
  recorded: "Recorded on a ride",
  "recreated-from-track": "Rebuilt from a recorded track",
  derived: "Opened from your Library",
};

export function PlannerWorkspaceFrame({
  document,
  needsPanel,
  headerRef,
  mapSlotRef,
  map,
  armedTool,
  retryingMap,
  places,
  layers,
  onShowWholeRide,
  locateMe,
  glance,
  editBar,
  children,
  topSearch,
  activity,
  trip = null,
  toast,
  rideInProgress,
}: PlannerWorkspaceFrameProps) {
  useMarkLayoutReady();
  const hasDrawnRoute = map.scene.routes.some((route) => route.geometry.length >= 2);
  // The desktop rail owns the edit tools (beside undo/redo); every other tier
  // keeps them over the map, where the sheet can fold over them.
  const desktop = useDesktopPlanner();
  const hiking = useActivityMode() === "hike";
  const [mapFocus, setMapFocus] = useState(false);
  const phone = usePhonePlanner();
  const compact = useCompactPlanner();
  const tripMode = trip !== null && compact;
  const tapPlacesPoint = editBar?.breadcrumb?.editing === true || armedTool === "start" || armedTool === "finish";
  const canFocus = (desktop || (phone && tripMode && hasDrawnRoute)) && !hiking && !needsPanel && armedTool === null;
  // Reopen the workspace for new decisions. Leave both panels mounted so
  // that clearing the map for a closer look never loses an edit.
  if (mapFocus && !canFocus) setMapFocus(false);
  useSnapBackAfterKeyboard();
  // The elevation profile's scrub point, drawn on the route (UX rework phase 3).
  const scrub = useRouteScrub();
  const comparing = useRouteComparing();
  const scrubbed = scrub === null ? map.scene : { ...map.scene, scrubMarker: scrub };
  const scene = comparing ? { ...scrubbed, comparing: true } : scrubbed;
  // The edit bar says what a stop tap does, so the map does not say it twice.
  // The words follow the ride itself (OG-04): an end that is already placed is
  // moved by the next tap, never "set" as if it were missing.
  const placedEnd =
    armedTool === "start" ? document.intent.start !== null : armedTool === "finish" ? document.intent.finish !== null : false;
  const hint =
    armedTool === null || (armedTool === "stop" && editBar !== undefined)
      ? null
      : placedEnd && armedTool !== "stop"
        ? TOOL_MOVE_HINTS[armedTool]
        : TOOL_HINTS[armedTool];
  /*
    The surface's own two camera controls join the map's one control column,
    under the compass and the zoom buttons (`PlannerMap` renders the column).
    They keep their test ids and their labels; only their place moved, so the
    right edge of the map is a single instrument instead of two stacks.
  */
  const clusterControls = (
    <>
      {locateMe === undefined ? null : (
        <button
          type="button"
          className="og-map__locate"
          data-testid="map-locate-me"
          aria-label={locateMe.locating ? "Finding your location" : "Center on my location"}
          aria-busy={locateMe.locating}
          data-locating={locateMe.locating ? "true" : "false"}
          onClick={locateMe.onLocate}
        >
          <svg
            className="og-map__ctl-icon"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="6.5" />
            <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
            <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
          </svg>
        </button>
      )}
      {hasDrawnRoute ? (
        <button
          type="button"
          className="og-map__whole-ride"
          data-testid="show-whole-ride"
          onClick={onShowWholeRide}
        >
          <svg
            className="og-map__ctl-icon"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
          <span className="og-map__ctl-label">Show whole ride</span>
        </button>
      ) : null}
      {locateMe === undefined || locateMe.failure === null ? null : (
        <p className="og-map__locate-failure" data-testid="map-locate-failure" role="status">
          {locateMe.failure}
        </p>
      )}
    </>
  );
  return (
    <main id="main" className="og-planner" data-map-focus={mapFocus || undefined} data-trip={tripMode ? "true" : undefined} data-activity={hiking ? "hike" : undefined}>
      <header className="og-planner__header" ref={headerRef}>
        <div className="og-planner__identity">
          <h1>OpenGravel</h1>
          {document.title !== null ? (
            <p className="og-planner__ride-context og-planner__ride-title" data-testid="active-ride-title" title={document.title}>
              {document.title}
            </p>
          ) : null}
          {document.provenance.type !== "new" ? (
            <p className="og-planner__ride-context" data-testid="active-ride-provenance">
              {PROVENANCE_TEXT[document.provenance.type]}
            </p>
          ) : null}
        </div>
        {desktop && canFocus && (
          <button type="button" className="og-chip og-map-focus" aria-label={mapFocus ? "Show panels" : "Full map"}
            aria-pressed={mapFocus} onClick={() => setMapFocus(!mapFocus)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d={mapFocus ? "M9 5v14M15 5v14" : "M8 12h8m-3-3 3 3-3 3"} />
            </svg>
            {mapFocus ? "Show panels" : "Full map"}
          </button>
        )}
        <PrimaryNav current="/" />
      </header>

      <PhoneMapFocus.Provider value={phone && canFocus ? { active: mapFocus, setActive: setMapFocus } : null}>
      <div className="og-planner__body">
        <div
          className="og-planner__map-slot"
          ref={mapSlotRef}
          // The layers sheet can own these controls only when it exists: no
          // layer source means no sheet, so the map keeps its own buttons.
          data-map-style-sheet={layers === undefined ? "false" : "true"}
          data-places-sheet={places === undefined || layers === undefined ? "false" : "true"}
        >
          <PlannerPlacesMap
            {...map}
            {...(phone && !hiking && !tripMode ? { homeHint: <RideHomeHint rideInProgress={rideInProgress} /> } : {})}
            onEscape={mapFocus ? () => setMapFocus(false) : map.onEscape}
            scene={scene}
            hint={hint}
            // Editing a breadcrumb, or after "set your start / destination", a tap
            // on a pin, trail or contour line places the point: the rider already said
            // what the tap is for.
            places={places === undefined || !tapPlacesPoint ? places : { ...places, inert: true }}
            layers={layers === undefined || !tapPlacesPoint ? layers : { ...layers, inert: true }}
            clusterControls={clusterControls}
          />
          {tripMode ? trip : desktop ? null : topSearch}
          {activity === undefined ? null : <HikeActivityControls {...activity} />}
          {glance}
          {editBar === undefined || desktop || (phone && compact && editBar.activeTool !== "sketch" && editBar.breadcrumb?.editing !== true && document.intent.breadcrumb == null && (document.intent.finish !== null || hasDrawnRoute)) ? null : <PlannerMapEditBar {...editBar} />}
          {retryingMap ? (
            <span className="og-map__retrying" data-testid="map-retry-chip" role="status">
              Retrying the map…
            </span>
          ) : null}
        </div>
        {children}
        {toast}
      </div>
      </PhoneMapFocus.Provider>
    </main>
  );
}

/**
 * iOS Safari leaves the page scrolled after the on-screen keyboard closes (the
 * owner's 2026-10-04 iPad screenshot: the map stopped short of the bottom and
 * the right-hand controls were cut off at the top). The planner is a fixed,
 * full-screen map, so it never wants a scroll offset: when focus leaves a text
 * field, or the visual viewport grows back, it snaps back to the top.
 */
function useSnapBackAfterKeyboard(): void {
  useEffect(() => {
    const snap = (): void => {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const later = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(snap, 120);
    };
    window.addEventListener("focusout", later);
    window.visualViewport?.addEventListener("resize", later);
    return () => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener("focusout", later);
      window.visualViewport?.removeEventListener("resize", later);
    };
  }, []);
}
