"use client";

import { useEffect, useState } from "react";
import { useActivityMode } from "@/ui/stores/activity-mode";

/**
 * The intent composer (04-PLANNER-AND-WORKSPACE-UX §4, §8).
 *
 * The composer authors a start and a destination — by searching for a place
 * (M1) or by clicking the map — shows what has been placed, and owns the plan
 * commitment. Search is offered only when the composition root supplies a
 * geocoder; without one the rows are the two placement tools, never a fake field.
 *
 * The commit button is disabled only for the three truthful reasons the view
 * model can state, and the reason is rendered with it (04 §8). Its
 * test hook is `compose-create` whichever label it carries: one button commits
 * an attempt, and the label (`Create ride` / `Make my loop` / `Update ride`) says
 * which attempt that is.
 *
 * It is *absent* for a ride with a destination: that ride plans itself the moment
 * the destination (or the start that completes it) is picked, so a press would ask
 * a question the planner is already answering. The press survives where it is
 * still the rider's own decision — a loop's `Make my loop`, and `Plan again` after
 * a failure — and the disabled reason stays on screen beside the placement chips
 * when it is the only instruction there is.
 */

import type { PlannerViewModel } from "@/application/planner/planner-view-model";
import { PlaceSearchField } from "@/ui/planner/PlaceSearchField";
import { AdvisorInline, useRideAdvisor } from "@/ui/planner/RideAdvisor";
import type { ComposerPlaceSearch } from "@/ui/planner/usePlannerPlaces";
import {
  LoopDirectionRow,
  LoopTimeRow,
  RideShapeSwitch,
  RideStylePanel,
  type RideStyleControlsModel,
} from "@/ui/planner/RideStyleControls";
import {
  DISABLED_IN_FLIGHT,
  DISABLED_MISSING_FINISH,
  DISABLED_MISSING_START,
  NO_FINISH_LABEL,
  NO_START_LABEL,
  placeFieldLines,
} from "@/application/planner/planner-view-model";

/** Stable id for the disabled-reason description (one composer per page). */
const DISABLED_REASON_ID = "og-plan-disabled-reason";

/**
 * Stable id for the map's own reason (4.0s).
 *
 * Separate from the composer's because the two can coexist: a plan already in
 * flight keeps saying so, while the map the next tap needs is still dead.
 */
const MAP_REASON_ID = "og-map-required-reason";

/**
 * The composer reasons a dead map invalidates (4.0s).
 *
 * Both are instructions to place a point *on the map*. Telling the rider to do
 * that while the map did not load is worse than saying nothing, so the map's own
 * reason takes their place — and it names the action that can actually help.
 */
const PLACEMENT_REASONS: readonly string[] = [DISABLED_MISSING_START, DISABLED_MISSING_FINISH];

/**
 * Why the map cannot serve a placement while it is not up (4.0s), unless the
 * workspace supplies a reason of its own. It names the actions that can still
 * help: search does not need the canvas.
 */
const MAP_UNAVAILABLE_FALLBACK =
  "The map didn't load, so points can't be placed on it until it comes back. Retry the map.";
const MAP_UNAVAILABLE_WITH_SEARCH =
  "The map didn't load, so points can't be placed on it until it comes back. Search for a place, or retry the map.";

/** After this long the progress line says it is still looking, and that Cancel works. */
export const SLOW_PLAN_NOTICE_SECONDS = 8;

/**
 * How long the current attempt has been looking, ticking once a second (OG-01):
 * a stalled request must never look like a frozen screen. Mounted only while a
 * plan is in flight, so each attempt counts from zero.
 */
function PlanElapsed() {
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - started) / 1000));
  return (
    <span className="og-composer__elapsed" data-testid="plan-elapsed">
      {elapsed >= SLOW_PLAN_NOTICE_SECONDS ? ` Still looking · ${elapsed} s. You can cancel.` : ` ${elapsed} s`}
    </span>
  );
}

