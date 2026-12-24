"use client";

/**
 * The planner's sheet and wide planning rail.
 *
 * The workspace supplies current view models and typed callbacks; this surface
 * lays out status, history, composition, route decisions and refinement.
 */

import { ShowRideButton } from "./PhoneMapFocus";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import { RideStylePanel, RideShapeSwitch, LoopTimeRow, LoopDirectionRow, ROAD_CHARACTER_LABELS, SURFACE_LABELS, TRAFFIC_LABELS, formatRideTime } from "./RideStyleControls";
import Link from "next/link";
import { arrivalTargetOf } from "@/application/planner/arrive-by";
import { DepartureRow, RideBikeControl } from "./PlannerPreparation";
import { PlannerOptionRows, type PlannerOption } from "./PlannerOptionRows";
import { StopsPanel } from "./StopsPanel";
import { AvoidAreasPanel } from "./AvoidAreasPanel";
import { RoadSpansPanel } from "./RoadSpansPanel";
import { SketchPanel } from "./SketchPanel";
import { Sheet } from "@/ui/sheet/Sheet";
import type { MapObjectRef } from "@/application/map/types";
import type { PlannerViewModel } from "@/application/planner/planner-view-model";
import { useActivityMode } from "@/ui/stores/activity-mode";
import type { SheetDetent } from "@/ui/stores/planner-ui-store";
import type { RoadTapOffer } from "@/ui/planner/hooks/usePlannerRoadSpans";
import { useCompactPlanner, useDesktopPlanner, useMapFirstPhone, usePhonePlanner } from "./usePhonePlanner";
import { NO_FINISH_LABEL, NO_START_LABEL } from "@/application/planner/planner-view-model";
import { CLEAR_RIDE_LABEL } from "@/ui/stores/ride-document-store";
import { destinationLineFor } from "@/ui/planner/destination-line";
import type { MapExtent } from "@/application/map/build-map-scene";
import { IntentComposer, PlanCommitment } from "@/ui/planner/IntentComposer";
import { PlannerMapEditBar, type PlannerMapEditBarProps } from "@/ui/planner/MapEditBar";
import { PlannerRefineWorkspace } from "@/ui/planner/PlannerRefineWorkspace";
import { PlannerResultPanel } from "@/ui/planner/PlannerResultPanel";
import { PlannerWorkspaceStatus, statusNeedsAttention } from "@/ui/planner/PlannerWorkspaceStatus";

export interface PlannerWorkspaceDockProps {
  readonly placeSheet?: ReactNode;
  readonly rideOptionsHost?: HTMLElement | null;
  readonly onDismissPlace?: (() => void) | undefined;
  readonly showOptions?: boolean;
  readonly onFullSheet?: () => void;
  /** Flies the map to a stretch of the route (a tap on a truth line or the surface bar). */
  readonly onShowExtent?: (extent: MapExtent) => void;
  readonly dockRef: RefObject<HTMLDivElement | null>;
  readonly sheetHeadRef: RefObject<HTMLDivElement | null>;
  readonly sheetHeadHeight: number;
  readonly sheetDetent: SheetDetent;
  readonly viewModel: PlannerViewModel;
  readonly status: ComponentProps<typeof PlannerWorkspaceStatus>;
  readonly overlapCandidates: readonly MapObjectRef[];
  readonly onSelectOverlap: (ref: MapObjectRef) => void;
  readonly onDismissOverlap: () => void;
  /** "Avoid this road" after a tap on the selected route (NV-14). */
  readonly roadTap?: RoadTapOffer | null;
  readonly onToggleSheet: () => void;
  /** Swipe or drag the sheet one height up or down (mini < resting < expanded). */
  readonly onStepSheet: (direction: "up" | "down") => void;
  /** A drag let go at a height: land on that detent. */
  readonly onSnapSheet?: (detent: "peek" | "half" | "full") => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  /** True when the ride has any authored point, so there is a route to clear. */
  readonly canClear: boolean;
  readonly onClearRide: () => void;
  readonly composer: ComponentProps<typeof IntentComposer>;
  /**
   * The route-editing tools, when the dock owns them (the desktop rail): they sit
   * in the sheet's head beside undo/redo, next to the route they edit, instead of
   * floating over the map. Absent on the tiers where the map slot renders them.
   */
  readonly editBar?: PlannerMapEditBarProps | undefined;
  readonly planning: boolean;
  readonly onCancelPlanning: () => void;
  readonly results: ComponentProps<typeof PlannerResultPanel>;
  readonly refine: ComponentProps<typeof PlannerRefineWorkspace>;
  /**
   * The glance strip, when the dock lies over the map: it sits directly above the
   * sheet (`MapRideGlance`), so the summary stays readable while the sheet is
   * folded. On the tiers where the dock is a sibling column the strip is drawn in
   * the map slot instead and this node is hidden by CSS.
   */
  readonly glance?: ReactNode;
}