/** One reading of why the commitment is blocked, shared by the button and its chips. */
function commitmentState(
  viewModel: PlannerViewModel,
  mapUnavailable: boolean,
  mapUnavailableReason: string | null | undefined,
  hasPlaceSearch: boolean,
): {
  readonly mapReason: string | null;
  readonly placementBlocked: boolean;
  readonly standIn: boolean;
  readonly disabledReason: string | null;
  readonly mapReasonId: string;
  readonly mapReasonLine: boolean;
} {
  const mapReason = mapUnavailable
    ? (mapUnavailableReason ??
      (hasPlaceSearch ? MAP_UNAVAILABLE_WITH_SEARCH : MAP_UNAVAILABLE_FALLBACK))
    : null;
  const placementBlocked = PLACEMENT_REASONS.includes(viewModel.disabledReason ?? "");
  // The map's absence speaks for the placement reasons it invalidates. A plan
  // already in flight keeps its own sentence: that is the more specific truth
  // about the button, and it is not something a retry can change.
  const standIn = mapReason !== null && placementBlocked;
  return {
    mapReason,
    placementBlocked,
    standIn,
    disabledReason: standIn ? mapReason : viewModel.disabledReason,
    mapReasonId: standIn ? DISABLED_REASON_ID : MAP_REASON_ID,
    mapReasonLine: mapReason !== null && !standIn,
  };
}

/** The commitment and its line of reason; the rail draws it in the fixed foot. */
export type PlanCommitmentProps = Pick<
  IntentComposerProps,
  | "viewModel"
  | "onPlan"
  | "onCancelPlanning"
  | "planLabel"
  | "onChangeDestination"
  | "mapUnavailable"
  | "mapUnavailableReason"
  | "placeSearch"
> & {
  readonly loop?: boolean;
  /**
   * The laptop's first screen (R3-4): nothing is authored yet, so the one live
   * action is a loop from here, the same as the phone's Loop pill.
   */
  readonly loopFirst?: (() => void) | undefined;
};

export function PlanCommitment({
  viewModel,
  onPlan,
  onCancelPlanning,
  planLabel = viewModel.planLabel,
  onChangeDestination,
  mapUnavailable = false,
  mapUnavailableReason = null,
  placeSearch,
  loop = false,
  loopFirst,
}: PlanCommitmentProps) {
  const { disabledReason, mapReason, mapReasonLine, placementBlocked } = commitmentState(
    viewModel,
    mapUnavailable,
    mapUnavailableReason,
    placeSearch !== undefined,
  );
  // OG-01: a ride on its way shows motion and how long it has been looking.
  const inFlight = disabledReason === DISABLED_IN_FLIGHT;
  return (
    <div className="og-composer__commitment" data-current={viewModel.planIsCurrent ? "true" : "false"}>
      <div className="og-composer__commitment-actions">
        {loopFirst !== undefined ? (
          <button type="button" className="og-primary" data-testid="compose-create" data-loop-first="true" onClick={loopFirst}>
            Make my loop
          </button>
        ) : viewModel.showPlanAction ? (
          <button
            type="button"
            className={viewModel.planIsCurrent && !loop ? "og-secondary" : "og-primary"}
            data-testid="compose-create"
            disabled={!viewModel.canPlan}
            {...(disabledReason === null ? {} : { "aria-describedby": DISABLED_REASON_ID })}
            {...(inFlight ? { "aria-busy": true, "data-busy": "true" } : {})}
            onClick={onPlan}
          >
            {inFlight ? <span className="og-composer__spinner" aria-hidden="true" /> : null}
            {planLabel}
          </button>
        ) : null}
        {onCancelPlanning === undefined ? null : (
          <button type="button" className="og-secondary" data-testid="cancel-planning" onClick={onCancelPlanning}>
            Cancel
          </button>
        )}
      </div>

      {viewModel.failed && onChangeDestination !== undefined && !loop ? (
        <button
          type="button"
          className="og-secondary"
          data-testid="plan-recovery"
          onClick={onChangeDestination}
        >
          Try a different destination
        </button>
      ) : null}

      {/*
        The reason is an explanation of a control, so it goes with the control —
        except for the two placement reasons, which are the surface's single
        instruction while a point is missing and therefore outlive the button.
        A ride that is being planned already says so in the status line.
      */}
      {disabledReason === null || !(viewModel.showPlanAction || placementBlocked) ? null : (
        <p
          className="og-composer__reason"
          id={DISABLED_REASON_ID}
          data-testid="plan-disabled-reason"
        >
          {disabledReason}
          {inFlight ? <PlanElapsed /> : null}
        </p>
      )}

      {/*
        The chips need the same reason even when the commitment button is not
        disabled — a complete ride can still be planned on a dead map, and the
        placement it cannot offer has to say why (4.0s).
      */}
      {mapReasonLine ? (
        <p className="og-composer__reason" id={MAP_REASON_ID} data-testid="map-required-reason">
          {mapReason}
        </p>
      ) : null}
    </div>
  );
}

/** Which placement tool the workspace currently owns the next map click with. */
export type ArmedPlacementTool = "start" | "finish" | "stop" | null;

export interface SurpriseAction {
  readonly roll: () => void;
  readonly locating: boolean;
  readonly locationError: string | null;
}

export function SurpriseStart({ surprise, described = false }: { readonly surprise: SurpriseAction; readonly described?: boolean }) {
  return (
    <>
      <button type="button" className="og-secondary og-composer__surprise" data-testid="surprise-me"
        aria-label="Surprise me" disabled={surprise.locating} onClick={surprise.roll}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="4" transform="rotate(-14 12 12)"/>
          <path d="M7.5 9.5h.3M12 12h.3M16.5 14.5h.3" strokeWidth="3" />
        </svg>
        {surprise.locating ? "Locating…" : <span>{described ? "Surprise me" : "Surprise"}{described && <small>Plan a loop for me</small>}</span>}
      </button>
      {surprise.locationError && <p className="og-planner__error" role="alert">{surprise.locationError}</p>}
    </>
  );
}

export interface IntentComposerProps {
  readonly hideQuickLoop?: boolean;
  readonly surprise?: SurpriseAction | undefined;
  readonly hideIdleSearch?: boolean;
  readonly viewModel: PlannerViewModel;
  readonly onSetStart: () => void;
  readonly onSetFinish: () => void;
  readonly onPlan: () => void;
  /** Keeps cancellation beside the planning commitment in a scrolling sheet. */
  readonly onCancelPlanning?: () => void;
  /**
   * 04 §8: `Create ride` with no result, `Make my loop` for a loop, `Update ride`
   * on a deliberate edit, `Plan again` after a failure (the label never claims
   * success on an error). Defaults to the view model's own answer, so a caller
   * cannot label a loop's one tap as something it is not.
   */
  readonly planLabel?: string;
  /**
   * The recovery action when the last attempt failed (04 §29; owner review
   * 2026-09-17). Offering it next to a quiet error line is what turns "no legal
   * route" from a dead end into a next step, and it is deliberately a secondary
   * control so the primary button cannot read as a success claim.
   *
   * It shares the destination chip's action, so it cannot share its *label* once
   * the chip says `Change destination` (defect: two identical controls in one
   * surface). The visible copy names the recovered state instead: trying a
   * different destination is what the rider was doing when the attempt failed.
   */
  readonly onChangeDestination?: () => void;
  /** Swap start and destination (PQ-04); offered once both are set. */
  readonly onReverse?: () => void;
  /**
   * The armed placement tool, so the chip that owns the next map click is
   * visibly distinct (OGV-D-213). Presentation only: arming changes which click
   * places a point, and the map states the instruction (the composer's disabled
   * reason states the blocker, never both — OGV-D-214).
   */
  readonly armedTool?: ArmedPlacementTool;
  /**
   * True while the map failed to load (4.0s).
   *
   * The composer is then honest about what it cannot offer: the placement chips
   * are disabled with the map's reason, and the commitment button stops telling
   * the rider to place a point on a map that is not there. Planning a ride whose
   * points already exist is untouched — that never needed the canvas.
   */
  readonly mapUnavailable?: boolean;
  /** Why the map is unavailable, from the workspace; a plain fallback otherwise. */
  readonly mapUnavailableReason?: string | null;
  /** Place search for both rows (M1); absent means map placement only. */
  readonly placeSearch?: ComposerPlaceSearch;
  /**
   * Ride shape, loop time and the road/surface envelope (M2). Absent means the
   * composer is the two endpoint rows only, which is what a bare embedding and
   * the older surface tests render.
   */
  readonly rideStyle?: RideStyleControlsModel;
  /**
   * The commitment is drawn in the sheet's fixed foot instead (the desktop
   * rail), so the composer does not repeat it in the scrolling body.
   */
  readonly hideCommitment?: boolean;
}