function overlapChoiceKey(ref: MapObjectRef, index: number): string {
  switch (ref.kind) {
    case "route":
      return `route:${ref.routeId}:${index}`;
    case "point":
      return `point:${ref.pointId}:${index}`;
    case "stop":
      return `stop:${ref.stopId}:${index}`;
    case "avoid-area":
      return `avoid-area:${ref.avoidAreaId}:${index}`;
    case "road-span":
      return `road-span:${ref.roadSpanId}:${index}`;
  }
}

/** A curved arrow: back for undo, mirrored for redo. */
function HistoryGlyph({ direction }: { readonly direction: "undo" | "redo" }) {
  return (
    <svg
      className="og-history__glyph"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      data-direction={direction}
    >
      <path
        d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PlannerWorkspaceDock({
  placeSheet,
  rideOptionsHost = null,
  onDismissPlace,
  showOptions = false,
  onFullSheet,
  onShowExtent,
  dockRef,
  sheetHeadRef,
  sheetHeadHeight,
  sheetDetent,
  viewModel,
  status,
  overlapCandidates,
  onSelectOverlap,
  onDismissOverlap,
  roadTap = null,
  onToggleSheet,
  onStepSheet,
  onSnapSheet,
  onUndo,
  onRedo,
  canClear,
  onClearRide,
  composer,
  editBar,
  planning,
  onCancelPlanning,
  results,
  refine,
  glance,
}: PlannerWorkspaceDockProps) {
  const hiking = useActivityMode() === "hike";
  const hasChoices = viewModel.routeCards.length > 0;
  // Nothing asked for yet: the phone sheet shrinks to "Where to?" and a row of
  // quick starts (Trail Glass). Any destination, loop or plan grows it back.
  const idle =
    !hasChoices &&
    !planning &&
    composer.viewModel.finishLabel === NO_FINISH_LABEL &&
    composer.rideStyle?.view.shape !== "loop" &&
    refine.summaryCounts.avoidAreas === 0 &&
    refine.summaryCounts.roadSpans === 0 &&
    !refine.summaryCounts.sketch;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    dockRef.current?.style.setProperty("--og-sheet-head-height", `${sheetHeadHeight}px`);
  }, [dockRef, sheetHeadHeight]);
  const loopRide = composer.rideStyle?.view.shape === "loop";
  const placeLabel = loopRide ? composer.viewModel.startLabel : composer.viewModel.finishLabel;
  const destinationLine = destinationLineFor({
    placeLabel,
    loopRide,
    rideTitle: results.actions.document.title,
  });

  const historyHidden =
    (viewModel.undoLabel === null && viewModel.redoLabel === null) || (idle && viewModel.redoLabel === null);
  const history = historyHidden ? null : (
            <div className="og-history" data-testid="history-controls">
              {/*
                Icon buttons (owner 2026-09-28: the stacked arrow-over-word pills
                "are weird"). The text stays in the button for its accessible
                name; what it undoes is in the title.
              */}
              <button
                type="button"
                className="og-chip og-history__button"
                data-testid="undo"
                title={viewModel.undoLabel === null ? "Undo" : `Undo · ${viewModel.undoLabel}`}
                disabled={viewModel.undoLabel === null}
                onClick={onUndo}
              >
                <HistoryGlyph direction="undo" />
                <span className="og-history__text">
                  Undo
                  {viewModel.undoLabel === null ? null : <span className="og-history__what">{` · ${viewModel.undoLabel}`}</span>}
                </span>
              </button>
              <button
                type="button"
                className="og-chip og-history__button"
                data-testid="redo"
                title={viewModel.redoLabel === null ? "Redo" : `Redo · ${viewModel.redoLabel}`}
                disabled={viewModel.redoLabel === null}
                onClick={onRedo}
              >
                <HistoryGlyph direction="redo" />
                <span className="og-history__text">
                  Redo
                  {viewModel.redoLabel === null ? null : <span className="og-history__what">{` · ${viewModel.redoLabel}`}</span>}
                </span>
              </button>
            </div>
  );
  const phone = usePhonePlanner();
  const mapFirst = useMapFirstPhone() && !hiking;
  const mapFirstHome = mapFirst && idle && !placeSheet;
  // The desktop rail is the only tier that puts the edit tools in the panel; the
  // frame renders them over the map everywhere else (the two checks are the same
  // query, so they can never both render the bar).
  const desktop = useDesktopPlanner();
  const compact = useCompactPlanner();
  // The desktop rail ends in a fixed foot, so the action and its one-line reason
  // are never sliced by the panel edge however tall the options grow above them.
  // Desktop opens on Loop (R3-4): with nothing authored, "Make my loop" is live
  // and starts a loop from the rider's position, like the phone's Loop pill. A
  // destination typed above still plans itself.
  const currentLocation = composer.placeSearch?.currentLocation;
  const shapeActions = composer.rideStyle?.actions;
  const topRide = mapFirstHome && rideOptionsHost !== null && sheetDetent === "peek" && composer.armedTool == null ? {
    host: rideOptionsHost,
    surprise: composer.surprise,
    onEdit: onFullSheet,
    onLoop: shapeActions === undefined ? undefined : (minutes: number): void => {
      shapeActions.setShape("loop");
      shapeActions.setLoopMinutes(minutes);
      if (composer.viewModel.startLabel === NO_START_LABEL) currentLocation?.onUse();
    },
  } : undefined;
  // A GPS starter belongs to the quiet map until the rider adds a destination
  // or edits the route; the device's location is not an authored trip.
  const intent = results.actions.document.intent;
  const gpsOnly = intent.start?.provenance.type === "gps" && intent.stops.length === 0 && intent.shaping.length === 0;
  // A failure, quota or tab conflict keeps the sheet: its head is where they and their Retry live.
  const searchOwnsIdle = topRide !== undefined && history === null && (!canClear || gpsOnly) && viewModel.undoLabel !== CLEAR_RIDE_LABEL
    && !statusNeedsAttention(status);
  // Only while Loop is the chosen shape: with "To a destination" selected the big
  // button must not say "Make my loop" (QA-21).
  const loopFirst = desktop && idle && loopRide && !hiking && currentLocation !== undefined && shapeActions !== undefined &&
    composer.viewModel.startLabel === NO_START_LABEL && viewModel.undoLabel === null && viewModel.redoLabel === null
    ? (): void => { shapeActions.setShape("loop"); currentLocation.onUse(); }
    : undefined;
  const commitment = desktop
    ? <PlanCommitment {...composer} loop={loopRide} loopFirst={loopFirst} {...(planning ? { onCancelPlanning } : {})} />
    : undefined;
  const [selectedOption, setSelectedOption] = useState<PlannerOption | null>(null);
  const [sheetView, setSheetView] = useState<"choices" | "edit" | "options">("choices");
  const optionsMode = showOptions && compact && hasChoices && !placeSheet;
  const activeSheetView = sheetDetent === "expanded" ? sheetView : "choices";
  const openEditor = (next: "edit" | "options") => { setSelectedOption(null); setSheetView(next); onFullSheet?.(); };
  const onRefineExpandedChange = refine.onExpandedChange;
  useEffect(() => {
    if (!optionsMode) return;
    const shaping = activeSheetView === "options" && (selectedOption === "stops" || selectedOption === "areas" || selectedOption === "roads" || selectedOption === "sketch");
    onRefineExpandedChange?.(shaping || refine.forceOpen);
  }, [optionsMode, activeSheetView, selectedOption, refine.forceOpen, onRefineExpandedChange]);
  const detent = compact ? sheetDetent === "expanded" ? "full" : sheetDetent === "half" || sheetDetent === "ride" ? "half" : "peek" : sheetDetent;
  useEffect(() => {
    if (!optionsMode || activeSheetView === "choices") return;
    bodyRef.current?.querySelector<HTMLElement>("[data-sheet-focus]")?.focus({ preventScroll: true });
    bodyRef.current?.scrollTo?.({ top: 0 });
  }, [optionsMode, activeSheetView]);
  // The summary's quick actions jump to the full control further down the sheet
  // (the save field, the share button, the ride style), so there is one of each.
  const reveal = useCallback((selector: string, act: (element: HTMLElement) => void): void => {
    onFullSheet?.();
    window.setTimeout(() => {
      const element = document.querySelector<HTMLElement>(`.og-planner__sheet .og-sheet__body ${selector}`);
      if (element === null) return;
      element.scrollIntoView({ block: "center" });
      act(element);
    }, 280);
  }, [onFullSheet]);
  const quick = useMemo(() => phone ? {
    onStyle: () => reveal(".og-phone-style", () => undefined),
    onStops: () => reveal(".og-stop-tabs", (tabs) => tabs.querySelector("button")?.focus({ preventScroll: true })),
    onShowExtent,
  } : undefined, [phone, reveal, onShowExtent]);
  const showingPlace = Boolean(placeSheet);
  useEffect(() => {
    if (showingPlace) bodyRef.current?.scrollTo?.({ top: 0 });
  }, [showingPlace]);
  // A new answer leads the rail (results first), so the rail returns to the top
  // when it lands, wherever the rider had scrolled to edit the ride.
  const answerKey = viewModel.routeCards.map((card) => card.routeId).join("|");
  useEffect(() => {
    if (answerKey === "") return;
    dockRef.current?.scrollTo?.({ top: 0 });
    bodyRef.current?.scrollTo?.({ top: 0 });
    // The button that asked for this answer is gone, and focus with it: a keyboard or screen
    // reader lands on the ride, not at the top of the page. A page that just loaded is left alone.
    if (navigator.userActivation?.hasBeenActive === true && document.activeElement === document.body)
      document.querySelector<HTMLElement>('[data-testid="route-summary"]')?.focus({ preventScroll: true });
  }, [answerKey, dockRef]);
  return (
    <div
      className="og-planner__dock"
      data-testid="planner-dock"
      data-detent={detent}
      ref={dockRef}
    >
      <ShowRideButton />
      {glance}
      <Sheet
        className="og-planner__panel og-planner__sheet"
        data-testid="planner-sheet"
        data-detent={detent}
        data-directions={optionsMode ? "true" : undefined}
        data-sheet-view={activeSheetView}
        data-place={placeSheet ? "true" : undefined}
        data-idle={idle && !placeSheet ? "true" : undefined}
        data-ride-tools-top={searchOwnsIdle || undefined}
        data-has-ride={hasChoices ? "true" : "false"}
        // Nothing of the rider's own on it: no dropped start, only where they are (or nothing).
        data-blank={idle && !placeSheet && detent === "peek" && ["gps", "saved", undefined].includes(results.actions.document.intent.start?.provenance.type) ? "true" : undefined}
        data-planning={planning ? "true" : undefined}
        label="Ride planning"
        detent={sheetDetent === "expanded" ? "full" : sheetDetent === "half" || sheetDetent === "ride" ? "half" : "peek"}
        rail={!compact}
        onToggle={onToggleSheet}
        onStep={onStepSheet}
        onSnap={compact ? onSnapSheet : undefined}
        headRef={sheetHeadRef}
        bodyRef={bodyRef}
        onDismiss={placeSheet ? onDismissPlace : undefined}
        focusKey={optionsMode ? `options:${activeSheetView}` : undefined}
        foot={commitment}
        handleLabel={compact ? undefined : sheetDetent === "mini" ? "Show planner" : `${sheetDetent === "expanded" ? "Hide" : "Show"} ${hasChoices ? "ride choices" : "ride style"}${hasChoices ? ` (${viewModel.routeCards.length})` : ""}`}
        head={<>
          {desktop && !hiking && !placeSheet && !hasChoices && !planning &&
            <h2 className="og-plan-heading">{loopRide ? "Build a loop" : "Plan a ride"}</h2>}
          <PlannerWorkspaceStatus {...status} />

          {/*
            On a phone the map slot hides the floating edit bar, so the one
            place to arm Add stop / Draw and to read what an armed tool will do
            is the sheet's own head. It is the same component and the same modes
            as the desktop bar, only laid out as a 48 px row instead of a pill
            over the map.
          */}
          {phone && compact && editBar !== undefined && editBar.activeTool !== "sketch" && editBar.breadcrumb?.editing !== true && results.actions.document.intent.breadcrumb == null && (results.actions.document.intent.finish !== null || editBar.scene.routes.some((route) => route.geometry.length >= 2)) ? (
            <div className="og-phone-edittools" data-testid="phone-edit-tools">
              <PlannerMapEditBar {...editBar} />
            </div>
          ) : null}

          {overlapCandidates.length === 0 ? null : (
            <section
              className="og-overlap"
              data-testid="overlap-chooser"
              aria-label="Overlapping rides"
            >
              <p className="og-overlap__question">
                {`${overlapCandidates.length} rides overlap here. Which one?`}
              </p>
              <ul className="og-overlap__list">
                {overlapCandidates.map((ref, index) => {
                  const card =
                    ref.kind === "route"
                      ? viewModel.routeCards.find((entry) => entry.routeId === ref.routeId)
                      : undefined;
                  return (
                    <li className="og-overlap__item" key={overlapChoiceKey(ref, index)}>
                      <button
                        type="button"
                        className="og-chip og-overlap__choice"
                        data-testid={`overlap-choice-${index}`}
                        onClick={(): void => onSelectOverlap(ref)}
                      >
                        <span className="og-overlap__label">{card?.roleLabel ?? "Ride"}</span>
                        {card === undefined ? null : (
                          <span className="og-overlap__metrics">
                            {`${card.durationLabel} · ${card.distanceLabel}`}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <button
                type="button"
                className="og-secondary"
                data-testid="overlap-dismiss"
                onClick={onDismissOverlap}
              >
                Not now
              </button>
            </section>
          )}

          {roadTap === null ? null : (
            <section className="og-overlap og-road-tap" data-testid="road-tap" aria-label="Road on this ride">
              <p className="og-overlap__question" data-testid="road-tap-name">
                {roadTap.roadName ?? "This stretch of road"}
              </p>
              <div className="og-road-tap__actions">
                <button
                  type="button"
                  className="og-chip og-overlap__choice"
                  data-testid="road-tap-avoid"
                  onClick={roadTap.onAvoid}
                >
                  {roadTap.roadName === null ? "Avoid this stretch" : "Avoid this road"}
                </button>
                <button
                  type="button"
                  className="og-secondary"
                  data-testid="road-tap-dismiss"
                  onClick={roadTap.onDismiss}
                >
                  Not now
                </button>
              </div>
            </section>
          )}



          {/*
            Owner review 2026-09-26 (OW-01): a restored draft had no way out.
            The × clears every point in one step; right after, the same spot
            offers its undo, in peek too, where the history row is hidden.
          */}
          {canClear ? (
            <button
              type="button"
              className="og-sheet__clear"
              data-testid="clear-ride"
              aria-label="Clear route"
              title="Clear route"
              onClick={onClearRide}
            >
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
              </svg>
            </button>
          ) : viewModel.undoLabel === CLEAR_RIDE_LABEL ? (
            <button
              type="button"
              className="og-chip og-sheet__undo-clear"
              data-testid="undo-clear"
              onClick={onUndo}
            >
              Undo clear
            </button>
          ) : null}

          {/*
            The first screen is From / Where to? only (owner 2026-10-04), unless
            the rider just undid back to it and Redo is the way forward. On the
            desktop rail the edit tools join undo/redo here, so the map carries no
            floating bar and the route is edited from the panel that holds it.
          */}
          {phone ? null : editBar === undefined || !desktop ? history : (
            <div className="og-sheet__tools" data-testid="sheet-edit-tools">
              <PlannerMapEditBar {...editBar} />
              {history}
            </div>
          )}
        </>}
        handleContent={<>
            <span className="og-sheet__handle-label" data-testid="sheet-handle-label">
              {/* Collapsed with alternatives behind it, the label says what a tap does (FT-02). */}
              {sheetDetent === "mini"
                ? "Show planner"
                : hasChoices
                  ? hiking
                    ? "Hike details"
                    : sheetDetent !== "expanded" && viewModel.routeCards.length > 1
                      ? "Compare rides"
                      : "Ride choices"
                  : "Ride style"}
            </span>
            {viewModel.routeCards.length === 0 || hiking ? null : (
              <span className="og-sheet__handle-count" data-testid="ride-choices-count">
                {viewModel.routeCards.length}
              </span>
            )}
            <span className="og-sheet__handle-chevron" aria-hidden="true">
              {sheetDetent === "expanded" ? "⌃" : sheetDetent === "mini" ? "⌃" : "⌄"}
            </span>
        </>}
      >
          {/*
            UX rework phase 2: once there are choices, the answer comes first —
            route cards, profile and Start — and the itinerary follows to edit.
            DOM order, not CSS order, so focus order matches what is seen. On
            the wide tier the result portals to the inspector either way.
            At the peek detent the summary offers Compare rides, and the options
            plus the one-tap ride style need more room than the peek block has,
            so that tap steps the sheet up once instead of hiding its own list.
          */}
          {placeSheet ? <div className="og-place-sheet-slot">{placeSheet}</div> : null}
          {optionsMode && activeSheetView !== "choices" ? <div className="og-route-options__editor-head">
            <button type="button" data-testid="back-to-options" onClick={() => selectedOption === null ? setSheetView("choices") : setSelectedOption(null)}>‹ {selectedOption === null ? "Route options" : "Options"}</button>
            <h2 tabIndex={-1} data-sheet-focus>{activeSheetView === "edit" ? "Edit ride" : "Options"}</h2>
          </div> : null}
          {hasChoices ? (
            <PlannerResultPanel
              {...results}
              onOpenDetails={compact && detent !== "full" ? onFullSheet : undefined}
              showOptions={optionsMode}
              startLabel={results.actions.document.intent.start?.provenance.type === "gps" ? "My location" : results.actions.document.intent.start?.label ?? composer.viewModel.startLabel}
              finishLabel={results.actions.document.intent.finish?.provenance.type === "gps" ? "My location" : results.actions.document.intent.finish?.label ?? composer.viewModel.finishLabel}
              onEditOptions={() => openEditor("edit")}
              onOpenOptions={() => openEditor("options")}
              destinationLine={destinationLine}
              placeLabel={placeLabel}
              {...(quick === undefined ? {} : { quick })}
              {...(detent === "peek" ? { onExpandSheet: (): void => onStepSheet("up") } : {})}
            />
          ) : null}
          {!optionsMode && phone && (hasChoices || history !== null) ? (
            <div className="og-phone-tools" data-testid="phone-tools">
              {hasChoices ? <button type="button" className="og-phone-edit" data-testid="edit-route" onClick={() => {
                bodyRef.current?.querySelector(".og-composer")?.scrollIntoView({ block: "start" });
                bodyRef.current?.querySelector<HTMLInputElement>("input")?.focus();
              }}>Edit route</button> : null}
              {history}
            </div>
          ) : null}
          {(!optionsMode || activeSheetView === "edit") && <IntentComposer {...composer} hideQuickLoop={topRide !== undefined} surprise={idle && !placeSheet && topRide === undefined ? composer.surprise : undefined} hideIdleSearch={idle && !desktop && (detent === "peek" || Boolean(placeSheet))} hideCommitment={desktop} {...(planning ? { onCancelPlanning } : {})} />}
          {desktop && !hasChoices && !hiking ? results.stopTabs : null}
          {hasChoices ? null : <PlannerResultPanel {...results} actions={topRide === undefined ? results.actions : { ...results.actions, quickStart: topRide }} />}
          {optionsMode && activeSheetView === "options" && composer.rideStyle !== undefined ? (selectedOption === null ? <PlannerOptionRows
            values={{ bike: results.briefing.bikes.find((bike) => bike.id === results.briefing.ride.intent.bike.bikeId)?.name ?? "Saved bike", style: ROAD_CHARACTER_LABELS[composer.rideStyle.view.roadCharacter], surface: SURFACE_LABELS[composer.rideStyle.view.surface], time: composer.rideStyle.view.shape === "loop" ? formatRideTime(composer.rideStyle.view.loopMinutes) : "Destination", traffic: TRAFFIC_LABELS[composer.rideStyle.view.traffic], stops: String(refine.summaryCounts.stops), areas: String(refine.summaryCounts.avoidAreas), roads: String(refine.summaryCounts.roadSpans), sketch: refine.summaryCounts.sketch ? "Drawn" : "None" }}
            hasRoute={refine.roadSpans !== null} onSelect={setSelectedOption}
            onBreadcrumb={editBar?.breadcrumb === undefined ? undefined : () => { editBar.breadcrumb?.onStart(); setSheetView("choices"); }} /> : <div className="og-option-content">
              {selectedOption === "style" || selectedOption === "surface" || selectedOption === "traffic" ? <RideStylePanel model={composer.rideStyle} expanded group={selectedOption} /> : null}
              {selectedOption === "time" ? <><RideShapeSwitch model={composer.rideStyle} />{composer.rideStyle.view.shape === "loop" && results.actions.document.intent.stops.length === 0 ? <><LoopTimeRow model={composer.rideStyle} /><LoopDirectionRow model={composer.rideStyle} /></> : null}<DepartureRow departure={results.briefing.ride.intent.departure} onChange={results.briefing.actions.setDeparture} arrival={arrivalTargetOf(results.briefing.ride.intent.time)} onArrivalChange={composer.rideStyle.view.shape === "destination" ? results.briefing.actions.setArriveBy : undefined} /></> : null}
              {selectedOption === "bike" ? <><RideBikeControl bike={results.briefing.ride.intent.bike} bikes={results.briefing.bikes} onChange={results.briefing.actions.setBike} /><Link className="og-option-rows__row" href="/settings#settings-bikes-title">Manage bikes in Garage ›</Link></> : null}
              {selectedOption === "stops" ? <StopsPanel {...refine.stops} /> : null}
              {selectedOption === "areas" ? <AvoidAreasPanel {...refine.avoidAreas} /> : null}
              {selectedOption === "roads" && refine.roadSpans !== null ? <RoadSpansPanel {...refine.roadSpans} /> : null}
              {selectedOption === "sketch" ? <SketchPanel {...refine.sketch} /> : null}
            </div>) : null}
          {(!optionsMode || activeSheetView === "edit") && <PlannerRefineWorkspace {...refine} startOpen={optionsMode} />}

      </Sheet>
    </div>
  );
}