/** Map-pin glyph for the icon chip; decorative, the words are its name. */
function ChipLabel({ iconic, children }: { readonly iconic: boolean; readonly children: string }) {
  if (!iconic) return <>{children}</>;
  return (
    <>
      <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="none">
        <path
          d="M10 18s5.5-5.2 5.5-9.5a5.5 5.5 0 1 0-11 0C4.5 12.8 10 18 10 18Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="10" cy="8.5" r="2" stroke="currentColor" strokeWidth="1.6" />
      </svg>
      <span className="og-visually-hidden">{children}</span>
    </>
  );
}

/**
 * A point's value cell (04 §3, §5). A named place reads as its name alone; a
 * dropped pin says "Dropped pin" (the app never invents a place name) with the
 * coordinate as small secondary text. The coordinate is also machine-readable
 * on `data-coordinate` whichever line it is on, so the browser gate can assert
 * the exact point the rider placed.
 */
function PointValue({
  slot,
  label,
  coordinate,
  hidden,
}: {
  readonly slot: "start" | "finish";
  readonly label: string;
  readonly coordinate: string | null;
  readonly hidden: boolean;
}) {
  const lines = placeFieldLines(label, coordinate);
  return (
    <span
      className={hidden ? "og-composer__value og-visually-hidden" : "og-composer__value"}
      data-testid={`${slot}-value`}
      {...(coordinate === null ? {} : { "data-coordinate": coordinate })}
    >
      <span className="og-composer__value-label">{lines.label}</span>
      {lines.coordinate === null ? null : (
        <span className="og-composer__coordinate" data-testid={`${slot}-coordinate`}>
          {lines.coordinate}
        </span>
      )}
    </span>
  );
}

/**
 * A chosen place reads as the place, and tapping it opens the search to change
 * it (UX rework phase 2). Before a place is chosen, or while it is being
 * changed, the search field stands in and the value cell stays for assistive
 * tech only.
 */
function PointRow({
  slot,
  label,
  coordinate,
  searchable,
  has,
  searching,
  onChange,
}: {
  readonly slot: "start" | "finish";
  readonly label: string;
  readonly coordinate: string | null;
  readonly searchable: boolean;
  readonly has: boolean;
  readonly searching: boolean;
  readonly onChange: () => void;
}) {
  const value = (
    <PointValue slot={slot} label={label} coordinate={coordinate} hidden={searchable && (!has || searching)} />
  );
  if (!searchable || !has || searching) return value;
  return (
    <button
      type="button"
      className="og-composer__place"
      data-testid={`${slot}-change`}
      title={slot === "start" ? "Change start" : "Change destination"}
      onClick={onChange}
    >
      {value}
    </button>
  );
}

/** Save the chosen place, so the next empty search offers it (NV-02). */
function SaveStar({
  slot,
  saving,
  hidden,
}: {
  readonly slot: "start" | "finish";
  readonly saving: ComposerPlaceSearch["saving"];
  readonly hidden: boolean;
}) {
  if (saving === undefined || hidden) return null;
  const saved = saving.isSaved(slot);
  if (saved === null) return null;
  const noun = slot === "start" ? "start" : "destination";
  return (
    <button
      type="button"
      className="og-composer__star"
      data-testid={`${slot}-save`}
      aria-pressed={saved}
      aria-label={saved ? `Remove the ${noun} from saved places` : `Save the ${noun} as a place`}
      title={saved ? "Saved — tap to remove" : "Save this place"}
      onClick={() => saving.toggle(slot)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9L12 3.5Z" />
      </svg>
    </button>
  );
}

export function IntentComposer({
  hideIdleSearch = false,
  hideQuickLoop = false,
  viewModel,
  onSetStart,
  onSetFinish,
  onPlan,
  onCancelPlanning,
  planLabel = viewModel.planLabel,
  onChangeDestination,
  onReverse,
  armedTool = null,
  mapUnavailable = false,
  mapUnavailableReason = null,
  placeSearch,
  rideStyle,
  surprise,
  hideCommitment = false,
}: IntentComposerProps) {
  const loop = rideStyle?.view.shape === "loop";
  // A loop through chosen stops (a Passport hunt) is routed through them, not
  // found by length and heading: ride time and "Which way?" would do nothing.
  const loopStops = loop ? viewModel.itinerary.filter((row) => row.kind === "stop") : [];
  const hiking = useActivityMode() === "hike";
  const reverseRide = onReverse ?? rideStyle?.actions.reverse;
  const hasStart = viewModel.startLabel !== NO_START_LABEL;
  const hasFinish = viewModel.finishLabel !== NO_FINISH_LABEL;
  const { mapReason, mapReasonId } = commitmentState(
    viewModel,
    mapUnavailable,
    mapUnavailableReason,
    placeSearch !== undefined,
  );
  // With search on the row, the map chip is a pin icon beside the field: the
  // row stays two lines tall, so the phone's peek detent still fits the whole
  // composer (04 §2). Its words stay in the accessible name.
  const searchable = placeSearch !== undefined;
  const rowClass = searchable ? "og-composer__row og-composer__row--search" : "og-composer__row";
  const chipClass = searchable ? "og-chip og-chip--icon" : "og-chip";
  // UX rework phase 2: a chosen place reads as the place, not as a label, a
  // value and an empty search box. Tapping it opens the search to change it.
  const [editing, setEditing] = useState<{ readonly start: boolean; readonly finish: boolean }>({
    start: false,
    finish: false,
  });
  const advisor = useRideAdvisor();
  const showStartSearch = searchable && (!hasStart || editing.start);
  const showFinishSearch = searchable && (!hasFinish || editing.finish);
  const stopEditing = (slot: "start" | "finish"): void =>
    setEditing((current) => ({ ...current, [slot]: false }));
  // "A ride from here" in one tap (UX rework phase 2, like Calimoto's round
  // trip): choosing Loop on an empty composer starts it from the rider's own
  // location. Everywhere else the switch behaves exactly as before.
  const useHereForLoop = !hasStart && placeSearch?.currentLocation !== undefined;
  const shapeModel: RideStyleControlsModel | undefined =
    rideStyle === undefined || !useHereForLoop
      ? rideStyle
      : {
          ...rideStyle,
          actions: {
            ...rideStyle.actions,
            setShape: (shape) => {
              rideStyle.actions.setShape(shape);
              if (shape === "loop") placeSearch?.currentLocation?.onUse();
            },
          },
        };
  return (
    <section data-top-search-idle={hideIdleSearch ? "true" : undefined} className="og-composer" aria-label="Ride intent" data-skip-target="">
      {shapeModel === undefined && (loop || !hasStart || !hasFinish || reverseRide === undefined) ? null : (
        <div className="og-composer__shape-row">
          {shapeModel === undefined ? null : <RideShapeSwitch model={shapeModel} />}
          {!loop && hasStart && hasFinish && reverseRide !== undefined ? (
            <button
              type="button"
              className="og-composer__swap"
              data-testid="swap-endpoints"
              aria-label="Swap start and destination"
              title="Swap start and destination"
              onClick={reverseRide}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4" />
              </svg>
            </button>
          ) : null}
        </div>
      )}
      <div className={rowClass}>
        <span className="og-composer__dot og-composer__dot--start" aria-hidden="true" />
        <span className={searchable ? "og-composer__label og-visually-hidden" : "og-composer__label"}>Start</span>
        <PointRow
          slot="start"
          label={viewModel.startLabel}
          coordinate={viewModel.startCoordinateLabel}
          searchable={searchable}
          has={hasStart}
          searching={showStartSearch}
          onChange={() => setEditing((current) => ({ ...current, start: true }))}
        />
        <SaveStar slot="start" saving={placeSearch?.saving} hidden={!searchable || !hasStart || showStartSearch} />
        <button
          type="button"
          className={chipClass}
          data-testid="start-chip"
          data-armed={armedTool === "start" ? "true" : "false"}
          disabled={mapUnavailable}
          {...(searchable ? { title: hasStart ? "Change start" : "Set start on map" } : {})}
          {...(mapReason === null
            ? {}
            : { "aria-describedby": mapReasonId, title: mapReason })}
          onClick={onSetStart}
        >
          <ChipLabel iconic={searchable}>{hasStart ? "Change start" : "Set start on map"}</ChipLabel>
        </button>
        {hideIdleSearch || placeSearch === undefined || !showStartSearch ? null : (
          <PlaceSearchField
            slot="start"
            search={placeSearch.port}
            autoFocus={editing.start}
            onIdleBlur={hasStart ? () => stopEditing("start") : undefined}
            onPick={(place, query) => {
              stopEditing("start");
              placeSearch.onPick("start", place, query);
            }}
            {...(placeSearch.bias === undefined ? {} : { bias: placeSearch.bias })}
            {...(placeSearch.currentLocation === undefined
              ? {}
              : { currentLocation: placeSearch.currentLocation })}
            {...(placeSearch.remembered === undefined ? {} : { remembered: placeSearch.remembered })}
          />
        )}
      </div>

      {loop && rideStyle !== undefined ? (
        loopStops.length > 0 ? (
          <div className="og-composer__row og-composer__row--loop" data-testid="loop-stops">
            <span className="og-composer__label">{`Through ${loopStops.length === 1 ? "1 stop" : `${loopStops.length} stops`}`}</span>
            <span className="og-composer__value">{loopStops.map((row) => row.label).join(" · ")}</span>
          </div>
        ) : (
          <>
            <LoopTimeRow model={rideStyle} />
            <LoopDirectionRow model={rideStyle} />
          </>
        )
      ) : (
        <div className={rowClass}>
          <span className="og-composer__dot og-composer__dot--finish" aria-hidden="true" />
          <span className={searchable ? "og-composer__label og-visually-hidden" : "og-composer__label"}>Destination</span>
          <PointRow
            slot="finish"
            label={viewModel.finishLabel}
            coordinate={viewModel.finishCoordinateLabel}
            searchable={searchable}
            has={hasFinish}
            searching={showFinishSearch}
            onChange={() => setEditing((current) => ({ ...current, finish: true }))}
          />
          <SaveStar slot="finish" saving={placeSearch?.saving} hidden={!searchable || !hasFinish || showFinishSearch} />
          <button
            type="button"
            className={chipClass}
            data-testid="finish-chip"
            data-armed={armedTool === "finish" ? "true" : "false"}
            disabled={mapUnavailable}
            {...(searchable
              ? { title: hasFinish ? "Change destination" : "Set destination on map" }
              : {})}
            {...(mapReason === null
              ? {}
              : { "aria-describedby": mapReasonId, title: mapReason })}
            onClick={onSetFinish}
          >
            <ChipLabel iconic={searchable}>
              {hasFinish ? "Change destination" : "Set destination on map"}
            </ChipLabel>
          </button>
          {hideIdleSearch || placeSearch === undefined || !showFinishSearch ? null : (
            <PlaceSearchField
              slot="finish"
              search={placeSearch.port}
              autoFocus={editing.finish}
              onIdleBlur={hasFinish ? () => stopEditing("finish") : undefined}
              onPick={(place, query) => {
                stopEditing("finish");
                placeSearch.onPick("finish", place, query);
              }}
              {...(advisor === null
                ? {}
                : {
                    describe: (text: string) => {
                      stopEditing("finish");
                      advisor.ask(text);
                    },
                  })}
              {...(placeSearch.bias === undefined ? {} : { bias: placeSearch.bias })}
              {...(placeSearch.remembered === undefined ? {} : { remembered: placeSearch.remembered })}
            />
          )}
        </div>
      )}

      {/* The advisor answers here, in the sheet; with no "Where to?" box on
          screen (a loop, or a destination already set) it offers its own. */}
      <AdvisorInline askBox={loop || !showFinishSearch} />

      {/* Roads, surface and traffic shape a ride; a hike is planned on the trail graph. */}
      {rideStyle === undefined || hiking ? null : <RideStylePanel model={rideStyle} />}

      {/* Google's home shortcuts: Home, starred places and recents, one tap
          to a ride there. Only on the idle phone sheet, where the search is
          the bar at the top. */}
      {hideIdleSearch && placeSearch?.remembered !== undefined ? (() => {
        const shortcuts = placeSearch.remembered("", 6);
        return shortcuts.length === 0 ? null : (
          <ul className="og-shortcuts" data-testid="home-shortcuts" aria-label="Your places">
            {shortcuts.map(({ kind, place }) => (
              <li key={`${kind}:${place.id}`}>
                <button type="button" className="og-shortcuts__card" data-testid="home-shortcut" onClick={() => placeSearch.onPick("finish", place, place.name)}>
                  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d={kind === "home" ? "M3 11 12 4l9 7M5 10v10h14V10" : kind === "saved" ? "m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" : "M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z"} />
                  </svg>
                  <span className="og-shortcuts__text">
                    <span className="og-shortcuts__name">{kind === "home" ? "Home" : place.name}</span>
                    <span className="og-shortcuts__where">{kind === "home" ? place.name : place.context.split(",")[0] || (kind === "saved" ? "Saved" : "Recent")}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        );
      })() : null}

      {/* Trail Glass idle sheet: on a phone with nothing planned, the shape
          switch is hidden and this one tap starts a loop from here. */}
      {shapeModel === undefined || loop || hiking || hideQuickLoop ? null : (
        <button
          type="button"
          className="og-chip og-composer__loop-quick"
          data-testid="loop-near-me"
          aria-label={hasStart ? "Plan a loop from here" : "Plan a loop near me"}
          onClick={() => shapeModel.actions.setShape("loop")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.34-5.66" />
            <path d="M20 4v4h-4" />
          </svg>
          Loop
        </button>
      )}

      {!surprise || hiking ? null : <SurpriseStart surprise={surprise} />}

      {/* The desktop rail draws this in the sheet's fixed foot instead. */}
      {hideCommitment ? null : (
        <PlanCommitment
          viewModel={viewModel}
          onPlan={onPlan}
          {...(onCancelPlanning === undefined ? {} : { onCancelPlanning })}
          planLabel={planLabel}
          {...(onChangeDestination === undefined ? {} : { onChangeDestination })}
          mapUnavailable={mapUnavailable}
          mapUnavailableReason={mapUnavailableReason}
          {...(placeSearch === undefined ? {} : { placeSearch })}
          loop={loop}
        />
      )}
    </section>
  );
}
