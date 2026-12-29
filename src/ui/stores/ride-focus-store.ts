/**
 * The Ride Focus container (02-ARCHITECTURE-CONTRACT §3, §8, §14–§15;
 * 08-RIDE-NAVIGATION-AND-FREE-RIDE §2–§8, §13; 12 §13, §17, §20;
 * 17-IMPLEMENTATION-PLAN Task 8.5).
 *
 * It owns exactly the things the surface must not: the controller reference, the
 * device-environment adapter, the loaded route line, the camera's follow
 * decision, and one bounded clock.
 *
 * ## Why there is a clock at all
 *
 * Freshness is a function of *when* it is asked (8 §4) and the port derives it
 * from an injected clock. A surface that only re-derived on an event would keep
 * printing "Good GPS fix" for a fix that went stale twenty seconds ago — the
 * exact lie 8 §4 forbids. So while a ride is open the store re-derives on a
 * bounded interval: one second, the rate a rider reads at, and cheap because it
 * is one pure projection — no watch, no network, no storage.
 *
 * ## `start()` / `stop()` instead of an irreversibly disposed singleton
 *
 * The store holds two real resources: a timer and a wake lock (8 §8). React's
 * StrictMode deliberately mounts, unmounts and remounts effects, so a lifecycle
 * that can only go one way would leave the second mount holding a dead store —
 * silently not ticking, not recovering, and not visible as a bug until a rider
 * reloads. `start()` therefore **creates** the environment adapter and `stop()`
 * disposes it, and both are re-entrant: after `stop()` the store is inert, and a
 * later `start()` is a fresh, live ride surface. The environment is injected as a
 * factory for exactly that reason.
 *
 * ## What it deliberately does not own
 *
 * No position pipeline. It never feeds a `PositionFix`, smooths one, matches
 * progress or decides an off-route state: §3 and §5 are the 8.2 engine's, and the
 * surface is built to be correct without it — everything the engine has not
 * answered is stated as unknown rather than guessed.
 */

import { createStore, type StoreApi } from "zustand/vanilla";

import { buildRideScene, recenterExtent } from "@/application/map/build-ride-scene";
import { sceneExtent } from "@/application/map/build-map-scene";
import type { MapExtent } from "@/application/map/build-map-scene";
import type { GeometryRef, RideId } from "@/domain/ride/ids";
import { sunState, type SunState } from "@/application/long-trip";
import { haversine } from "@/domain/geometry/analysis";
import { autoRerouteVerdict } from "@/application/ride-session/auto-reroute";
import { nearestOnLine, rideCameraFor, type RideCamera } from "@/application/map/ride-camera";
import type { Coordinate, StopPoint } from "@/domain/ride/types";
import type { RouteWarning } from "@/domain/route/types";
import {
  modeChangedEvent,
  rideRevisedEvent,
  sessionAbandonedEvent,
  sessionCompletedEvent,
  sessionPausedEvent,
  sessionResumedEvent,
  suggestionsChangedEvent,
  waypointArrivedEvent,
} from "@/domain/ride-session/create";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import { deriveSessionNavigation } from "@/domain/ride-session/navigation";
import type { RideSessionController } from "@/application/ride-session/ride-session-controller";
import type { RideNavigationEngine, RideProgressMemory } from "@/application/ride-session/navigation-engine";
import type { RideRecordingWorkflow } from "@/application/ride-session/recording-workflow";
import type { FreeRideTelemetry } from "@/application/ride-session/free-ride-telemetry";
import type { SurfaceRunSpan } from "@/application/ride-session/surface-ahead";
import type { RideSessionEvent, RideSessionState, SessionSuggestions } from "@/domain/ride-session/types";
import type { RecordingTelemetry } from "@/domain/recording/telemetry";
import type { LiveSuggestionCandidate, LiveSuggestionResult } from "@/application/free-ride/live-suggestions";
import type { ExplicitReturnTarget, ReturnMode } from "@/application/free-ride/return-routing";
import type { ReturnPlanResult } from "@/application/free-ride/return-plan";
import type { GuidedReroutePlanner, GuidedRerouteResult, RerouteBoundRoute, RerouteDetour } from "@/application/ride-session/guided-reroute";
import type { WayOff, WayOffAsk, WaysOff } from "@/application/ride-session/ways-off";
import { lineAhead, loopRejoinAnchors } from "@/application/ride-session/loop-rejoin";
import { nextStopAhead, stopPassed, type NextStop } from "@/application/ride-session/ride-stops";
import { currentRiderReportRings, subscribeRiderReports } from "@/application/persistence/rider-report-repository";
import { resolveHeadHomeTarget } from "@/application/free-ride/head-home-target";
import {
  EMPTY_RIDE_OFFER_ATTENTION,
  EMPTY_OFFER_HISTORY,
  evaluateRideOfferAttention,
  rankRideOffers,
  recordOfferSkip,
  rideOfferTiming,
  summarizeRideOffer,
  type OfferCatalogRoute,
  type RideOfferCandidate,
  type RideOfferHistory,
  type RideOfferAttentionState,
  type RideOfferSummary,
} from "@/application/free-ride/ride-offers";
import {
  opportunityProgress,
  showOpportunity,
  spokenOpportunity,
  type ShownOpportunity,
} from "@/application/free-ride/opportunity";
import { formatDistance } from "@/application/planner/measurements";
import { buildStoredRideCard, rideCardFromTelemetry, type RideCard } from "@/application/ride-metrics/ride-card";
import type {
  RideFocusEnvironmentPort,
  RideFocusEnvironmentSnapshot,
} from "@/application/ride-session/ports/ride-focus-environment";
import {
  buildRideFocusViewModel,
  reportBlocksLineAhead,
  type RideFocusTelemetryInput,
  type RideFocusTelemetryProvider,
  type RideFocusViewModel,
} from "@/application/ride-session/ride-focus-view-model";
import { chainage, pointInRing } from "@/application/ride-session/rejoin-splice";
import type { BreadcrumbNavigationWaypoint, RideFocusPointer, RideFocusPointerPort } from "@/application/persistence/ride-focus-pointer";
import {
  createRiderSettings,
  withMetricSlots,
  withRideInterestFilter,
  type RiderSettings,
  type RiderSettingsStoragePort,
} from "@/application/ride-metrics/rider-settings";
import { MOVING_SPEED_MPS, presetsFor, metricAvailable, type RideMetricId, type RideMetricPresetId } from "@/application/ride-metrics/registry";
import { storedAfterChoice } from "@/application/ride-metrics/strip";
import type { RideInterestFilter } from "@/application/ride-interest";
import type { MotionPort } from "@/application/ride-session/ports/motion-port";
import {
  INITIAL_LEAN_TELEMETRY_STATE,
  calibrateLean as calibrateLeanState,
  sampleLean,
  type LeanMetricSnapshot,
  type LeanTelemetryState,
  type Vector3,
} from "@/domain/motion/lean";
import { routeLengthMeters } from "@/domain/offline/capabilities";
import { emitTelemetry } from "@/ui/telemetry/emit-telemetry";
import { RECORDING_OFF_NOTICE } from "@/ui/ride/recording-row";
import { clearApproach, dayFor, hasApproach, takeApproach } from "@/application/ride-session/approach-request";
import type { DayPick } from "@/application/ride-session/approach-style";

/** How long a ride that just opened may look for its first fix before the screen says there is none. */
const OPENING_MAX_MS = 8_000;

/**
 * What the surface is doing right now.
 *
 * `absent` is the ordinary "no ride here" state; `unrecoverable` is a journal
 * that could not be reconstructed, which is a different sentence to the rider
 * than "there is nothing" (8 §13: honest recovery).
 */
/** How far a rider moves after a route fit before the camera follows again. */
const FOLLOW_STEP_METERS = 30;
/** A rider who panned away is brought back after this long (DV-10). */
const SNAP_BACK_MS = 10_000;
/**
 * How long a zoom the rider pressed stays put before the camera's speed zoom
 * takes over again (the "pause after manual zoom" rule). Long enough to zoom
 * out and look ahead through a junction, short enough that the ride view comes
 * back by itself without a second tap.
 */
const ZOOM_HOLD_MS = 20_000;
/** Further than this from the route at the start: offer "Head to the start" (DV-07). */
const FAR_FROM_START_METERS = 500;
/** No fix for this long: restart the position source by itself (DV-10). */
const AUTO_RETRY_LOCATION_MS = 20_000;
/** How long an automatic reroute waits after the last one. */
const AUTO_REROUTE_COOLDOWN_MS = 8_000;
/** How long "Route updated" stays on screen. */
const REROUTE_MESSAGE_MS = 10_000;
/** How often, along the road, the stops are looked at. */
const STOP_LOOK_METERS = 25;
/** A taken opportunity finishes once the rider is back within this of its end… */
const EXCURSION_END_METERS = 40;
/** …having first been at least this far from it. */
const EXCURSION_ARM_METERS = 80;
/** How often a Free Ride looks for the next good road: a turn found late is a turn missed. */
const LOOK_AHEAD_MS = 15_000;
/** The way home is measured again after this far and this long: a plan is not free. */
const WAY_HOME_STEP_METERS = 1_600;
const WAY_HOME_STEP_MS = 60_000;
/** This near, the rider knows the way. */
const WAY_HOME_NEAR_METERS = 1_500;
/** Faster than this the rider has left without the ride they were offered. */
const OFFER_RODE_OFF_MPS = 5;
/**
 * Finish waits for the points still queued for storage, and gives up only when
 * none has been stored for this long. A fixed wait refused to save a whole ride
 * whose queue was still emptying (a busy phone, 18 mi, 2026-12-22).
 */
const FINISH_DRAIN_STALL_MS = 5_000;
/** A page lost mid-ride picks the ride up by itself when its last fix is this recent and was moving. */
const LOST_WHILE_RIDING_MS = 10 * 60_000;
const FINISH_DRAIN_CHECK_MS = 500;
/** Longer than this and the rider is told the ride is being saved. */
const FINISH_SAVING_NOTE_MS = 600;
const FINISH_SAVING_NOTE = "Saving your ride…";

export type RideFocusStoreStatus =
  | "loading"
  | "ready"
  | "absent"
  | "unrecoverable"
  | "unavailable";

export interface RideFocusStoreState {
  readonly breadcrumbWaypoints: readonly BreadcrumbNavigationWaypoint[] | null;
  readonly recordedLine: readonly Coordinate[];
  readonly backtrackBusy: boolean;
  readonly status: RideFocusStoreStatus;
  /** A recovery note ("Ride restored — paused"), or `null`. */
  readonly statusMessage: string | null;
  readonly journalWriteFailed: boolean;
  /** A refused command, in rider copy, or `null`. */
  readonly lastError: string | null;
  readonly navigation: SessionNavigationState | null;
  readonly suggestions: SessionSuggestions;
  readonly liveSuggestion: LiveSuggestionCandidate | null;
  /** How far the rider is from the opportunity's decision point, kept current as they ride. */
  readonly liveSuggestionDistanceMeters: number | null;
  readonly suggestionBusy: boolean;
  /**
   * The Free Ride offer on screen (#14): a whole ride from here, planned, with
   * its summary and when it lapses. Swipe right takes it, left skips it.
   */
  readonly rideOffer: {
    readonly id: string;
    readonly kind: RideOfferCandidate["kind"];
    readonly summary: RideOfferSummary;
    readonly shownAt: string;
    readonly lifetimeMs: number;
  } | null;
  /** An offer is being planned. */
  readonly rideOfferBusy: boolean;
  /** In Free Ride: how long and how far Head Home would be from about here; `null` until it is known. */
  readonly wayHome: { readonly durationSeconds: number; readonly distanceMeters: number; readonly savedHome: boolean } | null;
  /** Whether this surface makes Free Ride offers at all. */
  readonly rideOffersAvailable: boolean;
  readonly returnBusy: boolean;
  readonly freeRideStatusMessage: string | null;
  readonly freeRideError: string | null;
  /** Whether this surface can replan a guided ride at all (never with no signal). */
  readonly rerouteAvailable: boolean;
  /** The next stop the rider could leave out; `null` when there is none. */
  readonly nextStop: NextStop | null;
  /** The phone has no network (R3-7): nothing that needs a server is offered. */
  readonly noSignal: boolean;
  /** `true` while a new route from here (off-route or a detour) is being planned. */
  readonly rerouteBusy: boolean;
  /** `true` while the way to a far-off start is being planned: how far and when are not known yet. */
  readonly findingStart: boolean;
  /** What the last reroute did or is doing, in rider copy; clears itself. */
  readonly rerouteMessage: string | null;
  /** Why the last reroute failed, in rider copy. */
  readonly rerouteError: string | null;
  /**
   * The ride was edited on another screen after this ride started. The rider
   * keeps riding the loaded version; the sheet offers the newer one quietly.
   */
  readonly newerVersionReady: boolean;
  readonly environment: RideFocusEnvironmentSnapshot;
  readonly viewModel: RideFocusViewModel | null;
  /** The route line the session is following; empty when it did not resolve. */
  readonly routeLine: readonly Coordinate[];
  /**
   * The followed route's measured surface runs, in metres (N2). Empty when the
   * engine measured none — a reroute, a GPX track, an older ride — so the map
   * paints no band instead of inventing one.
   */
  readonly surfaceRuns: readonly SurfaceRunSpan[];
  /**
   * Where the followed route's turn instructions sit, as indexes into its line.
   * A tight bend on top of one is that turn: the curve callout leaves it to the card.
   */
  readonly turnIndexes: readonly number[];
  /** The offered Free Ride route preview; it does not bind the RideSession. */
  readonly suggestionPreviewLine: readonly Coordinate[];
  /** Whether the route line is available (the surface states when it is not). */
  readonly routeLineAvailable: boolean;
  readonly mapReady: boolean;
  /** `true` while the camera follows the rider (08 §2). */
  readonly follow: boolean;
  /** Bumped on every recenter request, so the same view can be asked twice. */
  readonly cameraToken: number;
  readonly cameraExtent: MapExtent | null;
  /**
   * `true` once the rider pans or zooms, until the ride next asks for a view
   * (recenter, follow, a route fit). While held, nothing re-frames the map, not
   * even the HUD changing height, so a rider who zoomed out to look ahead
   * stays there.
   */
  readonly cameraHeld: boolean;
  /** `true` while the stop confirmation is open (08 §2 "stop/exit ride"). */
  readonly stopConfirm: boolean;
  readonly canSaveFreeRideSummary: boolean;
  /** Which page of readouts the strip was swiped to; 0 is the rider's own three. */
  readonly readoutPage: number;
  readonly recordingCleanupPending: boolean;
  readonly recordingToggleBusy: boolean;
  readonly savedSummaryRideId: RideId | null;
  /**
   * The finished ride's card (R3-2): its line, date and four numbers, from the
   * same telemetry the strip read. `null` while the ride is open, and for a
   * ride whose numbers were never recorded, so nothing is invented.
   */
  readonly rideCard: RideCard | null;
  /** The finished ride in the library, for what can be done with its best miles. */
  readonly riddenRideId: RideId | null;
  /**
   * The heading-up follow camera (DV-10), re-issued with a new token as the
   * rider moves; `null` while nothing follows (a pan, a route fit).
   */
  readonly rideCamera: { readonly token: number; readonly camera: RideCamera } | null;
  /**
   * The direction the rider is travelling, in map degrees: the follow camera's
   * own bearing, kept separate from the map's rotation so a north-up map still
   * points the rider's arrow up the road. `null` while nothing follows.
   */
  readonly rideBearing: number | null;
  /**
   * A zoom level the rider pressed on the map rail, held for a few seconds
   * (`ZOOM_HOLD_MS`). Without it the follow camera's speed zoom would undo the
   * press on the next fix, which is exactly when a glove needs the button.
   */
  readonly zoomHold: { readonly zoom: number; readonly untilMs: number } | null;
  /** North-up instead of heading-up: the map rail's compass toggle. */
  readonly northUp: boolean;
  /**
   * Whether the sun is up at the rider's own fix, from the store's clock.
   *
   * The one place the app knows where the rider is, so "is it dark out?" is a
   * derived fact here rather than a guess in the view. `null` when there is no
   * fix or the solar calculation cannot answer (a polar day) — a surface then
   * keeps the device's own display setting, because unknown is not daylight.
   */
  readonly sunlight: SunState | null;
  /**
   * The ride was just started, or came back while moving, and its first good fix or turn
   * is still on the way: the screen says that instead of a warning. A few seconds at most.
   */
  readonly opening: "starting" | "reopening" | null;
  /**
   * The rider is far from a guided ride's start (DV-07): the surface asks
   * whether to head there, instead of silently re-planning from here.
   */
  readonly farFromStart: { readonly meters: number } | null;
  /** The rider's strip choices (RIDE-INSTRUMENT-STRIP §5); the one preference authority. */
  readonly riderSettings: RiderSettings;
}

export interface RideFocusStoreActions {
  /** Owns the environment, recovers the pointed-at session, starts the clock. `handedOff`: the rider just pressed Start, so nothing reads as restored. */
  start(handedOff?: boolean): Promise<void>;
  /** Releases the clock, the wake lock and the environment. Re-entrant. */
  stop(): void;
  /** The rider's Retry on the recovery surface. */
  retryRecovery(): Promise<void>;
  /** The renderer's own load health, so recenter can be honest about the map. */
  setMapReady(ready: boolean): void;
  /** The rider panned or zoomed: the camera is theirs again (05 §8). */
  onCameraChanged(): void;
  /** Frame the rider's position now, and keep following. */
  recenter(): void;
  /**
   * Show the whole route, north-up, and stop following (the route-overview
   * button, as in Google Maps). Re-center brings the ride camera back.
   */
  overview(): void;
  /** Toggle follow; turning it on frames the rider. */
  setFollow(follow: boolean): void;
  /**
   * The map rail's zoom buttons: hold `zoom` (the level the host has already
   * moved to) for a few seconds, then hand zoom back to the ride camera.
   */
  zoomTo(zoom: number): void;
  /** The map rail's compass: north-up, or heading-up following the road. */
  setNorthUp(northUp: boolean): void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** Starts a route-free recording in the existing RideSession authority. */
  startRecording(rideId: RideId, rideRevision: number): Promise<void>;
  stopRecording(): Promise<void>;
  acceptRecordedPoint(coordinate: Coordinate): void;
  backToStart(): Promise<void>;
  /** Changes the explicit route-free live-suggestion policy through a typed event. */
  setSuggestions(enabled: boolean): Promise<void>;
  /** Binds the offered ahead segment to this RideSession. */
  acceptLiveSuggestion(): Promise<void>;
  dismissLiveSuggestion(): void;
  /** Swipe right: ride the offer now. */
  acceptRideOffer(): Promise<void>;
  /** Swipe left, or it lapsed: never offer this one again this ride. */
  skipRideOffer(): void;
  /** "Offer me a ride": the next offer without waiting for the cooldown. */
  requestRideOffer(): void;
  /** Plans and binds a fresh return to saved Home, or session start as fallback. */
  headHome(): Promise<void>;
  /**
   * Routes from here to a place the rider picked (the ride sheet's search):
   * a guided ride reroutes through it, and a Free Ride starts navigating to it.
   */
  navigateTo(target: { readonly coordinate: Coordinate; readonly label: string }): Promise<void>;
  /** Free Ride: onto a road the rider tapped, along it, and back to Free Ride at its end. */
  rideRoad(entry: Coordinate, exit: Coordinate, name: string): Promise<void>;
  /** Finds a lower-workload legal return without changing the authored ride. */
  easierWayBack(): Promise<void>;
  /** Routes legally back to the first accepted session position; never reverses route geometry. */
  turnAround(): Promise<void>;
  /** A curvy loop of `minutes` from where the rider is now, back to here. */
  loopFromHere(minutes: number): Promise<void>;
  /**
   * Plans a new route from the rider's position to the stops still ahead and
   * the finish, through `detour` first when given, and binds it.
   */
  reroute(detour?: RerouteDetour, options?: { readonly wholeRoute?: boolean; readonly reason?: "off-route" | "report"; readonly automatic?: boolean; readonly skip?: NextStop }): Promise<void>;
  /** Leaves out the stop the rider was asked about; nothing happens when it is no longer the next one. */
  skipStop(stop: NextStop): Promise<void>;
  /** Looks for a way off the ride ahead of time (`ways-off.ts`); changes nothing. `null` when there is none; throws when nobody could say. */
  findWayOff(ask: WayOffAsk, signal: AbortSignal): Promise<WayOff | null>;
  /** Rides on by a way found before. Needs no network. */
  takeWayOff(way: WayOff): Promise<void>;
  /** Says news about the road ahead once, in the ride's own voice. */
  sayRoadNews(text: string): void;
  /** The phone lost or found its network; with none, no reroute is asked for. */
  setNoSignal(noSignal: boolean): void;
  /** Completes a guided segment in a Free Ride without ending the session. */
  continueFreeRide(): Promise<void>;
  /** Retries the bounded unsaved recording batch after a storage failure. */
  retryRecordingSave(): Promise<void>;
  /** Displays a typed handoff refusal from the composition root. */
  reportStartError(message: string): void;
  /** Opens the stop confirmation (`Stop ride` on the surface). */
  beginStop(): void;
  cancelStop(): void;
  /** Ends the ride as finished (8 §13 "completed"). */
  finish(saveSummary?: boolean): Promise<void>;
  /** Ends the ride as discarded (8 §13 "abandoned"). */
  discard(): Promise<void>;
  /** §3's Retry on a blocked location permission. */
  retryLocationPermission(): Promise<void>;
  /** DV-07: route from here to the ride's start, then on along the ride. */
  headToStart(): Promise<void>;
  /** DV-07: the rider will make their own way to the route. */
  dismissFarFromStart(): void;
  /**
   * Puts `id` in strip slot `index` and saves it (§2.2). Refused unless the
   * strip says the rider may customize now, so a moving rider cannot change it.
   */
  setRideMetric(index: number, id: RideMetricId): boolean;
  /** Swipes the strip to the next page of readouts, or the one before. The rider's own three are the first page. */
  turnReadoutPage(step: 1 | -1): void;
  /** Puts a preset's three metrics in the strip and saves them (§2.3). */
  applyRideMetricPreset(id: RideMetricPresetId): boolean;
  /** The ride sheet's along-route interest filter (OGV#13 §3): saved per device. */
  setRideInterestFilter(filter: RideInterestFilter): void;
  /** The rider's "calibrate" for the lean-angle beta: re-zeroes from the freshest sample. No-op with no sample yet. */
  calibrateLean(): void;
}

export type RideFocusStore = RideFocusStoreState & RideFocusStoreActions;

export interface RideFocusStoreOptions {
  readonly controller: RideSessionController;
  /**
   * Builds the device-environment adapter. A factory, not an instance: `start()`
   * owns one adapter and `stop()` disposes it, which is what makes the lifecycle
   * re-entrant under React's double-invoked effects.
   */
  readonly environment: () => RideFocusEnvironmentPort;
  readonly pointer: RideFocusPointerPort;
  /**
   * Resolves a persisted route line. The adapter is injected because `src/ui`
   * may not know which store owns geometry; absent means every line is unknown,
   * which the surface states rather than hides.
   */
  readonly readRouteLine?: (ref: GeometryRef) => Promise<readonly Coordinate[] | null>;
  readonly recording?: RideRecordingWorkflow;
  readonly evaluateLiveSuggestion?: (
    navigation: SessionNavigationState,
    lastSuggestionAt: string | null,
    signal: AbortSignal,
  ) => Promise<LiveSuggestionResult>;
  readonly returnPlanner?: {
    plan(input: {
      readonly navigation: SessionNavigationState;
      readonly target: ExplicitReturnTarget;
      readonly mode: ReturnMode;
      readonly signal: AbortSignal;
      /** `loop` mode: a new loop of this many minutes from here. */
      readonly loopMinutes?: number;
      /** `loop` mode: shaping through these points (a loop's rest, a shared route). */
      readonly rejoin?: readonly Coordinate[];
    }): Promise<ReturnPlanResult>;
  };
  /** The numbers of a way home, without planning one to ride. */
  readonly estimateWayHome?: (input: {
    readonly navigation: SessionNavigationState;
    readonly target: ExplicitReturnTarget;
    readonly mode: "head-home";
    readonly signal: AbortSignal;
  }) => Promise<{ readonly durationSeconds: number; readonly distanceMeters: number } | null>;
  readonly readSavedHome?: () => Coordinate | null;
  /** Shared routes near a point, for Free Ride offers; absent means loops and home only. */
  readonly loadOfferCatalog?: (near: Coordinate, signal: AbortSignal) => Promise<readonly OfferCatalogRoute[]>;
  /** Free Ride puts up whole-ride offers (#14). Off unless the composition root asks. */
  readonly rideOffers?: boolean;
  /**
   * Says a Free Ride opportunity once, when it appears (COPILOT §6). The
   * adapter owns the voice and honours the rider's mute.
   */
  readonly announceOpportunity?: (text: string) => void;
  /** A haptic for an opportunity appearing, being taken, or Free Ride resuming. */
  readonly feelOpportunity?: (kind: "opportunity" | "accepted" | "returned") => void;
  /** Mid-ride replanning for a guided ride; absent means rerouting is not offered. */
  readonly reroutePlanner?: GuidedReroutePlanner;
  /** The ride's own stops, to know when one is behind the rider; `null` when the ride can't be read. */
  readonly readRideStops?: (rideId: RideId) => Promise<readonly StopPoint[] | null>;
  /** Ways home and around, found before they are wanted; absent means none are offered. */
  readonly waysOff?: WaysOff;
  /** Replan by itself when the rider leaves the route (default on). */
  readonly autoReroute?: boolean;
  readonly saveBacktrack?: (input: { readonly rideId: RideId; readonly coordinates: readonly Coordinate[]; readonly now: string }) => Promise<{ readonly revision: number; readonly geometryRef: GeometryRef; readonly line: readonly Coordinate[]; readonly waypoints: readonly BreadcrumbNavigationWaypoint[] }>;
  readonly createNavigationEngine?: (
    state: RideSessionState,
    routeLine: readonly Coordinate[],
    /** The line was just planned from where the rider is, so they are at its start. */
    routeStartsHere: boolean,
  ) => RideNavigationEngine;
  /** How far along a reopened ride was: what is left of it, until the first fix says exactly. */
  readonly progressMemory?: Pick<RideProgressMemory, "read">;
  /** Projects the store-owned active engine without copying its authority into the composition root. */
  readonly telemetryFromEngine?: (
    engine: RideNavigationEngine,
    instant: string,
  ) => RideFocusTelemetryInput | null;
  readonly now?: () => string;
  /** How often freshness is re-derived while a ride is open. */
  readonly tickIntervalMs?: number;
  /**
   * The engine's telemetry (progress, remaining, ETA). Absent means "the engine
   * has not answered", which the surface prints as `Unknown` — never as zero.
   */
  readonly telemetry?: RideFocusTelemetryProvider;
  /** Route-level conditions the ride carries; empty means none are known. */
  readonly routeWarnings?: () => readonly RouteWarning[];
  /** The timer source; injected so a test can drive the clock deterministically. */
  readonly setInterval?: (handler: () => void, ms: number) => number;
  readonly clearInterval?: (handle: number) => void;
  /** Where the strip's choices persist; absent keeps them for this page only. */
  readonly riderSettings?: RiderSettingsStoragePort;
  /**
   * A Free Ride's live telemetry (moving time, max speed) when it is not
   * recording. The composition root feeds it every session fix; the store
   * reads it for the strip, saves it on pause, on stop and when the page
   * hides, and drops it when the ride ends. Absent: Free Ride offers none.
   */
  readonly freeRideTelemetry?: FreeRideTelemetry;
  /** The same numbers for a guided ride, for its readouts only. */
  readonly guidedRideTelemetry?: FreeRideTelemetry;
  readonly saveSuggestionLine?: (line: readonly Coordinate[]) => Promise<GeometryRef>;
  readonly saveFreeRideSummary?: (input: {
    readonly state: RideSessionState;
    readonly telemetry: RecordingTelemetry | null;
    readonly acceptedGeometryRefs: readonly GeometryRef[];
  }) => Promise<RideId>;
  /**
   * Builds the device-motion adapter for the lean-angle beta (issue #12
   * follow-up). A factory, like `environment`, so `start()`/`stop()` own one
   * adapter's lifecycle each run. Absent: `motion.lean` reads unsupported.
   */
  readonly motion?: () => MotionPort;
}

const EMPTY_ENVIRONMENT: RideFocusEnvironmentSnapshot = {
  locationPermission: "unknown",
  wakeLock: "off",
  speech: "ready",
};

const NO_COORDINATES: readonly Coordinate[] = [];
const NO_SURFACE_RUNS: readonly SurfaceRunSpan[] = [];
const NO_TURN_INDEXES: readonly number[] = [];
let turnIndexCache: { readonly key: string; readonly indexes: readonly number[] } | null = null;
/** Turn instructions' line indexes; the same array while they do not change, so views do not recompute bends every fix. */
function turnIndexesOf(instructions: readonly { readonly geometryIndex?: number | undefined; readonly maneuver?: string | undefined; readonly type?: string | undefined }[] | undefined): readonly number[] {
  if (instructions === undefined || instructions.length === 0) return NO_TURN_INDEXES;
  const indexes = instructions
    .filter((instruction) => instruction.maneuver !== "straight" && instruction.type !== "finish" && instruction.type !== "continue")
    .flatMap((instruction) => typeof instruction.geometryIndex === "number" ? [instruction.geometryIndex] : []);
  const key = indexes.join(",");
  if (turnIndexCache?.key !== key) turnIndexCache = { key, indexes };
  return turnIndexCache.indexes;
}

function movingActivity(state: SessionNavigationState): boolean {
  return state.activity === "guided" || state.activity === "free" || state.activity === "track";
}

/**
 * What the navigation engine is built from: the activity, the bound route and
 * the line it will follow. The line is part of the identity because the engine
 * cannot guide (or even start) without geometry, and a line that arrives late
 * or is corrected has to rebuild it (08 §2, §5).
 */
function routeLineFingerprint(line: readonly Coordinate[]): string {
  const vertex = (point: Coordinate | undefined): string =>
    point === undefined ? "-" : `${point.lon.toFixed(5)},${point.lat.toFixed(5)}`;
  return `${line.length}:${vertex(line[0])}:${vertex(line[line.length - 1])}`;
}

export function createRideFocusStore(
  options: RideFocusStoreOptions,
): StoreApi<RideFocusStore> {
  const {
    controller,
    environment: createEnvironment,
    pointer,
    readRouteLine,
    recording,
    evaluateLiveSuggestion: evaluateSuggestion,
    returnPlanner,
    estimateWayHome,
    waysOff,
    readSavedHome = () => null,
    loadOfferCatalog,
    rideOffers = false,
    announceOpportunity,
    feelOpportunity,
    reroutePlanner,
    autoReroute = true,
    createNavigationEngine,
    progressMemory,
    telemetryFromEngine,
    now = (): string => new Date().toISOString(),
    tickIntervalMs = 1000,
    telemetry,
    riderSettings: riderSettingsStorage,
    freeRideTelemetry,
    guidedRideTelemetry,
    motion: createMotion,
    routeWarnings = (): readonly RouteWarning[] => [],
    setInterval: schedule = (handler, ms): number =>
      globalThis.setInterval(handler, ms) as unknown as number,
    clearInterval: unschedule = (handle): void => {
      globalThis.clearInterval(handle);
    },
  } = options;

  let environment: RideFocusEnvironmentPort | null = null;
  let unsubscribeEnvironment: (() => void) | null = null;
  let timer: number | null = null;
  let journalRetryPending = false;
  let nextJournalRetryAt = 0;
  let running = false;
  /** The activity the environment was last told about (8 §8). */
  let rideActive: boolean | null = null;
  let navigationEngine: RideNavigationEngine | null = null;
  let navigationEngineKey: string | null = null;
  /** The route the engine measures against; the session binds a new one a moment earlier. */
  let navigationEngineRouteId: unknown = null;
  let finishingRecording = false;
  let suggestionAbort: AbortController | null = null;
  let lastSuggestionAt: string | null = null;
  let lastSuggestionQueryAt = Number.NEGATIVE_INFINITY;
  let lastSuggestionPositionKey: string | null = null;
  let suggestionGeneration = 0;
  /** The opportunity on screen, and where the rider stood when it appeared. */
  let shownOpportunity: ShownOpportunity | null = null;
  /**
   * An accepted opportunity is a short guided excursion (FR-04): at its end
   * the ride goes back to Free Ride by itself. Armed once the rider has been
   * away from the end, so a short segment cannot finish on the spot.
   */
  let excursion: { readonly sessionId: string; readonly end: Coordinate; armed: boolean } | null = null;
  let pendingReturnAbort: AbortController | null = null;
  /** Free Ride offers (#14): what the rider said to each, and the planned offer. */
  let offerHistory: RideOfferHistory = EMPTY_OFFER_HISTORY;
  let offerCatalog: readonly OfferCatalogRoute[] | null = null;
  let offerCatalogLoading = false;
  let offerAbort: AbortController | null = null;
  let offerGeneration = 0;
  let offerEndedAtMs: number | null = null;
  let offerRequested = false;
  let lastRodeAtMs: number | null = null;
  let offerSession: string | null = null;
  /** Latest transient movement evidence used only to decide when a card may interrupt. */
  let offerAttention: RideOfferAttentionState = EMPTY_RIDE_OFFER_ATTENTION;
  let wayHomeFrom: { readonly at: Coordinate; readonly askedAtMs: number } | null = null;
  let shownOffer: {
    readonly unasked: boolean;
    readonly candidate: RideOfferCandidate;
    readonly plan: Extract<ReturnPlanResult, { readonly status: "planned" }>;
    readonly line: readonly Coordinate[];
  } | null = null;
  let rerouteAbort: AbortController | null = null;
  let lastRerouteAt = Number.NEGATIVE_INFINITY;
  /** The spot the current plan was made from, until the rider is on the line (auto-reroute.ts). */
  let plannedFrom: { readonly sessionId: string; readonly coordinate: Coordinate } | null = null;
  /** The session whose rider has been on the line, so its start is no longer the spot. */
  let onLineSession: string | null = null;
  /**
   * A guided ride's recovery return (Turn around, Easier way back) in force.
   * While set, reroutes re-plan this return instead of the authored ride, so a
   * missed turn on the way back never steers the rider to the old finish.
   */
  let activeReturn: {
    readonly sessionId: string;
    readonly mode: Extract<ReturnMode, "head-home" | "fatigue" | "turn-around" | "loop">;
    readonly target: ExplicitReturnTarget;
  } | null = null;
  let rerouteMessageAt = Number.NEGATIVE_INFINITY;
  /** The stops of the ride being ridden, and where they were last looked at. */
  let rideStops: { readonly ride: string; readonly stops: readonly StopPoint[] | null } | null = null;
  let stopsLookedAt = "";
  /** The session whose Free Ride telemetry was dropped at its end, so it is dropped once. */
  let liveTelemetryEndedFor: string | null = null;
  /** That session's final numbers, for the finish summary. */
  let guidedTelemetryEndedFor: string | null = null;
  let endedLiveTelemetry: RecordingTelemetry | null = null;
  let detachPageListeners: (() => void) | null = null;
  let unwatchRiderReports: (() => void) | null = null;

  // ---- Lean-angle beta (issue #12 follow-up) -------------------------------
  // Mutable across `start()`/`stop()`, like `environment`; the functions that
  // fold, subscribe and read it live inside the store callback below (they
  // need `get()`/`refresh()`, which only exist in that scope).
  let motion: MotionPort | null = null;
  let unsubscribeMotion: (() => void) | null = null;
  let leanState: LeanTelemetryState = INITIAL_LEAN_TELEMETRY_STATE;
  /** The latest raw sample, so `calibrateLean()` can re-zero synchronously rather than waiting on the next event. */
  let lastGravity: { readonly vector: Vector3; readonly atMs: number } | null = null;

  /** Saves the Free Ride telemetry now; it never throws. */
  function flushLiveTelemetry(): void {
    try {
      freeRideTelemetry?.flush();
      guidedRideTelemetry?.flush();
    } catch {
      // Live-only for this page.
    }
  }

  /** The page may be about to go (reload, tab switch, app switch): save what the throttle is holding. */
  function attachPageListeners(): void {
    if ((freeRideTelemetry === undefined && recording === undefined) || typeof window === "undefined") return;
    // iOS can drop the app any time after it leaves the screen, so the GPS points still
    // held go to storage on the way out, and any that failed go again on the way back.
    const savePoints = (): void => { void recording?.retry().catch(() => undefined); };
    const onPageHide = (): void => { flushLiveTelemetry(); savePoints(); };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flushLiveTelemetry();
      savePoints();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    detachPageListeners = () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }

  /** This frame's Free Ride telemetry; an ended ride's is dropped here, once. */
  function liveTelemetryFor(state: RideSessionState | null): RecordingTelemetry | null {
    if (freeRideTelemetry === undefined || state === null) return null;
    try {
      if (state.activity === "completed") {
        if (liveTelemetryEndedFor !== state.sessionId) {
          liveTelemetryEndedFor = state.sessionId;
          // The last numbers stay on the finish summary; the stored state goes.
          try {
            endedLiveTelemetry = freeRideTelemetry.snapshot(state);
          } catch {
            endedLiveTelemetry = null;
          }
          freeRideTelemetry.end();
        }
        return endedLiveTelemetry;
      }
      return freeRideTelemetry.snapshot(state);
    } catch {
      return null;
    }
  }

  /** The numbers behind a guided ride's readouts: this ride's own, or the Free Ride's it grew out of. */
  function guidedTelemetryFor(state: RideSessionState | null): RecordingTelemetry | null {
    if (guidedRideTelemetry === undefined || state === null) return null;
    try {
      if (state.activity === "completed") {
        if (guidedTelemetryEndedFor !== state.sessionId) { guidedTelemetryEndedFor = state.sessionId; guidedRideTelemetry.end(); }
        return null;
      }
      return guidedRideTelemetry.snapshot(state);
    } catch {
      return null;
    }
  }

  function currentRoutePointer(state: RideSessionState | null): RideFocusPointer | null {
    if (state === null) return null;
    const live = controller.routePresentation();
    if (live !== undefined) return live;
    const read = pointer.read();
    return read.status === "found" && read.pointer.sessionId === state.sessionId ? read.pointer : null;
  }

  async function changeRoute(
    event: RideSessionEvent,
    state: RideSessionState,
    route: Omit<RideFocusPointer, "version" | "sessionId" | "rideId" | "updatedAt">,
    acceptedRef?: GeometryRef,
  ) {
    const cached = pointer.read();
    const oldRefs = cached.status === "found" && cached.pointer.sessionId === state.sessionId
      ? cached.pointer.acceptedSuggestionGeometryRefs ?? [] : [];
    const attachedRefs = controller.routePresentation()?.acceptedSuggestionGeometryRefs ?? [];
    const refs = [...new Set([...oldRefs, ...attachedRefs, ...(acceptedRef === undefined ? [] : [acceptedRef])])].slice(-512);
    // A new way round is still the ride they picked; a ride accepted on the way is another one.
    const planned = cached.status === "found" && cached.pointer.sessionId === state.sessionId ? cached.pointer.plannedName : undefined;
    const next = {
      ...route,
      ...(planned === undefined || acceptedRef !== undefined ? {} : { plannedName: planned }),
      sessionId: state.sessionId,
      rideId: state.plan.rideId,
      updatedAt: event.at,
      ...(refs.length === 0 ? {} : { acceptedSuggestionGeometryRefs: refs }),
    };
    const result = await controller.dispatch(event, { version: 1, ...next });
    if (result.outcome === "applied" && result.persistence === "durable") {
      const current = pointer.read();
      const pendingDiscard = current.status === "found" && current.pointer.sessionId === next.sessionId
        ? current.pointer.pendingRecordingDiscardId : undefined;
      pointer.write({ ...next, ...(pendingDiscard === undefined ? {} : { pendingRecordingDiscardId: pendingDiscard }) });
    }
    return result;
  }

  function bindGuidedRoute(
    state: RideSessionState,
    plan: Extract<ReturnPlanResult | GuidedRerouteResult, { status: "planned" }>,
    acceptedRef?: GeometryRef,
  ) {
    return changeRoute(modeChangedEvent("guided", now(), plan.route), state, {
      routeGeometryRef: plan.routeGeometryRef,
      routeDurationSeconds: plan.durationSeconds,
      ...(plan.instructions === undefined ? {} : { instructions: plan.instructions }),
      ...("speedLimits" in plan && plan.speedLimits !== undefined ? { speedLimits: plan.speedLimits } : {}),
      ...("surfaceRuns" in plan && plan.surfaceRuns !== undefined ? { surfaceRuns: plan.surfaceRuns } : {}),
    }, acceptedRef);
  }

  const store = createStore<RideFocusStore>((set, get) => {
    /**
     * Re-derives the whole present-tense view from the controller, the device
     * environment and the clock. Every mutation path ends here, so there is
     * exactly one place a stale value could be introduced — and it is derived.
     */
    /**
     * Follow keeps the rider in view as they move (UX rework phase 7): the
     * camera steps to each fresh fix once it has moved far enough to matter.
     * A guided ride starts following on its first good fix unless the rider
     * has already moved the map themselves; a pan hands the camera back.
     */
    /** Where the last route fit framed the rider; follow waits until they move on. */
    let followedAt: Coordinate | null = null;
    let autoFollowArmed = true;
    let lastBearing: number | null = null;
    let lastCameraKey: string | null = null;
    /** How far into a turn the last frame was, so the next one eases out of it. */
    let lastApproach: { readonly approach: number; readonly at: number } | null = null;
    let snapBackTimer: ReturnType<typeof setTimeout> | null = null;
    let zoomHoldTimer: ReturnType<typeof setTimeout> | null = null;
    /** DV-07: the start question is asked once, until answered or the rider joins the line. */
    let farFromStartSettled = false;
    let farFromStartDismissed = false;
    /** The rider asked to ride this ride from its start (the note is used up by then). */
    let startAsked = false;
    /** The ways there and back the rider picked on the ride's page (#532, #533), read before the note is used up. */
    let day: DayPick | null = null;
    let noFixSince: number | null = null;
    let lastLocationRetryAt = Number.NEGATIVE_INFINITY;

    /** When an opening that found no fix says so after all. */
    let openingUntil = 0;

    function openingOver(navigation: SessionNavigationState | null, viewModel: RideFocusViewModel | null, atMs: number): boolean {
      if (navigation === null || viewModel === null || !movingActivity(navigation) || atMs >= openingUntil) return true;
      if (viewModel.warnings.some((warning) => warning.id === "location-denied")) return true;
      if (viewModel.position.quality !== "fresh-good") return false;
      // A routed ride has its fix; its first turn, or how far off the line it is, comes a beat later.
      return navigation.plan.route === null || viewModel.guidance.kind === "maneuver" || navigation.offRouteState === "off-route" || navigation.offRouteState === "rejoining";
    }

    function clearSnapBack(): void {
      if (snapBackTimer !== null) clearTimeout(snapBackTimer);
      snapBackTimer = null;
    }

    /** Drops the rider's zoom hold without touching the camera. */
    function clearZoomHold(): void {
      if (zoomHoldTimer !== null) clearTimeout(zoomHoldTimer);
      zoomHoldTimer = null;
      if (get().zoomHold !== null) set({ zoomHold: null });
    }

    /**
     * Follow keeps the rider in view as they move, heading-up and tilted
     * (DV-10): each fix re-aims the camera. A guided ride starts following on
     * its first good fix unless the rider has already moved the map; a pan
     * hands the camera back until Recenter, or until it snaps back by itself.
     */
    function followRider(viewModel: RideFocusViewModel | null, force = false): void {
      const position = viewModel?.mapPosition ?? null;
      if (position === null) return;
      if (!force && position.quality !== "fresh-good" && position.quality !== "fresh-poor") return;
      const current = get();
      if (!current.mapReady) return;
      if (!force && !current.follow && !autoFollowArmed) return;
      // A fit the ride just asked for (the whole route, a suggestion preview)
      // holds until the rider has moved on from where it was framed.
      if (!force && followedAt !== null) {
        if (haversine(followedAt, position.coordinate) < FOLLOW_STEP_METERS) return;
      }
      followedAt = null;
      autoFollowArmed = false;
      const navigation = current.navigation;
      const instant = Date.parse(now());
      const matched = navigation?.offRouteState === "on-route" && position.quality === "fresh-good";
      const camera = rideCameraFor({
        position: position.coordinate,
        headingDegrees: navigation?.position.headingDegrees ?? null,
        speedMps: navigation?.position.speedMps ?? null,
        routeLine: current.routeLine,
        // The same distance the turn card shows, not the one the instruction was issued at.
        maneuverMeters: viewModel?.guidance.kind === "maneuver" ? viewModel.guidance.maneuver.distanceMeters : null,
        alongMeters: matched ? navigationEngine?.snapshot().frame?.distanceAlongMeters ?? null : null,
        previousApproach: lastApproach === null ? null : { approach: lastApproach.approach, seconds: (instant - lastApproach.at) / 1_000 },
        roaming: navigation?.activity === "free" && current.suggestions === "on",
        previousBearing: lastBearing,
      });
      lastBearing = camera.bearing;
      lastApproach = { approach: camera.approach ?? 0, at: instant };
      // Two rider choices outlive a single fix: a zoom they pressed (until it
      // goes stale) and a north-up map. Both are applied here, in the one place
      // a follow frame is decided, so nothing can disagree about them.
      const heldZoom =
        current.zoomHold !== null && current.zoomHold.untilMs > instant
          ? current.zoomHold.zoom
          : camera.zoom;
      const bearing = current.northUp ? 0 : camera.bearing;
      const key = [
        camera.center.lon.toFixed(6),
        camera.center.lat.toFixed(6),
        bearing === null ? "-" : Math.round(bearing),
        heldZoom.toFixed(1),
        Math.round(camera.hillPitch),
        Math.round((camera.shift ?? 0) / 4),
      ].join(",");
      if (!force && key === lastCameraKey && current.follow && current.rideCamera !== null) return;
      lastCameraKey = key;
      set({
        follow: true,
        cameraHeld: false,
        rideBearing: camera.bearing,
        rideCamera: {
          token: (current.rideCamera?.token ?? current.cameraToken) + 1,
          camera: { ...camera, zoom: heldZoom, bearing },
        },
      });
    }

    /**
     * DV-07: a guided ride started far from its line asks before it re-plans.
     * Answered once per ride, and forgotten once the rider reaches the line.
     */
    function checkFarFromStart(navigation: SessionNavigationState): void {
      if (farFromStartSettled) return;
      if (navigation.activity !== "guided") return;
      if (activeReturn !== null) {
        farFromStartSettled = true;
        return;
      }
      const position = navigation.position;
      // Hundreds of metres decide this: a weak fix is plenty.
      if ((position.quality !== "fresh-good" && position.quality !== "fresh-poor") || position.coordinate === null) return;
      const line = get().routeLine;
      if (line.length < 2) return;
      // The matcher's progress means nothing this far off the line (it projects
      // anywhere), so only the distance to the line decides.
      const nearest = nearestOnLine(line, position.coordinate);
      if (nearest === null) return;
      // The rider asked to ride the whole ride from its start ("Ride to the
      // start", or "Ride this" from far away): only being at the start settles
      // it. A loop that happens to pass near them is not where they asked to begin.
      const start = line[0];
      if (start === undefined) return;
      const startMeters = haversine(position.coordinate, start);
      const askedForStart = startAsked || hasApproach(String(navigation.plan.rideId));
      if (askedForStart ? startMeters <= FAR_FROM_START_METERS : nearest.meters <= FAR_FROM_START_METERS) {
        farFromStartSettled = true;
        clearApproach();
        if (get().farFromStart !== null) set({ farFromStart: null });
        return;
      }
      // The rider already chose "Ride to the start" on the ride's card: no
      // second question, the way to the start is planned now.
      const pickedDay = dayFor(String(navigation.plan.rideId));
      if (position.quality === "fresh-good" && !get().rerouteBusy && takeApproach({ rideId: String(navigation.plan.rideId) })) {
        startAsked = true;
        day = pickedDay;
        void get().headToStart();
        return;
      }
      const meters = Math.round(startMeters);
      if (farFromStartDismissed) return;
      const shown = get().farFromStart;
      if (shown === null || Math.abs(shown.meters - meters) > 100) set({ farFromStart: { meters } });
    }

    /** DV-10: "Retry happens automatically" — a silent source gets restarted. */
    function autoRetryLocation(navigation: SessionNavigationState, instant: string): void {
      const at = Date.parse(instant);
      if (!movingActivity(navigation) || navigation.position.quality !== "unavailable") {
        noFixSince = null;
        return;
      }
      if (get().environment.locationPermission === "denied") return;
      noFixSince ??= at;
      if (at - noFixSince < AUTO_RETRY_LOCATION_MS || at - lastLocationRetryAt < AUTO_RETRY_LOCATION_MS) return;
      lastLocationRetryAt = at;
      void navigationEngine?.retryPosition?.();
    }

    /** Persists the strip's choices and re-derives the frame so they show now. */
    function saveRiderSettings(next: RiderSettings): void {
      riderSettingsStorage?.write(next);
      set({ riderSettings: next });
      refresh();
    }

    // ---- Lean-angle beta (issue #12 follow-up) -----------------------------

    function onGravitySample(vector: Vector3, atMs: number): void {
      lastGravity = { vector, atMs };
      leanState = sampleLean(leanState, vector, atMs);
      refresh();
    }

    /** Lazily subscribes the first time the rider's stored choices actually want Lean, in either layout. */
    function ensureMotionSubscribed(): void {
      if (motion === null || unsubscribeMotion !== null) return;
      const preferences = get().riderSettings.uiPreferences;
      const wantsLean = preferences.rideMetrics.includes("motion.lean") || preferences.recordingMetrics.includes("motion.lean");
      if (!wantsLean) return;
      unsubscribeMotion = motion.subscribe(onGravitySample);
    }

    /** The strip's own reading, computed from the fold and the port's permission state — never fabricated. */
    function leanSnapshot(): LeanMetricSnapshot {
      const shared = {
        maxLeftDegrees: leanState.maxLeftDegrees,
        maxRightDegrees: leanState.maxRightDegrees,
        sampledAtMs: leanState.lastSampleAtMs,
      };
      if (motion === null || !motion.supported()) return { availability: "unsupported", degrees: null, ...shared };
      if (motion.permission() === "denied") return { availability: "denied", degrees: null, ...shared };
      if (leanState.reference !== null) return { availability: "ready", degrees: leanState.smoothedDegrees, ...shared };
      return { availability: motion.permission() === "granted" ? "calibrating" : "permission-needed", degrees: null, ...shared };
    }

    /** The rider's "calibrate" (picked while stopped): re-zeroes from the freshest sample, or waits for one. */
    function calibrateLean(): void {
      if (lastGravity === null) return;
      const next = calibrateLeanState(lastGravity.vector, lastGravity.atMs);
      if (next === null) return;
      leanState = next;
      refresh();
    }

    /** The rider picked Lean (a slot, or a preset that includes it): ask the platform, from this same gesture. */
    function primeMotionIfChosen(ids: readonly RideMetricId[]): void {
      if (!ids.includes("motion.lean") || motion === null) return;
      ensureMotionSubscribed();
      void motion.requestPermission().then(() => refresh());
    }

    /** The last on-route distance and time left of the current route. */
    let heldRoute: {
      readonly routeId: unknown;
      readonly telemetry: RideFocusTelemetryInput;
      /** The line a whole-route answer was measured on, before the rider is matched. */
      readonly measuredOn?: readonly Coordinate[];
    } | null = null;
    /**
     * The plan's surface runs, kept past the pointer's clear so the finished
     * ride's card can still say which miles were dirt. The session id is part of
     * the entry: another ride never inherits them.
     */
    let cardSurfaceRuns: { readonly sessionId: string; readonly runs: readonly SurfaceRunSpan[] } | null = null;
    /** The finished ride's card, built once per finished line, not once a second. */
    let cardCache: { readonly key: string; readonly card: RideCard } | null = null;

    function refresh(): void {
      if (!running) return;
      ensureMotionSubscribed();
      const state = controller.snapshot();
      const snapshot = environment?.snapshot() ?? EMPTY_ENVIRONMENT;
      const instant = now();
      const navigation = state === null ? null : deriveSessionNavigation(state, { now: instant });
      const current = get();
      const recordingSnapshot = recording?.snapshot() ?? null;
      const liveTelemetry = liveTelemetryFor(state);
      const routePointer = currentRoutePointer(state);
      const surfaceRuns = routePointer?.surfaceRuns ?? NO_SURFACE_RUNS;
      if (state !== null && surfaceRuns.length > 0) cardSurfaceRuns = { sessionId: state.sessionId, runs: surfaceRuns };
      const turnIndexes =
        routePointer !== null ? turnIndexesOf(routePointer.instructions) : NO_TURN_INDEXES;
      const heldRouteId = navigation?.plan.route?.routeId ?? null;
      // A new route is bound while the engine still follows the old line. Its
      // answers are about that line, so the last held numbers stay until it swaps.
      const swappingRoute = heldRouteId !== null && navigationEngine !== null && navigationEngineRouteId !== heldRouteId;
      const routeTelemetry =
        navigation === null || swappingRoute
          ? null
          : navigationEngine !== null && telemetryFromEngine !== undefined
            ? telemetryFromEngine(navigationEngine, instant)
            : telemetry?.(instant) ?? null;
      // The last distance and time left while the matcher held the rider on the
      // line, so the strip never blanks while a route exists (off route,
      // rerouting). A different route starts again from nothing.
      if (heldRoute !== null && heldRoute.routeId !== heldRouteId && !swappingRoute) heldRoute = null;
      if (
        heldRouteId !== null &&
        routeTelemetry !== null &&
        navigation?.offRouteState === "on-route" &&
        routeTelemetry.remainingDistanceMeters !== null &&
        navigation.position.quality !== "stale" &&
        navigation.position.quality !== "unavailable"
      ) {
        heldRoute = { routeId: heldRouteId, telemetry: routeTelemetry };
      }
      // Before the rider is first matched on the line (a ride that starts off the
      // route), the whole route's distance and time are the honest numbers left.
      // A new route is bound a moment before its line is loaded: numbers measured
      // on the old line are measured again, or a 75 mi ride kept reading 38 mi.
      if (heldRoute?.measuredOn !== undefined && heldRoute.measuredOn !== current.routeLine) heldRoute = null;
      if (heldRouteId !== null && heldRoute === null && current.routeLine.length >= 2) {
        // A ride reopened at mile 42 has 23 left, not its whole 65 again.
        const whole = routeLengthMeters(current.routeLine);
        const ridden = state === null ? 0 : Math.min(whole, progressMemory?.read(state.sessionId, heldRouteId) ?? 0);
        const duration = routePointer?.routeDurationSeconds ?? null;
        heldRoute = {
          routeId: heldRouteId,
          measuredOn: current.routeLine,
          telemetry: {
            routeProgress: null,
            remainingDistanceMeters: whole - ridden,
            remainingDurationSeconds: duration === null || whole === 0 ? duration : duration * (1 - ridden / whole),
            etaIso: null,
          },
        };
      }
      let rideCard: RideCard | null = null;
      if (
        state !== null &&
        navigation?.activity === "completed" &&
        navigation.endReason === "completed" &&
        recordingSnapshot !== null
      ) {
        const line = recordingSnapshot.recapLine ?? current.recordedLine;
        const key = `${state.sessionId}:${line.length}:${recordingSnapshot.status}:${Boolean(recordingSnapshot.recap)}:${current.riderSettings.units}`;
        if (cardCache?.key !== key) {
          cardCache = {
            key,
            card: recordingSnapshot.recap ? buildStoredRideCard({
              summary: recordingSnapshot.summary, line, units: current.riderSettings.units,
              title: "", savedAt: navigation.startedAt, recap: recordingSnapshot.recap,
            }) : rideCardFromTelemetry({
              telemetry: recordingSnapshot.telemetry,
              line,
              surfaceRuns:
                cardSurfaceRuns !== null && cardSurfaceRuns.sessionId === state.sessionId
                  ? cardSurfaceRuns.runs
                  : null,
              units: current.riderSettings.units,
              startedAt: navigation.startedAt,
              endedAt: navigation.endedAt,
            }),
          };
        }
        rideCard = cardCache.card;
      }
      const viewModel =
        navigation === null
          ? null
          : buildRideFocusViewModel({
              navigation,
              environment: snapshot,
              // The ride alone (38 mi, 9:54) is not how far it is, or when it ends, from 40 mi away.
              telemetry: current.findingStart ? null : routeTelemetry,
              heldRouteTelemetry: current.findingStart ? null : heldRoute?.telemetry ?? null,
              recordingSummary: recordingSnapshot?.summary ?? null,
              recordingTelemetry: recordingSnapshot?.telemetry ?? null,
              liveTelemetry,
              guidedTelemetry: liveTelemetry ?? guidedTelemetryFor(state),
              lean: leanSnapshot(),
              recordingStatus: recordingSnapshot?.status ?? null,
              bufferedRecordingPointCount: recordingSnapshot?.bufferedPointCount ?? 0,
              recordingLibraryCommitted: recordingSnapshot?.libraryCommitted ?? false,
              recordingSourceDeleted: recordingSnapshot?.sourceDeleted ?? false,
              now: now(),
              routeGeometry: current.routeLine,
              routeWarnings: routeWarnings(),
              mapReady: current.mapReady,
              riderSettings: current.riderSettings,
              readoutPage: current.readoutPage,
              suggestions: state?.suggestions ?? "off",
              surfaceRuns,
            });
      const fix = navigation?.position.coordinate ?? null;
      set({
        navigation,
        journalWriteFailed: controller.journalWriteFailed(),
        sunlight: fix === null ? null : sunState(fix, Date.parse(instant)),
        suggestions: state?.suggestions ?? "off",
        canSaveFreeRideSummary: options.saveFreeRideSummary !== undefined && state !== null &&
          (state.activity === "free" || state.resumeActivity === "free" || liveTelemetry !== null),
        ...(!state || navigation?.activity !== "free" || state.suggestions !== "on"
          ? { liveSuggestion: null, suggestionPreviewLine: NO_COORDINATES, suggestionBusy: false }
          : {}),
        environment: snapshot,
        viewModel,
        rideCard,
        riddenRideId: rideCard === null ? null : recordingSnapshot?.savedRideId ?? null,
        surfaceRuns,
        turnIndexes,
      });
      if (get().opening !== null && openingOver(navigation, viewModel, Date.parse(instant))) set({ opening: null });
      followRider(viewModel);
      if (navigation !== null) {
        checkFarFromStart(navigation);
        autoRetryLocation(navigation, instant);
      }
      if (get().rerouteMessage !== null && !get().rerouteBusy && Date.parse(instant) - rerouteMessageAt > REROUTE_MESSAGE_MS) {
        set({ rerouteMessage: null });
      }
      if (state !== null && navigation !== null) watchStops(state, navigation, swappingRoute);
      if (navigation !== null) maybeAutoReroute(navigation, instant);
      if (state !== null && navigation !== null) {
        trackOpportunity(navigation, instant);
        maybeFinishExcursion(state, navigation);
      }
      if (state !== null && navigation !== null) scheduleSuggestionQuery(state, navigation);
      if (state !== null && navigation !== null) scheduleRideOffer(state, navigation, instant);
      if (state !== null && navigation !== null) measureWayHome(state, navigation, instant);
      syncRideActivity(navigation);
      syncTimer(navigation);
    }

    /**
     * Marks the ride's next stop as done once the rider has gone by it, and
     * keeps the one after it at hand. Without this no stop was ever behind the
     * rider, and a turn missed after lunch planned the way back to lunch.
     */
    function watchStops(state: RideSessionState, navigation: SessionNavigationState, swappingRoute: boolean): void {
      const { rideId, rideRevision } = state.plan;
      const ride = `${rideId}|${rideRevision}`;
      if (navigation.activity !== "guided" || state.plan.route === null || activeReturn?.sessionId === state.sessionId) {
        stopsLookedAt = "";
        if (get().nextStop !== null) set({ nextStop: null });
        return;
      }
      if (rideStops?.ride !== ride) {
        const mine = { ride, stops: null };
        rideStops = mine;
        void options.readRideStops?.(rideId).then((stops) => {
          if (!running || rideStops !== mine || stops === null) return;
          rideStops = { ride, stops };
          refresh();
        }, () => undefined);
      }
      const alongMeters = navigationEngine?.snapshot().frame?.distanceAlongMeters;
      const line = get().routeLine;
      if (swappingRoute || alongMeters === undefined || line.length < 2 || navigation.offRouteState !== "on-route") return;
      const { remainingStopIds } = state;
      const key = [state.sessionId, state.plan.route.routeId, Math.floor(alongMeters / STOP_LOOK_METERS), rideStops?.stops?.length, ...remainingStopIds].join("|");
      if (key === stopsLookedAt) return;
      stopsLookedAt = key;
      const stops = rideStops?.stops ?? [];
      const head = stops.find((stop) => stop.id === remainingStopIds[0]);
      if (head !== undefined && stopPassed(line, chainage(line), alongMeters, head.coordinate)) {
        // Looks here again at the stop after it.
        void controller.dispatch(waypointArrivedEvent(now())).then(refresh).catch(() => { stopsLookedAt = ""; });
        return;
      }
      const pending = remainingStopIds.flatMap((id) => stops.find((stop) => stop.id === id) ?? []);
      const nextStop = nextStopAhead({ line, alongMeters, pending, instructions: currentRoutePointer(state)?.instructions });
      const shown = get().nextStop;
      if (shown?.label !== nextStop?.label || shown?.alongMeters !== nextStop?.alongMeters || shown?.stopId !== nextStop?.stopId) set({ nextStop });
    }

    /**
     * RM-6: a spot the rider reports on the line ahead reroutes the ride in
     * progress around it, through the same reroute (same card, same voice).
     * Reports already stored when the ride screen opened change only new plans.
     */
    function watchRiderReports(): void {
      const key = (ring: readonly Coordinate[]): string => ring.map((point) => `${point.lon.toFixed(6)},${point.lat.toFixed(6)}`).join(";");
      const seen = new Set(currentRiderReportRings().map(key));
      unwatchRiderReports = subscribeRiderReports(() => {
        const rings = currentRiderReportRings();
        const fresh = rings.filter((ring) => !seen.has(key(ring)));
        for (const ring of rings) seen.add(key(ring));
        if (!running || fresh.length === 0 || reroutePlanner === undefined) return;
        const state = controller.snapshot();
        if (state === null || state.activity !== "guided" || state.plan.route === null) return;
        const along = navigationEngine?.snapshot().frame?.distanceAlongMeters;
        // The rider marks the spot where they stand: that reroutes too, even
        // when they are off the line or stopped just past its last match.
        const rider = (controller.navigationState() ?? deriveSessionNavigation(state, { now: now() })).position.coordinate;
        const standsInIt = rider !== null && fresh.some((ring) => pointInRing(rider, ring));
        if (!standsInIt && (along === undefined || !reportBlocksLineAhead(fresh, get().routeLine, along))) return;
        void get().reroute(undefined, { reason: "report" });
      });
    }

    /**
     * Off the route with a good fix: plan a way back from here, as a sat-nav
     * does, at most once per cooldown so a rider exploring a side road is not
     * replanned on every fix.
     */
    function maybeAutoReroute(navigation: SessionNavigationState, instant: string): void {
      const { sessionId, position } = navigation;
      if (navigation.offRouteState === "on-route") {
        plannedFrom = null;
        onLineSession = sessionId;
      } else if (
        plannedFrom?.sessionId !== sessionId && onLineSession !== sessionId &&
        navigation.activity === "guided" && position.quality === "fresh-good" && position.coordinate !== null
      ) {
        // The ride's own first spot: its plan was just made from here.
        plannedFrom = { sessionId, coordinate: position.coordinate };
      }
      if (!autoReroute || reroutePlanner === undefined || get().rerouteBusy || get().noSignal) return;
      // DV-07: far from the start, the rider decides; nothing re-plans silently.
      if (!farFromStartSettled || get().farFromStart !== null) return;
      if (navigation.activity !== "guided" || navigation.offRouteState !== "off-route") return;
      if (navigation.position.quality !== "fresh-good") return;
      if (Date.parse(instant) - lastRerouteAt < AUTO_REROUTE_COOLDOWN_MS) return;
      if (position.coordinate === null) return;
      const verdict = autoRerouteVerdict({
        plannedFrom: plannedFrom?.sessionId === sessionId ? plannedFrom.coordinate : null,
        position: position.coordinate,
        accuracyMeters: position.accuracyMeters,
        line: get().routeLine,
      });
      if (verdict === "closer") plannedFrom = { sessionId, coordinate: position.coordinate };
      if (verdict !== "plan") return;
      void get().reroute(undefined, { automatic: true });
    }

    /**
     * FR-03: an opportunity lives by the road, not by the query clock. It goes
     * when the rider passes its decision point or it grows old; meanwhile the
     * distance on the card counts down.
     */
    function trackOpportunity(navigation: SessionNavigationState, instant: string): void {
      const suggestion = get().liveSuggestion;
      if (suggestion === null || shownOpportunity === null || shownOpportunity.suggestion.id !== suggestion.id) {
        shownOpportunity = suggestion === null ? null : shownOpportunity;
        return;
      }
      const coordinate = navigation.position.coordinate;
      if (navigation.position.quality !== "fresh-good" || coordinate === null) return;
      const progress = opportunityProgress(shownOpportunity, coordinate, navigation.position.headingDegrees, instant);
      if (progress.status === "expired") {
        shownOpportunity = null;
        set({
          liveSuggestion: null,
          liveSuggestionDistanceMeters: null,
          suggestionPreviewLine: NO_COORDINATES,
          freeRideStatusMessage: null,
        });
        return;
      }
      if (progress.distanceToDecisionMeters !== get().liveSuggestionDistanceMeters) {
        set({ liveSuggestionDistanceMeters: progress.distanceToDecisionMeters });
      }
    }

    /** FR-04: the end of a taken opportunity hands the ride back to Free Ride. */
    function maybeFinishExcursion(state: RideSessionState, navigation: SessionNavigationState): void {
      if (excursion === null) return;
      const activity = navigation.activity === "paused" ? navigation.resumeActivity : navigation.activity;
      if (state.sessionId !== excursion.sessionId || activity !== "guided") {
        excursion = null;
        return;
      }
      const coordinate = navigation.position.coordinate;
      if (navigation.activity !== "guided" || navigation.position.quality !== "fresh-good" || coordinate === null) return;
      const toEnd = haversine(coordinate, excursion.end);
      if (toEnd > EXCURSION_ARM_METERS) excursion.armed = true;
      if (!excursion.armed || toEnd > EXCURSION_END_METERS) return;
      excursion = null;
      void get().continueFreeRide().then(() => {
        if (controller.snapshot()?.activity !== "free") return;
        feelOpportunity?.("returned");
        set({ freeRideStatusMessage: "Back to Free Ride." });
      });
    }

    /** The way home, measured again every couple of miles: a glance answers "how far out am I?". */
    function measureWayHome(state: RideSessionState, navigation: SessionNavigationState, instant: string): void {
      if (estimateWayHome === undefined || navigation.activity !== "free") {
        if (get().wayHome !== null) set({ wayHome: null });
        wayHomeFrom = null;
        return;
      }
      const here = navigation.position.quality === "fresh-good" ? navigation.position.coordinate : null;
      if (here === null || get().noSignal || get().returnBusy) return;
      const nowMs = Date.parse(instant);
      if (wayHomeFrom !== null && (haversine(wayHomeFrom.at, here) < WAY_HOME_STEP_METERS || nowMs - wayHomeFrom.askedAtMs < WAY_HOME_STEP_MS)) return;
      const savedHome = readSavedHome();
      const target = resolveHeadHomeTarget({ savedHome, sessionStart: state.sessionStartPosition });
      if (target === null) return;
      const from = { at: here, askedAtMs: nowMs };
      wayHomeFrom = from;
      if (haversine(target.coordinate, here) < WAY_HOME_NEAR_METERS) {
        if (get().wayHome !== null) set({ wayHome: null });
        return;
      }
      void estimateWayHome({ navigation, target, mode: "head-home", signal: AbortSignal.timeout(20_000) })
        .catch(() => null)
        .then((answer) => {
          // A number that can't be refreshed is wrong by now: none is better.
          if (running && wayHomeFrom === from) set({ wayHome: answer === null ? null : { ...answer, savedHome: savedHome !== null } });
        });
    }

    function clearRideOffer(): void {
      const hadPublicOffer = get().rideOffer !== null || get().rideOfferBusy;
      const hadPrivateOffer = shownOffer !== null;
      offerGeneration += 1;
      offerAbort?.abort();
      offerAbort = null;
      shownOffer = null;
      if (hadPublicOffer || hadPrivateOffer) {
        set({ rideOffer: null, rideOfferBusy: false, suggestionPreviewLine: NO_COORDINATES });
      }
    }

    /** A loop is ridden from the point nearest the rider; a line from its start. */
    function offerRejoin(route: OfferCatalogRoute, here: Coordinate): readonly Coordinate[] {
      const line = route.line;
      const first = line[0];
      const last = line.at(-1);
      const loop = first !== undefined && last !== undefined && haversine(first, last) < 2_000;
      let ordered = line;
      if (loop) {
        let nearest = 0;
        line.forEach((vertex, index) => {
          if (haversine(vertex, here) < haversine(line[nearest] as Coordinate, here)) nearest = index;
        });
        ordered = [...line.slice(nearest), ...line.slice(1, nearest + 1)];
      }
      return loopRejoinAnchors(ordered, [], 0);
    }

    function observeRideOfferAttention(navigation: SessionNavigationState, instant: string): boolean {
      const result = evaluateRideOfferAttention({
        speedMps: navigation.position.speedMps,
        headingDegrees: navigation.position.headingDegrees,
        observedAtMs: navigation.position.observedAt === null ? null : Date.parse(navigation.position.observedAt),
        nowMs: Date.parse(instant),
        instructionDistanceMeters: navigation.instruction?.distanceMeters ?? null,
        state: offerAttention,
      });
      offerAttention = result.state;
      return result.allowed;
    }

    /**
     * Free Ride offers (#14): while the rider roams with suggestions on, plan
     * the best whole ride from here and put it up as a card, as Uber does for
     * drivers. One at a time, and only while they stand still, unless they ask.
     */
    function scheduleRideOffer(state: RideSessionState, navigation: SessionNavigationState, instant: string): void {
      const eligible = rideOffers && navigation.activity === "free" && state.suggestions === "on" &&
        returnPlanner !== undefined;
      if (offerSession !== state.sessionId) {
        clearRideOffer();
        offerSession = state.sessionId;
        offerHistory = EMPTY_OFFER_HISTORY;
        offerEndedAtMs = null;
        lastRodeAtMs = null;
        offerAttention = EMPTY_RIDE_OFFER_ATTENTION;
        offerRequested = false;
      }
      const riding = (navigation.position.speedMps ?? 0) >= OFFER_RODE_OFF_MPS;
      if (riding) lastRodeAtMs = Date.parse(instant);
      if (!eligible) {
        if (shownOffer !== null || get().rideOffer !== null || get().rideOfferBusy) clearRideOffer();
        offerAttention = EMPTY_RIDE_OFFER_ATTENTION;
        return;
      }
      const nowMs = Date.parse(instant);
      const offer = get().rideOffer;
      if (offer !== null) {
        // Rode off without taking it: it has had its look, and a good road may be next.
        if (shownOffer?.unasked === true && riding) {
          get().skipRideOffer();
          return;
        }
        if (nowMs - Date.parse(offer.shownAt) >= offer.lifetimeMs) get().skipRideOffer();
        return;
      }
      if (!observeRideOfferAttention(navigation, instant)) return;
      if (get().rideOfferBusy || get().returnBusy || get().liveSuggestion !== null || get().suggestionBusy) return;
      const here = navigation.position.quality === "fresh-good" ? navigation.position.coordinate : null;
      if (here === null) return;
      const timing = rideOfferTiming({
        speedMps: navigation.position.speedMps,
        nowMs,
        lastOfferEndedAtMs: offerEndedAtMs,
        lastRodeAtMs,
        requested: offerRequested,
      });
      if (!timing.mayOffer) return;
      if (offerCatalog === null && loadOfferCatalog !== undefined) {
        if (offerCatalogLoading) return;
        offerCatalogLoading = true;
        const catalogAbort = new AbortController();
        void loadOfferCatalog(here, catalogAbort.signal)
          .then((routes) => { offerCatalog = routes; })
          .catch(() => { offerCatalog = []; })
          .finally(() => { offerCatalogLoading = false; });
        return;
      }
      const candidate = rankRideOffers({
        position: here,
        headingDegrees: navigation.position.headingDegrees,
        catalog: offerCatalog ?? [],
        home: readSavedHome(),
        history: offerHistory,
      })[0];
      if (candidate === undefined) return;
      const unasked = !offerRequested;
      offerRequested = false;
      void planRideOffer(state, navigation, candidate, here, timing.lifetimeMs, unasked);
    }

    async function planRideOffer(
      state: RideSessionState,
      navigation: SessionNavigationState,
      candidate: RideOfferCandidate,
      here: Coordinate,
      lifetimeMs: number,
      unasked: boolean,
    ): Promise<void> {
      if (returnPlanner === undefined) return;
      offerAbort?.abort();
      const abort = new AbortController();
      const generation = ++offerGeneration;
      offerAbort = abort;
      set({ rideOfferBusy: true });
      const backHere: ExplicitReturnTarget = { kind: "session-start", coordinate: here, label: "Back here" };
      let plan: ReturnPlanResult;
      try {
        plan = candidate.kind === "home"
          ? await returnPlanner.plan({
              navigation,
              target: { kind: "saved-home", coordinate: candidate.home, label: "Home" },
              mode: "head-home",
              signal: abort.signal,
            })
          : candidate.kind === "loop"
            ? await returnPlanner.plan({ navigation, target: backHere, mode: "loop", loopMinutes: candidate.minutes, signal: abort.signal })
            : await returnPlanner.plan({
                navigation,
                target: backHere,
                mode: "loop",
                rejoin: offerRejoin(candidate.route, here),
                signal: abort.signal,
              });
      } catch {
        plan = { status: "unavailable", reason: "no-route" };
      }
      if (!running || offerAbort !== abort || offerGeneration !== generation) return;
      offerAbort = null;
      const current = controller.snapshot();
      if (
        current === null ||
        current.sessionId !== state.sessionId ||
        current.activity !== "free" ||
        current.suggestions !== "on" ||
        get().liveSuggestion !== null ||
        get().suggestionBusy
      ) {
        set({ rideOfferBusy: false });
        return;
      }
      const currentNavigation = controller.navigationState();
      if (
        currentNavigation === null ||
        currentNavigation.sessionId !== state.sessionId ||
        currentNavigation.activity !== "free" ||
        !observeRideOfferAttention(currentNavigation, now())
      ) {
        set({ rideOfferBusy: false });
        return;
      }
      if (plan.status !== "planned") {
        // An offer that can't be routed is dropped quietly; the next one follows.
        offerHistory = { ...offerHistory, skippedIds: new Set([...offerHistory.skippedIds, candidate.id]) };
        set({ rideOfferBusy: false });
        return;
      }
      // An offer is only a preview until accepted; resolving its geometry must
      // not replace the active guided route underneath the card.
      const line = await resolveRouteLine(plan.routeGeometryRef);
      if (!running || offerGeneration !== generation) return;
      if (line === null || line.length < 2) {
        offerHistory = { ...offerHistory, skippedIds: new Set([...offerHistory.skippedIds, candidate.id]) };
        set({ rideOfferBusy: false, suggestionPreviewLine: NO_COORDINATES });
        return;
      }
      const latest = controller.snapshot();
      const latestNavigation = controller.navigationState();
      if (
        latest === null ||
        latest.sessionId !== state.sessionId ||
        latest.activity !== "free" ||
        latest.suggestions !== "on" ||
        get().liveSuggestion !== null ||
        get().suggestionBusy ||
        latestNavigation === null ||
        latestNavigation.sessionId !== state.sessionId ||
        !observeRideOfferAttention(latestNavigation, now())
      ) {
        set({ rideOfferBusy: false });
        return;
      }
      const summary = summarizeRideOffer(candidate, plan);
      shownOffer = { candidate, plan, line, unasked };
      set({
        rideOfferBusy: false,
        rideOffer: { id: candidate.id, kind: candidate.kind, summary, shownAt: now(), lifetimeMs },
        suggestionPreviewLine: line,
      });
      feelOpportunity?.("opportunity");
      announceOpportunity?.(summary.spoken);
    }

    function scheduleSuggestionQuery(
      state: RideSessionState,
      navigation: SessionNavigationState,
    ): void {
      if (
        navigation.activity !== "free" ||
        state.suggestions !== "on" ||
        evaluateSuggestion === undefined
      ) {
        if (suggestionAbort !== null) {
          suggestionAbort.abort();
          suggestionAbort = null;
        }
        return;
      }
      if (
        navigation.position.quality !== "fresh-good" ||
        navigation.position.coordinate === null ||
        navigation.position.observedAt === null
      ) {
        suggestionAbort?.abort();
        suggestionAbort = null;
        if (get().liveSuggestion !== null || get().suggestionBusy) {
          set({
            liveSuggestion: null,
            suggestionPreviewLine: NO_COORDINATES,
            suggestionBusy: false,
            freeRideStatusMessage: "Live suggestions need a fresh, accurate location.",
          });
        }
        return;
      }
      if (get().freeRideStatusMessage === "Live suggestions need a fresh, accurate location.") {
        set({ freeRideStatusMessage: null });
      }
      // A valid opportunity stands until it is taken or passed; a query tick
      // must never replace or erase it (FR-03).
      if (get().liveSuggestion !== null) return;
      // One card at a time: a ride offer on screen holds the road suggestions.
      if (get().rideOffer !== null || get().rideOfferBusy) return;
      const positionKey = `${state.sessionId}:${navigation.position.observedAt}`;
      if (positionKey === lastSuggestionPositionKey) return;
      lastSuggestionPositionKey = positionKey;
      const instant = Date.parse(now());
      if (instant - lastSuggestionQueryAt < LOOK_AHEAD_MS) return;
      lastSuggestionQueryAt = instant;

      suggestionAbort?.abort();
      const abort = new AbortController();
      suggestionAbort = abort;
      const generation = ++suggestionGeneration;
      set({
        suggestionBusy: true,
        freeRideError: null,
        freeRideStatusMessage: "Looking for roads ahead…",
      });
      void evaluateSuggestion(navigation, lastSuggestionAt, abort.signal).then(async (result) => {
        if (!running || abort.signal.aborted || generation !== suggestionGeneration) return;
        if (result.status === "suggestion") {
          const previewLine = await resolveRouteLine(result.suggestion.routeGeometryRef ?? null);
          if (!running || abort.signal.aborted || generation !== suggestionGeneration) return;
          if (get().rideOffer !== null || get().rideOfferBusy) {
            suggestionAbort = null;
            set({ liveSuggestion: null, suggestionBusy: false });
            return;
          }
          if (previewLine === null || previewLine.length < 2) {
            suggestionAbort = null;
            set({
              liveSuggestion: null,
              suggestionPreviewLine: NO_COORDINATES,
              suggestionBusy: false,
              freeRideStatusMessage: "The suggested route line is unavailable right now.",
            });
            return;
          }
          const current = controller.snapshot();
          const currentNavigation = controller.navigationState();
          suggestionAbort = null;
          if (
            current?.suggestions !== "on" || current.activity !== "free" ||
            currentNavigation === null ||
            currentNavigation.position.quality !== "fresh-good" || currentNavigation.position.coordinate === null
          ) {
            set({ liveSuggestion: null, suggestionPreviewLine: NO_COORDINATES, suggestionBusy: false });
            return;
          }
          lastSuggestionAt = now();
          shownOpportunity = showOpportunity(result.suggestion, currentNavigation.position.coordinate, lastSuggestionAt);
          set({
            liveSuggestion: result.suggestion,
            liveSuggestionDistanceMeters: result.suggestion.distanceToDecisionMeters,
            suggestionPreviewLine: previewLine ?? NO_COORDINATES,
            suggestionBusy: false,
            freeRideStatusMessage: null,
            freeRideError: null,
          });
          // Heard first (§6): said once, felt once. A critical warning on screen
          // outranks an optional road, so it stays silent then.
          const critical = get().viewModel?.warnings.some((warning) => warning.severity === "critical") ?? false;
          if (!critical) {
            announceOpportunity?.(spokenOpportunity(result.suggestion, result.suggestion.distanceToDecisionMeters));
            feelOpportunity?.("opportunity");
          }
          // The preview is scene content only. An unsolicited opportunity must
          // never take camera ownership from the heading-up ride camera.
          refresh();
        } else {
          if (get().rideOffer !== null || get().rideOfferBusy) {
            suggestionAbort = null;
            set({ liveSuggestion: null, suggestionBusy: false });
            return;
          }
          suggestionAbort = null;
          set({
            liveSuggestion: null,
            suggestionPreviewLine: NO_COORDINATES,
            suggestionBusy: false,
            freeRideStatusMessage: result.reason === "gps"
              ? "Live suggestions need a fresh, accurate location."
              : "No suitable route is available ahead right now.",
          });
        }
      }).catch(() => {
        if (!running || abort.signal.aborted || generation !== suggestionGeneration) return;
        suggestionAbort = null;
        set({
          liveSuggestion: null,
          suggestionPreviewLine: NO_COORDINATES,
          suggestionBusy: false,
          freeRideStatusMessage: "Live suggestions are unavailable right now. You can keep riding.",
          freeRideError: null,
        });
      });
    }

    /** §8: the wake lock is attempted while the ride is physically moving. */
    function syncRideActivity(navigation: SessionNavigationState | null): void {
      const active =
        navigation !== null && get().status === "ready" && movingActivity(navigation);
      if (rideActive === active) return;
      rideActive = active;
      environment?.setRideActive(active);
    }

    /**
     * The freshness clock runs whenever the surface is showing a live session —
     * including a terminal one.
     *
     * A finished ride still shows the position it holds, and its age has to keep
     * advancing: freezing the clock at completion would leave "updated 2 s ago"
     * on screen for as long as the rider looked at it, which is the stored-
     * freshness lie 8 §4 forbids. One projection a second is what keeps an ended
     * ride's last-known position honest — and it is what eventually turns its
     * speed and heading off, since nothing re-acquires a fix once the ride is
     * over.
     */
    function syncTimer(navigation: SessionNavigationState | null): void {
      const shouldTick = navigation !== null && get().status === "ready";
      if (shouldTick && timer === null) {
        timer = schedule(() => {
          refresh();
          const instant = Date.parse(now());
          if (!controller.journalWriteFailed() || journalRetryPending || instant < nextJournalRetryAt) return;
          // A paused ride may have no more GPS events to trigger the next write.
          nextJournalRetryAt = instant + 5_000;
          journalRetryPending = true;
          void controller.flush()
            .then(async () => {
              if (running && !controller.journalWriteFailed() && !get().routeLineAvailable) await syncNavigationEngine();
            })
            .catch(() => undefined)
            .finally(() => {
              journalRetryPending = false;
              refresh();
            });
        }, tickIntervalMs);
        return;
      }
      if (!shouldTick && timer !== null) {
        unschedule(timer);
        timer = null;
      }
    }

    /**
     * One command, one honest result.
     *
     * The rider's own first command also dismisses the recovery note: "ride
     * restored, it is paused" is a statement about a state the rider just left,
     * and leaving it on screen next to a moving ride is the kind of stale copy
     * that makes a surface look broken.
     */
    async function dispatchCommand(event: ReturnType<typeof sessionPausedEvent>): Promise<boolean> {
      abortPendingReturn();
      const result = await controller.dispatch(event);
      if (!running) return false;
      // The event applied to the live session, but a failed journal write means
      // the durable state is behind it (ride-session-controller.ts:216-219).
      // Saying nothing would let "Ride finished" stand for a ride that comes
      // back as still-running after a reload, so the warning is rider copy.
      const applied = result.outcome === "applied";
      const unsaved = applied && result.persistence === "failed";
      set({
        lastError:
          result.outcome === "rejected"
            ? (result.message ?? "The ride could not be updated.")
            : null,
        // The independent save alert follows current journal health. A retry
        // can already have recovered by the time this command resolves.
        statusMessage: applied && !unsaved ? null : get().statusMessage,
      });
      await syncNavigationEngine(result.state);
      refresh();
      return applied && result.persistence === "durable";
    }

    function abortPendingReturn(): void {
      if (pendingReturnAbort === null) return;
      pendingReturnAbort.abort();
      pendingReturnAbort = null;
      set({ returnBusy: false, freeRideStatusMessage: null });
    }

    /**
     * The line being followed with its turns, times and surfaces, from
     * `alongMeters` on. "Head to the start" needs the line even when it came
     * with no turn list (a catalog or imported ride): the way there is joined to it.
     */
    function boundRouteFrom(state: RideSessionState, alongMeters: number | undefined, withoutTurns = false): RerouteBoundRoute | null {
      const facts = currentRoutePointer(state);
      const line = get().routeLine;
      if (alongMeters === undefined || facts === null || line.length < 2 || (facts.instructions === undefined && !withoutTurns)) return null;
      return {
        line,
        alongMeters,
        ...(facts.instructions === undefined ? {} : { instructions: facts.instructions }),
        ...(facts.routeDurationSeconds === undefined ? {} : { durationSeconds: facts.routeDurationSeconds }),
        ...(facts.speedLimits === undefined ? {} : { speedLimits: facts.speedLimits }),
        ...(facts.surfaceRuns === undefined ? {} : { surfaceRuns: facts.surfaceRuns }),
      };
    }

    async function planRecoveryReturn(
      // A destination the rider chose rides the same planner as a way back: the
      // target says which question is being asked, not the mode.
      mode: Extract<ReturnMode, "head-home" | "fatigue" | "turn-around" | "loop">,
      options: {
        readonly resume?: ExplicitReturnTarget;
        readonly via?: RerouteDetour;
        readonly loopMinutes?: number;
      } = {},
    ): Promise<void> {
      const replan = options.resume !== undefined;
      const state = controller.snapshot();
      if (
        !running ||
        state === null ||
        (state.activity !== "free" && state.activity !== "guided")
      ) return;
      const navigation = controller.navigationState() ?? deriveSessionNavigation(state, { now: now() });
      const guided = state.activity === "guided";
      if (returnPlanner === undefined) {
        if (guided) {
          set({ rerouteError: "Return routing is unavailable right now.", rerouteMessage: null });
        } else {
          set({ freeRideError: "Return routing is unavailable right now.", freeRideStatusMessage: null });
        }
        return;
      }

      const here = navigation.position.quality === "fresh-good" ? navigation.position.coordinate : null;
      // A place the rider searched for is a destination, not a way back: it says
      // so in the one line the sheet shows while the planner works and after.
      const chosenPlace = options.resume?.kind === "chosen-destination"
        ? options.resume.label ?? "that place"
        : null;
      const target: ExplicitReturnTarget | null = options.resume !== undefined
        ? options.resume
        : mode === "loop"
        ? here === null
          ? null
          : { kind: "session-start", coordinate: here, label: "Loop start" }
        : mode === "turn-around"
        ? state.sessionStartPosition === null
          ? null
          : { kind: "session-start", coordinate: state.sessionStartPosition, label: "Ride start" }
        : resolveHeadHomeTarget({
            savedHome: readSavedHome(),
            sessionStart: state.sessionStartPosition,
          });

      if (target === null) {
        const message = mode === "loop"
          ? "A loop from here needs a fresh, accurate GPS fix."
          : mode === "turn-around"
          ? "Turn Around needs the ride's first good GPS fix."
          : "An easier return needs a saved Home or the ride's first good GPS fix.";
        if (guided) {
          set({ rerouteError: message, rerouteMessage: null });
        } else {
          set({ freeRideError: message, freeRideStatusMessage: null });
        }
        return;
      }

      abortPendingReturn();
      rerouteAbort?.abort();
      rerouteAbort = null;
      const abort = new AbortController();
      pendingReturnAbort = abort;
      if (guided) lastRerouteAt = Date.parse(now());
      const planningCopy = options.via !== undefined
        ? `Finding a route via ${options.via.label}…`
        : chosenPlace !== null
          ? `Planning a route to ${chosenPlace}…`
          : replan
            ? mode === "loop" ? "Getting you back on your loop…" : "Finding a new way back…"
            : mode === "loop"
              ? `Planning a ${loopLengthLabel(options.loopMinutes ?? 60)} loop from here…`
            : mode === "fatigue"
              ? "Finding an easier way back…"
              : "Planning a legal route back to your ride start…";
      if (guided) {
        set({ rerouteBusy: true, findingStart: false, rerouteError: null, rerouteMessage: planningCopy });
      } else {
        set({ returnBusy: true, freeRideError: null, freeRideStatusMessage: planningCopy });
      }

      // A loop already under way rides back onto the rest of itself.
      const along = navigationEngine?.snapshot().frame?.distanceAlongMeters;
      const rejoin = mode === "loop" && replan && along !== undefined
        ? loopRejoinAnchors(lineAhead(get().routeLine, along))
        : [];
      let plan: ReturnPlanResult;
      try {
        plan = await returnPlanner.plan({
          navigation,
          target,
          mode,
          signal: abort.signal,
          ...(options.via === undefined ? {} : { via: options.via }),
          ...(replan ? { fallbackToBest: true } : {}),
          ...(mode === "loop" && !replan ? { loopMinutes: options.loopMinutes ?? 60 } : {}),
          ...(rejoin.length === 0 ? {} : { rejoin }),
        });
      } catch {
        plan = { status: "unavailable", reason: "no-route" };
      }
      if (!running || pendingReturnAbort !== abort) return;

      const current = controller.snapshot();
      const routeChanged = guided && (
        current?.plan.route?.planningGeneration !== state.plan.route?.planningGeneration ||
        current?.plan.route?.routeId !== state.plan.route?.routeId
      );
      const stale = current === null ||
        current.sessionId !== state.sessionId ||
        current.activity !== state.activity ||
        current.recordingId !== state.recordingId ||
        current.plan.rideRevision !== state.plan.rideRevision ||
        routeChanged;
      if (stale) {
        pendingReturnAbort = null;
        if (guided) {
          set({ rerouteBusy: false, rerouteMessage: null });
        } else {
          set({ returnBusy: false, freeRideStatusMessage: null });
        }
        return;
      }

      pendingReturnAbort = null;
      if (plan.status !== "planned") {
        const message = plan.reason === "gps"
          ? "Return routing needs a fresh, accurate GPS fix."
          : plan.reason === "no-lower-workload-route"
            ? "No lower-workload return was found. Your current route is unchanged."
            : chosenPlace !== null
              ? `A route to ${chosenPlace} could not be found right now. Keep riding.`
              : "A return route could not be found right now. Your current ride is unchanged.";
        // An edit on another screen is not an alarm: keep riding this version
        // and let the sheet offer the newer one.
        const newer = plan.reason === "stale-ride" || plan.reason === "ride-missing" ? { newerVersionReady: true } : {};
        if (guided) {
          set({ rerouteBusy: false, rerouteMessage: null, rerouteError: message, ...newer });
        } else {
          set({ returnBusy: false, freeRideStatusMessage: null, freeRideError: message, ...newer });
        }
        return;
      }

      const applied = await bindGuidedRoute(state, plan);
      if (applied.outcome !== "applied" || applied.state === null) {
        const message = applied.message ?? "The return route could not be saved to this ride.";
        if (guided) {
          set({ rerouteBusy: false, rerouteMessage: null, rerouteError: message });
        } else {
          set({ returnBusy: false, freeRideStatusMessage: null, freeRideError: message });
        }
        return;
      }

      const routeLine = await loadRouteLine(plan.routeGeometryRef);
      if (!stillBound(applied.state)) { set(guided ? { rerouteBusy: false, rerouteMessage: null } : { returnBusy: false, freeRideStatusMessage: null }); return; }
      await syncNavigationEngine(applied.state);
      const boundNavigation = controller.navigationState() ?? deriveSessionNavigation(applied.state, { now: now() });
      const routeScene = buildRideScene({
        routeId: boundNavigation.plan.route?.routeId ?? null,
        routeLine: routeLine ?? NO_COORDINATES,
        position: {
          coordinate: boundNavigation.position.coordinate,
          quality: boundNavigation.position.quality,
        },
      });
      const successCopy = options.via !== undefined
        ? `Via ${options.via.label} · ${formatDistance(plan.distanceMeters)} to go`
        : chosenPlace !== null
          ? `Route to ${chosenPlace} · ${formatDistance(plan.distanceMeters)} to go`
          : replan
            ? `${mode === "loop" ? "Back on your loop" : "New way back"} · ${formatDistance(plan.distanceMeters)} to go`
          : mode === "loop"
            ? `Loop from here · ${formatDistance(plan.distanceMeters)}`
          : mode === "fatigue"
            ? `Easier route · ${formatDistance(plan.distanceMeters)} to go`
            : `Turned around · ${formatDistance(plan.distanceMeters)} to go`;
      activeReturn = { sessionId: applied.state.sessionId, mode, target };
      if (navigation.position.coordinate !== null) {
        plannedFrom = { sessionId: applied.state.sessionId, coordinate: navigation.position.coordinate };
      }
      // A way back replaces any taken road; a missed turn on the way along one does not.
      if (!guided || excursion === null || haversine(excursion.end, target.coordinate) > EXCURSION_END_METERS) excursion = null;
      if (guided) {
        rerouteMessageAt = Date.parse(now());
        set({ rerouteBusy: false, rerouteError: null, rerouteMessage: successCopy });
      } else {
        set({
          returnBusy: false,
          liveSuggestion: null,
          suggestionPreviewLine: NO_COORDINATES,
          freeRideStatusMessage: successCopy,
          freeRideError: null,
        });
      }
      refresh();
      requestRideFit(routeScene, get().follow);
    }

    async function syncNavigationEngine(state = controller.snapshot()): Promise<void> {
      // Finish holds fixes on the current engine until the recording is sealed or reopened.
      if (finishingRecording) return;
      if (state === null || state.activity === "completed" || createNavigationEngine === undefined) {
        if (navigationEngine !== null && state?.activity === "completed") {
          await navigationEngine.stop();
          navigationEngine = null;
          navigationEngineKey = null;
        }
        return;
      }
      let line = get().routeLine;
      const activity = state.activity === "paused" ? state.resumeActivity : state.activity;
      // A guided engine built without its line fails its own binding check and
      // never reaches the position pipeline (navigation-engine.ts:237-292): the
      // arrow freezes and no turn guidance exists. Ask storage once more from
      // the pointer this session owns, so a later sync self-heals when the line
      // was only slow to read; then either build with it or do not build at all.
      if ((activity === "guided" || activity === "track") && line.length < 2) {
        const ref = currentRoutePointer(state)?.routeGeometryRef ?? null;
        const retried = await resolveRouteLine(ref);
        if (!running || finishingRecording) return;
        if (retried !== null && retried.length >= 2) {
          set({ routeLine: retried, routeLineAvailable: true });
          line = retried;
        }
      }
      if ((activity === "guided" || activity === "track") && line.length < 2) {
        if (navigationEngine !== null) {
          await navigationEngine.stop();
          navigationEngine = null;
          navigationEngineKey = null;
        }
        return;
      }
      const desiredKey = JSON.stringify({
        activity: state.activity,
        route: state.plan.route,
        line: routeLineFingerprint(line),
      });
      if (navigationEngine !== null && navigationEngineKey !== desiredKey) {
        await navigationEngine.stop();
        navigationEngine = null;
        navigationEngineKey = null;
      }
      if (finishingRecording) return;
      if (navigationEngine === null) {
        const routeId = state.plan.route?.routeId ?? null;
        const engine = createNavigationEngine(state, line, navigationEngineRouteId !== null && routeId !== null && navigationEngineRouteId !== routeId);
        navigationEngine = engine;
        navigationEngineKey = desiredKey;
        navigationEngineRouteId = routeId;
        const started = await engine.start();
        if (!started) {
          // Keep no dead engine: the next sync retries instead of reusing a
          // position pipeline that never started.
          await engine.stop();
          if (navigationEngine === engine) {
            navigationEngine = null;
            navigationEngineKey = null;
          }
          set({ lastError: engine.snapshot().message ?? "Location tracking could not start." });
        }
      } else {
        await navigationEngine.syncLifecycle();
      }
    }

    /** Resolves only persisted geometry; a missing handle never gets a fake line. */
    async function resolveRouteLine(ref: GeometryRef | null): Promise<readonly Coordinate[] | null> {
      if (ref === null || readRouteLine === undefined) {
        return null;
      }
      let line: readonly Coordinate[] | null = null;
      try {
        line = await readRouteLine(ref);
      } catch {
        line = null;
      }
      return line;
    }

    /** Whether the ride still follows the route it had in `state`. */
    function stillBound(state: RideSessionState): boolean {
      const now = controller.snapshot();
      return running && now?.sessionId === state.sessionId && now.plan.route?.routeId === state.plan.route?.routeId;
    }

    let lineLoads = 0;
    /**
     * Loads the active route line the pointer named, once, and says when it did not.
     * A slow read never puts an older line back over the one asked for after it.
     */
    async function loadRouteLine(ref: GeometryRef | null): Promise<readonly Coordinate[] | null> {
      const load = ++lineLoads;
      const line = await resolveRouteLine(ref);
      if (!running || load !== lineLoads) return line;
      set({ routeLine: line ?? NO_COORDINATES, routeLineAvailable: line !== null });
      return line;
    }

    /**
     * The ride just got a new line. A rider the camera is following keeps the
     * street view: on a missed turn the next street matters, and the whole ride
     * from above hid it behind a black map while the card said "turn now".
     * Otherwise the whole line is shown until the rider moves on from there.
     */
    function requestRideFit(scene: ReturnType<typeof buildRideScene>, preserveFollow: boolean): void {
      if (scene.routes.length === 0) return;
      lastCameraKey = null;
      if (preserveFollow && get().rideCamera !== null) {
        followRider(get().viewModel, true);
        return;
      }
      followedAt = get().viewModel?.mapPosition?.coordinate ?? followedAt;
      // Riding on brings the street view back; a pan still hands the map over.
      autoFollowArmed = true;
      set({
        follow: preserveFollow,
        cameraToken: get().cameraToken + 1,
        cameraHeld: false,
        cameraExtent: sceneExtent(scene),
        rideCamera: null,
        rideBearing: null,
      });
      clearZoomHold();
    }

    /** Until the phone knows where the rider is, the map shows the ride, not wherever it was made to open. The first good fix takes over. */
    function frameUntilFirstFix(): void {
      if (!running || get().cameraToken !== 0 || get().rideCamera !== null) return;
      requestRideFit(buildRideScene({
        routeId: get().navigation?.plan.route?.routeId ?? null,
        routeLine: get().routeLine,
        position: { coordinate: null, quality: "unavailable" },
      }), get().follow);
      // The last ride's old position is no place to wait at.
      followedAt = null;
    }

    /** Recovers the session the pointer names, or states why it cannot (8 §13). */
    async function recover(handedOff = false): Promise<void> {
      const read = pointer.read();
      if (read.status !== "found") {
        // A pointer that exists but cannot be read is not "no ride": the rider
        // may well have one, so the surface offers a retry instead of an empty
        // state that quietly says the ride is gone (8 §13).
        set({
          status: read.status === "unreadable" ? "unavailable" : "absent",
          statusMessage:
            read.status === "unreadable" ? "The ride's saved pointer couldn't be read." : null,
        });
        return;
      }
      const report = await controller.resume(read.pointer.sessionId);
      if (!running) return;
      switch (report.status) {
        case "restored": {
          let recordingMessage: string | null = null;
          let recordingKept = false;
          // Recording is on for every ride now, so a guided ride comes back with
          // its trace too. The line still leads with what happened to the ride
          // ("Ride restored"), because that is the thing the rider asked about.
          const restoredActivity = report.state.activity === "paused" ? report.state.resumeActivity : report.state.activity;
          const guidedRestore = restoredActivity === "guided" || restoredActivity === "track";
          const pendingDiscardId = read.pointer.pendingRecordingDiscardId;
          const recoveryRecordingId = pendingDiscardId ?? report.state.recordingId;
          if (recoveryRecordingId !== null && recording !== undefined) {
            const recoveredRecording = await recording.recover(recoveryRecordingId);
            if (pendingDiscardId !== undefined) {
              if (recoveredRecording.status === "absent") {
                const { pendingRecordingDiscardId: _discardedId, ...retained } = read.pointer;
                void _discardedId;
                pointer.write(retained);
              } else {
                set({ recordingCleanupPending: true });
              }
            }
            if (recoveredRecording.status === "already-saved") {
              pointer.clear();
              set({ status: "absent", statusMessage: "Recording saved in your Library." });
              return;
            }
            if (recoveredRecording.status === "failed") {
              recordingMessage = recoveredRecording.message;
            } else if (
              recoveredRecording.status === "recording" &&
              recoveredRecording.report.status !== "absent" &&
              recoveredRecording.report.status !== "corrupt" &&
              recoveredRecording.report.status !== "partial"
            ) {
              recordingKept = true;
              recordingMessage = guidedRestore
                ? `Ride restored. Recording kept, ${formatDistance(recoveredRecording.report.summary.distanceMeters)}. It is paused — resume when you're ready.`
                : `Recovered recording, ${formatDistance(recoveredRecording.report.summary.distanceMeters)}. It is paused — resume when you're ready.`;
            } else if (
              recoveredRecording.status === "recording" &&
              recoveredRecording.report.status === "partial"
            ) {
              const dropped = recoveredRecording.report.tail?.droppedPointCount;
              const lostPointText = dropped === null || dropped === undefined
                ? "The last GPS batch is incomplete."
                : `The last GPS batch is missing ${dropped} ${dropped === 1 ? "point" : "points"}.`;
              recordingMessage = `${guidedRestore ? "Ride restored. Recording kept" : "Recovered recording"}, ${formatDistance(recoveredRecording.report.summary.distanceMeters)}. ${lostPointText} It is paused and cannot be saved as a complete ride; discard is available.`;
            } else if (
              recoveredRecording.status === "recording" &&
              recoveredRecording.report.status === "corrupt"
            ) {
              recordingMessage = "The recording trace is corrupt and cannot be safely saved. You can discard it.";
            }
          }
          if (report.state.activity === "completed") {
            // The ride already ended; the pointer outlived it (a crash between the
            // terminal event and the clear). Drop it and say so, rather than
            // reopening a finished ride as if it were live.
            pointer.clear();
            set({ status: "absent", statusMessage: null });
            return;
          }
          const dropped = report.droppedEvents.length;
          const routePointer = report.routePointer ?? read.pointer;
          // The rider pressed Start a moment ago: this is the start of the ride,
          // not a recovery, so it never shows as restored or paused on the way.
          const canGoOn = dropped === 0 && !get().recordingCleanupPending &&
            (recordingMessage === null || recordingKept);
          // The phone dropped the page while the rider was moving. Nobody should
          // have to find Resume at speed, so the ride goes on, and says so. A
          // rider's own pause, a parked bike or an old ride still waits.
          const lastFix = report.state.position;
          const sinceFixMs = lastFix === null ? Number.NaN : Date.parse(now()) - Date.parse(lastFix.observedAt);
          const lostWhileRiding = canGoOn && report.pausedByRecovery && !handedOff && lastFix !== null && lastFix.speedMps !== null &&
            lastFix.speedMps > MOVING_SPEED_MPS && Math.abs(sinceFixMs) <= LOST_WHILE_RIDING_MS;
          // Start or Resume was tapped a moment ago, so any pause is over, the rider's own
          // included. (Loading the ride before opening it here had already saved it as paused,
          // and the rider was asked for Resume twice.)
          const starting = canGoOn && ((handedOff && report.state.activity === "paused") || lostWhileRiding);
          set({
            ...(starting ? {} : { status: "ready" as const }),
            breadcrumbWaypoints: routePointer.breadcrumbWaypoints ?? null,
            statusMessage: starting ? null : get().recordingCleanupPending
              ? "Recording cleanup is pending. Retry turning recording off before finishing this ride."
              : recordingMessage ?? (report.pausedByRecovery
              ? "Ride restored. It is paused — resume when you're ready."
              : dropped > 0
                ? `Ride restored. ${dropped} unreadable journal ${dropped === 1 ? "entry was" : "entries were"} skipped.`
                : null),
          });
          await loadRouteLine(routePointer.routeGeometryRef);
          const recorded = await recording?.trace?.();
          if (recorded !== undefined && recorded !== null) set({ recordedLine: recorded });
          await syncNavigationEngine(report.state);
          refresh();
          frameUntilFirstFix();
          if (starting && running) {
            await get().resume();
            if (!running) return;
            openingUntil = Date.parse(now()) + OPENING_MAX_MS;
            set({
              status: "ready",
              opening: handedOff ? "starting" : "reopening",
              statusMessage: controller.snapshot()?.activity === "paused" ? "The ride is paused. Resume when you're ready."
                : lostWhileRiding ? "The app reopened. Your ride is still going." : null,
            });
            // The map may have been ready first: the clock and the wake lock start here, not with it.
            refresh();
          }
          return;
        }
        case "absent": {
          pointer.clear();
          set({ status: "absent", statusMessage: null });
          return;
        }
        case "unrecoverable": {
          pointer.clear();
          set({
            status: "unrecoverable",
            statusMessage: `The ride's journal could not be replayed (${report.droppedEvents.length} unreadable entries).`,
          });
          return;
        }
        case "unavailable": {
          set({
            status: "unavailable",
            statusMessage: "The ride's saved data couldn't be opened.",
          });
          return;
        }
      }
    }

    return {
      breadcrumbWaypoints: null,
      recordedLine: NO_COORDINATES,
      backtrackBusy: false,
      status: "loading",
      statusMessage: null,
      journalWriteFailed: false,
      lastError: null,
      navigation: null,
      suggestions: "off",
      liveSuggestion: null,
      liveSuggestionDistanceMeters: null,
      suggestionPreviewLine: NO_COORDINATES,
      suggestionBusy: false,
      rideOffer: null,
      rideOfferBusy: false,
      wayHome: null,
      returnBusy: false,
      freeRideStatusMessage: null,
      freeRideError: null,
      rerouteAvailable: reroutePlanner !== undefined,
      nextStop: null,
      noSignal: false,
      rideOffersAvailable: rideOffers && returnPlanner !== undefined,
      rerouteBusy: false,
      findingStart: false,
      rerouteMessage: null,
      rerouteError: null,
      newerVersionReady: false,
      environment: EMPTY_ENVIRONMENT,
      viewModel: null,
      routeLine: NO_COORDINATES,
      surfaceRuns: NO_SURFACE_RUNS,
      turnIndexes: NO_TURN_INDEXES,
      routeLineAvailable: false,
      mapReady: false,
      follow: false,
      cameraToken: 0,
      cameraHeld: false,
      cameraExtent: null,
      stopConfirm: false,
      canSaveFreeRideSummary: false,
      readoutPage: 0,
      recordingCleanupPending: false,
      recordingToggleBusy: false,
      savedSummaryRideId: null,
      rideCard: null,
      riddenRideId: null,
      rideCamera: null,
      rideBearing: null,
      zoomHold: null,
      northUp: false,
      sunlight: null,
      opening: null,
      farFromStart: null,
      riderSettings: riderSettingsStorage?.read() ?? createRiderSettings(),

      setRideMetric(index: number, id: RideMetricId): boolean {
        const strip = get().viewModel?.metrics ?? null;
        if (strip === null || !strip.customizable || !metricAvailable(id, strip.mode, strip.sources)) return false;
        if (index < 0 || index >= strip.shownIds.length) return false;
        const current = get().riderSettings;
        const stored = current.uiPreferences[strip.preferenceKey];
        // Changed on a swiped-to page, the three on screen become the rider's own.
        const from = get().readoutPage === 0 ? stored : strip.shownIds;
        set({ readoutPage: 0 });
        saveRiderSettings(withMetricSlots(current, strip.preferenceKey, storedAfterChoice(from, strip.shownIds, index, id)));
        // From this same tap: iOS motion permission requires the gesture's own call stack.
        primeMotionIfChosen([id]);
        return true;
      },

      turnReadoutPage(step: 1 | -1): void {
        const pages = get().viewModel?.metrics.pages ?? 1;
        set({ readoutPage: (get().readoutPage + step + pages) % pages });
        refresh();
      },

      applyRideMetricPreset(id: RideMetricPresetId): boolean {
        const strip = get().viewModel?.metrics ?? null;
        if (strip === null || !strip.customizable) return false;
        const preset = presetsFor(strip.mode, strip.sources).find((candidate) => candidate.id === id);
        if (preset === undefined) return false;
        set({ readoutPage: 0 });
        saveRiderSettings(withMetricSlots(get().riderSettings, strip.preferenceKey, preset.slots));
        primeMotionIfChosen(preset.slots);
        return true;
      },

      setRideInterestFilter(filter: RideInterestFilter): void {
        saveRiderSettings(withRideInterestFilter(get().riderSettings, filter));
      },
      calibrateLean,

      async start(handedOff = false): Promise<void> {
        if (running) return;
        running = true;
        rideActive = null;
        environment = createEnvironment();
        unsubscribeEnvironment = environment.subscribe(() => refresh());
        motion = createMotion?.() ?? null;
        attachPageListeners();
        watchRiderReports();
        await recover(handedOff);
      },

      async startRecording(rideId, rideRevision): Promise<void> {
        if (!running || recording === undefined || get().recordingCleanupPending || get().recordingToggleBusy) return;
        set({ recordingToggleBusy: true });
        try {
          const started = await recording.start(rideId, rideRevision, now());
          if (started.outcome !== "started") {
            set({ statusMessage: "The recording could not be started. Check device storage and try again.", lastError: "The recording could not be started." });
          } else {
            set({ status: "ready", statusMessage: null, lastError: null, recordedLine: NO_COORDINATES });
          }
          await syncNavigationEngine();
          refresh();
        } finally {
          set({ recordingToggleBusy: false });
        }
      },

      acceptRecordedPoint(coordinate): void {
        const line = get().recordedLine;
        set({ recordedLine: [...line.slice(-9999), coordinate] });
      },

      async backToStart(): Promise<void> {
        const state = controller.snapshot();
        if (!running || state === null || state.recordingId === null || state.activity === "paused" || state.activity === "completed" || get().backtrackBusy || options.saveBacktrack === undefined || recording?.trace === undefined) return;
        set({ backtrackBusy: true, lastError: null });
        try {
          const coordinates = await recording.trace();
          if (coordinates === null || coordinates.length < 2) throw new Error("Wait for at least two saved GPS points before going back.");
          const saved = await options.saveBacktrack({ rideId: state.plan.rideId, coordinates, now: now() });
          const latest = controller.snapshot();
          if (latest === null || latest.sessionId !== state.sessionId || latest.recordingId !== state.recordingId || latest.activity === "paused" || latest.activity === "completed") throw new Error("The ride changed. Try going back again.");
          if (latest.activity !== "track") {
            const changed = await changeRoute(modeChangedEvent("track", now()), latest,
              { routeGeometryRef: saved.geometryRef, breadcrumbWaypoints: saved.waypoints });
            if (changed.outcome !== "applied") throw new Error("The return route could not be started.");
          }
          const revised = await changeRoute(rideRevisedEvent({ rideRevision: saved.revision, route: null }, now()),
            latest, { routeGeometryRef: saved.geometryRef, breadcrumbWaypoints: saved.waypoints });
          if (revised.outcome !== "applied") throw new Error("The return route could not be attached to this ride.");
          set({ routeLine: saved.line, routeLineAvailable: true, breadcrumbWaypoints: saved.waypoints, freeRideStatusMessage: "Following your recorded track back to start.", freeRideError: null });
          await syncNavigationEngine(revised.state ?? undefined);
          refresh();
        } catch (error) {
          set({ lastError: error instanceof Error ? error.message : "The return route could not be created." });
        } finally { set({ backtrackBusy: false }); }
      },

      async stopRecording(): Promise<void> {
        if (!running || recording === undefined || get().recordingToggleBusy) return;
        const state = controller.snapshot();
        if (state === null || (state.recordingId === null && !get().recordingCleanupPending)) return;
        set({ recordingToggleBusy: true });
        try {
          const stopped = await recording.stop(now());
          if (stopped.outcome !== "discarded") {
            set({ recordingCleanupPending: true, statusMessage: "The recording could not be turned off. Retry before starting another recording or finishing.", lastError: "The recording could not be turned off." });
          } else {
            if (stopped.telemetryState !== undefined) freeRideTelemetry?.adoptRecording(state.sessionId, stopped.telemetryState);
            set({ recordingCleanupPending: false, recordedLine: NO_COORDINATES, statusMessage: RECORDING_OFF_NOTICE, lastError: null });
          }
          refresh();
        } finally {
          set({ recordingToggleBusy: false });
        }
      },

      async setSuggestions(enabled): Promise<void> {
        const state = controller.snapshot();
        if (!running || state === null || state.activity !== "free") return;
        const value: SessionSuggestions = enabled ? "on" : "off";
        const result = await controller.dispatch(suggestionsChangedEvent(value, now()));
        if (result.outcome !== "applied" || result.persistence !== "durable") {
          set({ freeRideError: result.message ?? "The suggestion setting could not be saved." });
          return;
        }
        if (!enabled) {
          suggestionAbort?.abort();
          suggestionAbort = null;
          lastSuggestionPositionKey = null;
        }
        set({
          suggestions: value,
          liveSuggestion: null,
          suggestionPreviewLine: NO_COORDINATES,
          suggestionBusy: false,
          freeRideStatusMessage: enabled ? "Live suggestions are on." : "Live suggestions are off.",
          freeRideError: null,
        });
        refresh();
      },

      async acceptRideOffer(): Promise<void> {
        const offer = shownOffer;
        const state = controller.snapshot();
        if (!running || offer === null || state === null || state.activity !== "free") return;
        const { candidate, plan, line } = offer;
        shownOffer = null;
        offerEndedAtMs = Date.parse(now());
        set({ rideOffer: null, suggestionPreviewLine: NO_COORDINATES });
        abortPendingReturn();
        const applied = await bindGuidedRoute(state, plan, plan.routeGeometryRef);
        if (applied.outcome !== "applied" || applied.state === null) {
          set({ freeRideError: applied.message ?? "That ride could not be started." });
          return;
        }
        // The line must be in the store before the engine is built: a guided
        // engine created without geometry never starts. Re-read the offered
        // plan's line so a corrected one wins, and keep the line the card was
        // drawn from when storage cannot answer now.
        const resolved = await resolveRouteLine(plan.routeGeometryRef);
        if (!running) return;
        const routeLine = resolved !== null && resolved.length >= 2 ? resolved : line;
        set({ routeLine, routeLineAvailable: routeLine.length > 0 });
        // Every offer ends where its line ends: Free Ride picks up there.
        const end = routeLine.at(-1);
        excursion = end === undefined ? null : { sessionId: applied.state.sessionId, end, armed: false };
        await syncNavigationEngine(applied.state);
        const accepted = controller.snapshot();
        if (
          !running ||
          accepted?.sessionId !== applied.state.sessionId ||
          accepted.activity !== "guided" ||
          accepted.plan.route?.routeId !== plan.route.routeId
        ) return;
        feelOpportunity?.("accepted");
        const title = candidate.kind === "catalog"
          ? candidate.route.name
          : candidate.kind === "home" ? "your saved Home" : "your loop";
        set({
          freeRideStatusMessage: candidate.kind === "home"
            ? "Riding to your saved Home. Free Ride picks up there."
            : `Riding ${title}. Free Ride picks up back here.`,
          freeRideError: null,
        });
        refresh();
        const bound = controller.navigationState() ?? deriveSessionNavigation(applied.state, { now: now() });
        requestRideFit(buildRideScene({
          routeId: bound.plan.route?.routeId ?? null,
          routeLine,
          position: { coordinate: bound.position.coordinate, quality: bound.position.quality },
        }), get().follow);
      },

      skipRideOffer(): void {
        const offer = shownOffer;
        if (offer === null) return;
        offerHistory = recordOfferSkip(offerHistory, offer.candidate);
        offerEndedAtMs = Date.parse(now());
        shownOffer = null;
        set({ rideOffer: null, suggestionPreviewLine: NO_COORDINATES });
      },

      requestRideOffer(): void {
        offerRequested = true;
        refresh();
      },

      async acceptLiveSuggestion(): Promise<void> {
        abortPendingReturn();
        const state = controller.snapshot();
        const suggestion = get().liveSuggestion;
        const navigation = get().navigation;
        if (
          !running || state === null || state.activity !== "free" || state.suggestions !== "on" ||
          suggestion === null || navigation?.position.quality !== "fresh-good"
        ) return;
        // Bind only a ride the surface can actually follow. The preview line is
        // the geometry the card was drawn from; if storage cannot answer a
        // second time, that line is still the honest one to ride.
        const preview = get().suggestionPreviewLine;
        const resolved = await resolveRouteLine(suggestion.routeGeometryRef ?? null);
        const current = controller.snapshot();
        if (
          !running || current?.sessionId !== state.sessionId || current.activity !== "free" ||
          get().liveSuggestion?.id !== suggestion.id
        ) return;
        const segment = resolved !== null && resolved.length >= 2
          ? resolved
          : preview.length >= 2 ? preview : null;
        if (segment === null) {
          set({
            freeRideError: "That road's line could not be loaded. Keep riding.",
            freeRideStatusMessage: null,
            liveSuggestion: null,
            liveSuggestionDistanceMeters: null,
            suggestionPreviewLine: NO_COORDINATES,
            suggestionBusy: false,
          });
          return;
        }
        let geometryRef = suggestion.routeGeometryRef;
        if (geometryRef === undefined) {
          try {
            geometryRef = await options.saveSuggestionLine?.(segment);
          } catch {
            // Keep the existing card available when storage refuses the line.
          }
          if (geometryRef === undefined) {
            set({ freeRideError: "That road's line could not be saved. Keep riding." });
            return;
          }
          const latest = controller.snapshot();
          if (!running || latest?.sessionId !== state.sessionId || latest.activity !== "free" ||
            get().liveSuggestion?.id !== suggestion.id) return;
        }
        const at = now();
        const applied = await changeRoute(modeChangedEvent("guided", at, suggestion.route), state, {
          routeGeometryRef: geometryRef,
          ...(suggestion.durationSeconds === undefined ? {} : { routeDurationSeconds: suggestion.durationSeconds }),
          ...(suggestion.instructions === undefined ? {} : { instructions: suggestion.instructions }),
        }, geometryRef);
        if (applied.outcome !== "applied" || applied.state === null) {
          set({ freeRideError: applied.message ?? "That route could not be started." });
          return;
        }
        // Publish the line before the engine is built, so guidance is bound to
        // geometry that exists rather than failing after the card is gone.
        set({ routeLine: segment, routeLineAvailable: true });
        const end = segment.at(-1);
        excursion = end === undefined ? null : { sessionId: applied.state.sessionId, end, armed: false };
        shownOpportunity = null;
        await syncNavigationEngine(applied.state);
        feelOpportunity?.("accepted");
        set({
          liveSuggestion: null,
          liveSuggestionDistanceMeters: null,
          suggestionPreviewLine: NO_COORDINATES,
          suggestionBusy: false,
          freeRideStatusMessage: `Following ${suggestion.label}. Free Ride picks up at its end.`,
          freeRideError: null,
        });
        refresh();
      },

      dismissLiveSuggestion(): void {
        shownOpportunity = null;
        set({
          liveSuggestion: null,
          liveSuggestionDistanceMeters: null,
          suggestionPreviewLine: NO_COORDINATES,
          freeRideStatusMessage: "Suggestion dismissed. Free Ride continues.",
        });
      },

      async headHome(): Promise<void> {
        const state = controller.snapshot();
        const navigation = get().navigation;
        if (!running || state === null || navigation === null || state.activity !== "free") return;
        if (returnPlanner === undefined) {
          set({ freeRideError: "Head Home is unavailable right now." });
          return;
        }
        const savedHome = readSavedHome();
        const target: ExplicitReturnTarget | null = resolveHeadHomeTarget({
          savedHome,
          sessionStart: state.sessionStartPosition,
        });
        if (target === null) {
          set({
            freeRideError: "A location fix is needed before Head Home can use this ride’s start.",
            freeRideStatusMessage: null,
          });
          return;
        }
        const targetLabel = target.kind === "saved-home" ? "saved Home" : "your session start";
        abortPendingReturn();
        const abort = new AbortController();
        pendingReturnAbort = abort;
        set({
          returnBusy: true,
          freeRideError: null,
          freeRideStatusMessage: `Planning a route to ${targetLabel}…`,
        });
        let plan: ReturnPlanResult;
        try {
          plan = await returnPlanner.plan({
            navigation,
            target,
            mode: "head-home",
            signal: abort.signal,
          });
        } catch {
          plan = { status: "unavailable", reason: "no-route" };
        }
        if (!running || pendingReturnAbort !== abort) return;
        const current = controller.snapshot();
        const revisionChanged = current?.sessionId === state.sessionId &&
          current.plan.rideRevision !== state.plan.rideRevision;
        if (
          current === null || current.sessionId !== state.sessionId ||
          current.activity !== "free" ||
          revisionChanged
        ) {
          pendingReturnAbort = null;
          set({
            returnBusy: false,
            freeRideStatusMessage: null,
            ...(revisionChanged && current?.activity === "free"
              ? { freeRideError: "Ride details changed while Head Home was planning. Try again." }
              : {}),
          });
          return;
        }
        pendingReturnAbort = null;
        if (plan.status !== "planned") {
          const message = plan.reason === "gps"
            ? "Head Home needs a fresh, accurate GPS fix. Check location and try again."
            : "A return route could not be found right now. Keep riding or try again later.";
          set({
            returnBusy: false,
            freeRideError: message,
            freeRideStatusMessage: null,
            ...(plan.reason === "stale-ride" || plan.reason === "ride-missing" ? { newerVersionReady: true } : {}),
          });
          return;
        }
        const applied = await bindGuidedRoute(state, plan);
        if (applied.outcome !== "applied" || applied.state === null) {
          set({
            returnBusy: false,
            freeRideError: applied.message ?? "The return route could not be saved to this ride.",
            freeRideStatusMessage: null,
          });
          return;
        }
        const routeLine = await loadRouteLine(plan.routeGeometryRef);
        // Another route was bound while this line was read: that one leads now.
        if (!stillBound(applied.state)) { set({ returnBusy: false, freeRideStatusMessage: null }); return; }
        await syncNavigationEngine(applied.state);
        const boundNavigation = controller.navigationState() ?? deriveSessionNavigation(applied.state, { now: now() });
        const routeScene = buildRideScene({
          routeId: boundNavigation.plan.route?.routeId ?? null,
          routeLine: routeLine ?? NO_COORDINATES,
          position: {
            coordinate: boundNavigation.position.coordinate,
            quality: boundNavigation.position.quality,
          },
        });
        set({
          returnBusy: false,
          liveSuggestion: null,
          suggestionPreviewLine: NO_COORDINATES,
          freeRideStatusMessage: target.kind === "saved-home"
            ? "Returning to your saved Home."
            : "Returning to your session start.",
          freeRideError: null,
        });
        refresh();
        requestRideFit(routeScene, get().follow);
      },

      async easierWayBack(): Promise<void> {
        await planRecoveryReturn("fatigue");
      },

      async turnAround(): Promise<void> {
        await planRecoveryReturn("turn-around");
      },

      async loopFromHere(minutes: number): Promise<void> {
        await planRecoveryReturn("loop", { loopMinutes: minutes });
      },

      async navigateTo(target): Promise<void> {
        const state = controller.snapshot();
        if (!running || state === null) return;
        if (state.activity === "guided") {
          await get().reroute({ coordinate: target.coordinate, label: target.label });
          return;
        }
        if (state.activity !== "free") return;
        await planRecoveryReturn("head-home", {
          resume: { kind: "chosen-destination", coordinate: target.coordinate, label: target.label },
        });
      },

      async rideRoad(entry, exit, name): Promise<void> {
        if (!running || controller.snapshot()?.activity !== "free") return;
        await planRecoveryReturn("head-home", {
          resume: { kind: "chosen-destination", coordinate: exit, label: name },
          via: { coordinate: entry, label: name },
        });
        const state = controller.snapshot();
        const end = get().routeLine.at(-1);
        if (!running || state?.activity !== "guided" || end === undefined || activeReturn?.target.label !== name) return;
        excursion = { sessionId: state.sessionId, end, armed: false };
      },

      async skipStop(stop): Promise<void> {
        const next = get().nextStop;
        if (next === null || next.stopId !== stop.stopId || next.label !== stop.label || get().rerouteBusy) return;
        await get().reroute(undefined, { skip: next });
      },

      async reroute(detour?: RerouteDetour, rerouteOptions?: { readonly wholeRoute?: boolean; readonly reason?: "off-route" | "report"; readonly automatic?: boolean; readonly skip?: NextStop }): Promise<void> {
        const wholeRoute = rerouteOptions?.wholeRoute === true;
        const skip = rerouteOptions?.skip;
        if (!running || reroutePlanner === undefined || get().noSignal) return;
        const state = controller.snapshot();
        if (state === null || state.activity !== "guided" || state.plan.route === null) return;
        if (activeReturn !== null && activeReturn.sessionId === state.sessionId) {
          await planRecoveryReturn(activeReturn.mode, {
            resume: activeReturn.target,
            ...(detour === undefined ? {} : { via: detour }),
          });
          return;
        }
        const navigation = controller.navigationState() ?? deriveSessionNavigation(state, { now: now() });
        if (navigation.position.quality !== "fresh-good" || navigation.position.coordinate === null) {
          set({ rerouteError: "Rerouting needs a fresh, accurate GPS fix.", rerouteMessage: null });
          return;
        }
        rerouteAbort?.abort();
        const abort = new AbortController();
        rerouteAbort = abort;
        lastRerouteAt = Date.parse(now());
        set({
          rerouteBusy: true,
          findingStart: wholeRoute,
          rerouteError: null,
          rerouteMessage: wholeRoute
            ? "Finding the way to the start…"
            : skip !== undefined ? `Leaving out ${skip.label}…`
            : rerouteOptions?.reason === "report" ? "Finding a way around the spot you reported…"
            : detour === undefined ? "Finding a new route from here…" : `Finding a route via ${detour.label}…`,
        });
        if (wholeRoute) refresh();
        let plan: Awaited<ReturnType<GuidedReroutePlanner["plan"]>>;
        try {
          // Where the rider last matched the route: a loop rejoins the rest of
          // itself from there instead of heading straight back to the start.
          const along = wholeRoute ? 0 : navigationEngine?.snapshot().frame?.distanceAlongMeters;
          const aheadLine = along === undefined ? undefined : lineAhead(get().routeLine, along);
          // RM-6: the bound line and its facts, so a missed turn routes only the way back.
          const boundRoute = boundRouteFrom(state, along, wholeRoute);
          plan = await reroutePlanner.plan({
            navigation,
            ...(detour === undefined ? {} : { detour }),
            ...(skip === undefined ? {} : { skip }),
            ...(aheadLine === undefined || aheadLine.length < 2 ? {} : { aheadLine }),
            ...(wholeRoute ? { followLine: true } : {}),
            ...(wholeRoute && day !== null ? { day } : {}),
            ...(boundRoute === null ? {} : { route: boundRoute }),
            ...(rerouteOptions?.reason === undefined ? {} : { reason: rerouteOptions.reason }),
            signal: abort.signal,
          });
        } catch {
          plan = { status: "unavailable", reason: "no-route" };
        }
        if (!running || rerouteAbort !== abort) return;
        rerouteAbort = null;
        const current = controller.snapshot();
        if (
          current === null || current.sessionId !== state.sessionId || current.activity !== "guided" ||
          current.plan.rideRevision !== state.plan.rideRevision ||
          current.plan.route?.planningGeneration !== state.plan.route.planningGeneration ||
          current.plan.route?.routeId !== state.plan.route.routeId
        ) {
          set({ rerouteBusy: false, findingStart: false, rerouteMessage: null });
          return;
        }
        if (plan.status !== "planned") {
          const message = plan.reason === "gps"
            ? "Rerouting needs a fresh, accurate GPS fix."
            : skip !== undefined ? `Couldn't leave out ${skip.label} right now. Your route is unchanged.`
            : rerouteOptions?.reason === "report"
              ? "Couldn't find a way around the spot you marked. Your route is unchanged and the spot is saved."
            : detour === undefined
              ? "No new route found yet."
              : `A route via ${detour.label} couldn't be found right now.`;
          set({
            rerouteBusy: false, findingStart: false,
            rerouteMessage: null,
            rerouteError: message,
            // Edited elsewhere: keep riding this version, offer the newer one in the sheet.
            ...(plan.reason === "stale-ride" || plan.reason === "ride-missing" ? { newerVersionReady: true } : {}),
          });
          return;
        }
        const applied = await bindGuidedRoute(state, plan);
        if (applied.outcome !== "applied" || applied.state === null) {
          set({
            rerouteBusy: false, findingStart: false,
            rerouteMessage: null,
            rerouteError: applied.message ?? "The new route could not be saved to this ride.",
          });
          return;
        }
        plannedFrom = { sessionId: state.sessionId, coordinate: navigation.position.coordinate };
        if (skip?.stopId !== undefined && controller.snapshot()?.remainingStopIds[0] === skip.stopId) {
          await controller.dispatch(waypointArrivedEvent(now())).catch(() => undefined);
        }
        const routeLine = await loadRouteLine(plan.routeGeometryRef);
        // Another route was bound while this line was read: that one leads now.
        if (!stillBound(applied.state)) { if (rerouteAbort === null) set({ rerouteBusy: false, findingStart: false, rerouteMessage: null }); return; }
        await syncNavigationEngine(applied.state);
        const boundNavigation = controller.navigationState() ?? deriveSessionNavigation(applied.state, { now: now() });
        rerouteMessageAt = Date.parse(now());
        set({
          rerouteBusy: false, findingStart: false,
          rerouteError: null,
          rerouteMessage: `${skip !== undefined
            ? `${skip.label} skipped · ${plan.skipped === undefined ? `${formatDistance(plan.distanceMeters)} to go` : plan.skipped.savedSeconds < 60 ? "same road" : `${Math.round(plan.skipped.savedSeconds / 60)} min shorter`}${plan.skipped?.closureChecked === false ? " · closures not checked" : ""}`
            : plan.stop !== undefined
            ? `${plan.stop.label} added · ${plan.stop.addedSeconds < 60 ? "no extra time" : `${Math.round(plan.stop.addedSeconds / 60)} min longer`}${plan.stop.closureChecked ? "" : " · closures not checked"}`
            : plan.rejoin !== undefined
            ? `${rerouteOptions?.reason === "report" ? "Around the spot you marked · " : ""}Back on your ride ${plan.rejoin.backOnRideMeters < 160 ? "just ahead" : `in ${formatDistance(plan.rejoin.backOnRideMeters)}`}${plan.rejoin.closureChecked ? "" : " · closures not checked"}`
            : `${plan.approachMeters !== undefined
                ? `${formatDistance(plan.approachMeters)} to the start${plan.wayBack === "missing" ? " · no way back found, the ride ends at its own end" : plan.wayBack === "added" ? " · then the way back" : ""}`
                : `${rerouteOptions?.reason === "report" ? "Around the spot you marked" : detour === undefined ? "New route" : `Via ${detour.label}`} · ${formatDistance(plan.distanceMeters)} to go`}`}${plan.keptRoad === undefined ? "" : ` · leaves out ${plan.keptRoad.loss === "all" ? "" : "part of "}${plan.keptRoad.name}`}`,
        });
        refresh();
        // Nobody asked for this one, and the rider is reading the map: it stays
        // theirs, and snaps back by itself like after any other pan.
        if (rerouteOptions?.automatic === true && get().cameraHeld) return;
        requestRideFit(
          buildRideScene({
            routeId: boundNavigation.plan.route?.routeId ?? null,
            routeLine: routeLine ?? NO_COORDINATES,
            position: { coordinate: boundNavigation.position.coordinate, quality: boundNavigation.position.quality },
          }),
          get().follow,
        );
      },

      async findWayOff(ask, signal): Promise<WayOff | null> {
        const state = controller.snapshot();
        if (!running || waysOff === undefined || state === null || state.activity !== "guided" || get().noSignal) throw new Error("Nobody to ask for a way off this ride.");
        const route = boundRouteFrom(state, navigationEngine?.snapshot().frame?.distanceAlongMeters);
        if (route === null) throw new Error("Not on the ride's line.");
        const navigation = controller.navigationState() ?? deriveSessionNavigation(state, { now: now() });
        return waysOff.find({ navigation, route, ask, signal });
      },

      async takeWayOff(way): Promise<void> {
        const state = controller.snapshot();
        if (!running || waysOff === undefined || state === null || state.activity !== "guided" || get().rerouteBusy) return;
        const route = boundRouteFrom(state, navigationEngine?.snapshot().frame?.distanceAlongMeters);
        const navigation = controller.navigationState() ?? deriveSessionNavigation(state, { now: now() });
        set({ rerouteBusy: true, rerouteError: null, rerouteMessage: null });
        const plan = route === null ? null : await waysOff.take({ navigation, route, way }).catch(() => null);
        const applied = plan?.status === "planned" && running && stillBound(state) ? await bindGuidedRoute(state, plan) : null;
        if (plan?.status !== "planned" || applied?.outcome !== "applied" || applied.state === null) {
          // Its turn being gone is one reason; no good fix to turn from is another, and passes.
          const waiting = plan?.status === "unavailable" && plan.reason === "gps";
          set({ rerouteBusy: false, rerouteError: `${waiting ? "Waiting for GPS. Try that again in a moment." : "Too late for that way."} Your ride is unchanged.` });
          return;
        }
        // From here a missed turn is a new way home, not a way back to the ride that was cut short.
        const home = route?.line.at(-1);
        if (way.kind === "home" && home !== undefined) activeReturn = { sessionId: state.sessionId, mode: "head-home", target: { kind: "session-start", coordinate: home, label: "the start" } };
        if (navigation.position.coordinate !== null) plannedFrom = { sessionId: state.sessionId, coordinate: navigation.position.coordinate };
        const routeLine = await loadRouteLine(plan.routeGeometryRef);
        if (!stillBound(applied.state)) { set({ rerouteBusy: false }); return; }
        await syncNavigationEngine(applied.state);
        rerouteMessageAt = Date.parse(now());
        feelOpportunity?.("accepted");
        set({
          rerouteBusy: false,
          rerouteMessage: `${way.kind === "home" ? "Home early" : "Going around it"} · ${formatDistance(plan.distanceMeters)} to go${way.closureChecked ? "" : " · closures not checked"}`,
        });
        refresh();
        const bound = controller.navigationState() ?? deriveSessionNavigation(applied.state, { now: now() });
        requestRideFit(buildRideScene({
          routeId: bound.plan.route?.routeId ?? null,
          routeLine: routeLine ?? NO_COORDINATES,
          position: { coordinate: bound.position.coordinate, quality: bound.position.quality },
        }), get().follow);
      },

      sayRoadNews(text): void {
        announceOpportunity?.(text);
        feelOpportunity?.("opportunity");
      },

      async continueFreeRide(): Promise<void> {
        excursion = null;
        // Where the rider was heading is over: a reroute on the next road must not lead there.
        activeReturn = null;
        const state = controller.snapshot();
        if (!running || state === null || state.activity !== "guided") return;
        const at = now();
        const applied = await changeRoute(modeChangedEvent("free", at), state, { routeGeometryRef: null });
        if (applied.outcome !== "applied" || applied.state === null) {
          set({ freeRideError: applied.message ?? "Free Ride could not be resumed." });
          return;
        }
        await loadRouteLine(null);
        await syncNavigationEngine(applied.state);
        set({ freeRideError: null, freeRideStatusMessage: "Free Ride resumed." });
        refresh();
      },

      async retryRecordingSave(): Promise<void> {
        if (!running || recording === undefined) return;
        const result = await recording.retry();
        if (result.outcome === "accepted") {
          set({ statusMessage: "The waiting GPS points are saved on this device.", lastError: null });
        } else {
          const message = "The GPS points are still waiting to be saved. Free device storage, then retry.";
          set({ statusMessage: message, lastError: message });
        }
        refresh();
      },

      reportStartError(message: string): void {
        set({ statusMessage: message, lastError: message });
      },

      stop(): void {
        if (!running) return;
        running = false;
        flushLiveTelemetry();
        // Leaving the ride mid-outage: one last try to save the ride the journal still owes, or a
        // fresh controller on return would restore the older saved state and lose the tail.
        if (controller.journalWriteFailed()) void controller.flush().catch(() => undefined);
        detachPageListeners?.();
        detachPageListeners = null;
        unwatchRiderReports?.();
        unwatchRiderReports = null;
        if (timer !== null) {
          unschedule(timer);
          timer = null;
        }
        unsubscribeEnvironment?.();
        unsubscribeEnvironment = null;
        environment?.setRideActive(false);
        environment?.dispose();
        environment = null;
        unsubscribeMotion?.();
        unsubscribeMotion = null;
        motion?.dispose();
        motion = null;
        leanState = INITIAL_LEAN_TELEMETRY_STATE;
        lastGravity = null;
        rideActive = null;
        if (navigationEngine !== null) {
          void navigationEngine.stop();
          navigationEngine = null;
          navigationEngineKey = null;
        }
        suggestionAbort?.abort();
        suggestionAbort = null;
        clearRideOffer();
        offerRequested = false;
        offerAttention = EMPTY_RIDE_OFFER_ATTENTION;
        pendingReturnAbort?.abort();
        pendingReturnAbort = null;
        rerouteAbort?.abort();
        rerouteAbort = null;
        clearSnapBack();
        clearZoomHold();
      },

      async retryRecovery(): Promise<void> {
        if (!running) return;
        set({ status: "loading", statusMessage: null });
        await recover();
      },

      setMapReady(ready: boolean): void {
        if (get().mapReady === ready) return;
        set({ mapReady: ready });
        refresh();
      },

      onCameraChanged(): void {
        autoFollowArmed = false;
        // Every pan restarts the clock: the camera comes back 10 s after the
        // rider last touched it, while the ride is moving (DV-10).
        clearSnapBack();
        snapBackTimer = setTimeout(() => {
          snapBackTimer = null;
          const state = get();
          if (!running || !state.cameraHeld || state.navigation === null || !movingActivity(state.navigation)) return;
          state.recenter();
        }, SNAP_BACK_MS);
        if (!get().follow && get().cameraHeld) return;
        set({ follow: false, cameraHeld: true, rideCamera: null, rideBearing: null });
      },

      recenter(): void {
        const viewModel = get().viewModel;
        if (viewModel === null || !viewModel.controls.recenter.enabled) return;
        const position = viewModel.mapPosition;
        if (position === null) return;
        clearSnapBack();
        followedAt = null;
        lastCameraKey = null;
        // The rider asked for the ride's own view: zoom goes back to the ride
        // camera's own. A north-up map they chose stays — that is orientation,
        // not framing.
        clearZoomHold();
        set({
          follow: true,
          cameraToken: get().cameraToken + 1,
          cameraHeld: false,
          cameraExtent: recenterExtent(position.coordinate),
        });
        followRider(viewModel, true);
      },

      overview(): void {
        const state = get();
        const scene = buildRideScene({
          routeId: state.navigation?.plan.route?.routeId ?? null,
          routeLine: state.routeLine,
          position: {
            coordinate: state.viewModel?.mapPosition?.coordinate ?? null,
            quality: state.viewModel?.mapPosition?.quality ?? "unavailable",
          },
        });
        if (scene.routes.length === 0) return;
        clearSnapBack();
        clearZoomHold();
        lastCameraKey = null;
        set({
          follow: false,
          cameraToken: state.cameraToken + 1,
          cameraHeld: false,
          cameraExtent: sceneExtent(scene),
          rideCamera: null,
          rideBearing: null,
        });
      },

      setFollow(follow: boolean): void {
        if (follow) {
          get().recenter();
          return;
        }
        set({ follow: false });
      },

      zoomTo(zoom: number): void {
        if (!Number.isFinite(zoom)) return;
        // The store's own clock, like every other age on this screen.
        const untilMs = Date.parse(now()) + ZOOM_HOLD_MS;
        set({ zoomHold: { zoom, untilMs } });
        // Following: the ride camera is the map's one camera owner, so the press
        // is carried out by re-issuing that frame at the held level now. A map
        // the rider has panned keeps its own camera, and gets the press from the
        // renderer instead (the surface's `zoomBy` call).
        if (get().follow) followRider(get().viewModel, true);
        if (zoomHoldTimer !== null) clearTimeout(zoomHoldTimer);
        // When the hold ends the ride view comes back on its own: a rider who
        // zoomed out to read a junction should not have to press anything after
        // it, and a stale hold would silently disable the speed zoom all ride.
        zoomHoldTimer = setTimeout(() => {
          zoomHoldTimer = null;
          if (get().zoomHold === null) return;
          set({ zoomHold: null });
          followRider(get().viewModel, true);
        }, ZOOM_HOLD_MS);
      },

      setNorthUp(northUp: boolean): void {
        if (get().northUp === northUp) return;
        set({ northUp });
        // The direction lives in the follow frame, so it has to be re-issued.
        // A map the rider has panned is theirs until they ask for the ride
        // view back; the next follow frame turns north-up by itself.
        if (get().follow) followRider(get().viewModel, true);
      },

      async pause(): Promise<void> {
        if (!get().viewModel?.controls.pause.enabled) return;
        await dispatchCommand(sessionPausedEvent(now(), "rider"));
        flushLiveTelemetry();
      },

      async resume(): Promise<void> {
        if (!get().viewModel?.controls.resume.enabled) return;
        await dispatchCommand(sessionResumedEvent(now()));
      },

      beginStop(): void {
        const controls = get().viewModel?.controls;
        if (controls === undefined || (!controls.finish.enabled && !controls.discard.enabled)) return;
        set({ stopConfirm: true });
      },

      cancelStop(): void {
        set({ stopConfirm: false });
      },

      async finish(saveSummary = true): Promise<void> {
        if (get().recordingToggleBusy || get().recordingCleanupPending || !get().viewModel?.controls.finish.enabled) return;
        if (get().navigation?.recordingId !== null && recording !== undefined) {
          const engine = navigationEngine;
          finishingRecording = true;
          set({ stopConfirm: false, recordingToggleBusy: true });
          const note = setTimeout(() => set({ statusMessage: FINISH_SAVING_NOTE }), FINISH_SAVING_NOTE_MS);
          try {
            if (engine?.drainRecording !== undefined) {
              let timer: ReturnType<typeof setInterval> | undefined;
              try {
                await Promise.race([
                  engine.drainRecording(),
                  new Promise<never>((_, reject) => {
                    let stored = recording.snapshot()?.summary.pointCount;
                    let stalledMs = 0;
                    timer = setInterval(() => {
                      const latest = recording.snapshot()?.summary.pointCount;
                      stalledMs = latest === stored ? stalledMs + FINISH_DRAIN_CHECK_MS : 0;
                      stored = latest;
                      if (stalledMs >= FINISH_DRAIN_STALL_MS) reject(new Error("Recording drain stalled"));
                    }, FINISH_DRAIN_CHECK_MS);
                  }),
                ]);
              } finally {
                clearInterval(timer);
              }
            }
            const finished = await recording.finish(now());
            if (finished.outcome === "finished") {
              emitTelemetry("ride_completed");
              set({ lastError: null, statusMessage: null });
            } else {
              set({
                lastError: finished.outcome === "failed" ? finished.message : null,
                statusMessage: finished.message,
              });
            }
          } catch {
            const message = "Your ride could not be saved. Try again.";
            set({ lastError: message, statusMessage: message });
          } finally {
            clearTimeout(note);
            if (get().statusMessage === FINISH_SAVING_NOTE) set({ statusMessage: null });
            engine?.endRecordingDrain?.(recording.snapshot()?.status === "open");
            finishingRecording = false;
            set({ recordingToggleBusy: false });
          }
          if (running) {
            const sync = syncNavigationEngine();
            // A lifecycle change can wait on the same hand-off that just timed out.
            if (recording.snapshot()?.status === "open") void sync.catch(() => undefined);
            else await sync;
          }
          refresh();
          return;
        }
        set({ stopConfirm: false });
        const state = controller.snapshot();
        if (saveSummary && get().canSaveFreeRideSummary && options.saveFreeRideSummary !== undefined && state !== null) {
          try {
            const pointed = pointer.read();
            if (pointed.status !== "found" || pointed.pointer.sessionId !== state.sessionId) throw new Error("The active ride could not be checked.");
            const rideId = await options.saveFreeRideSummary({ state, telemetry: liveTelemetryFor(state), acceptedGeometryRefs: currentRoutePointer(state)?.acceptedSuggestionGeometryRefs ?? pointed.pointer.acceptedSuggestionGeometryRefs ?? [] });
            set({ savedSummaryRideId: rideId });
          } catch {
            set({ stopConfirm: true, lastError: "Your ride summary could not be saved. Try again or finish without saving.", statusMessage: "Your ride summary could not be saved. Try again or finish without saving." });
            return;
          }
        }
        if (await dispatchCommand(sessionCompletedEvent(now()))) {
          emitTelemetry("ride_completed");
          pointer.clear();
        }
      },

      async discard(): Promise<void> {
        if (get().recordingToggleBusy || get().recordingCleanupPending || !get().viewModel?.controls.discard.enabled) return;
        set({ stopConfirm: false });
        if (get().navigation?.recordingId !== null && recording !== undefined) {
          const discarded = await recording.discard(now());
          if (discarded.outcome !== "discarded") {
            set({ lastError: "The recording could not be discarded.", statusMessage: "The recording could not be discarded." });
          } else {
            // "Recording kept" from a restore must not stand under "Recording discarded".
            set({ lastError: null, statusMessage: null });
          }
          await syncNavigationEngine();
          refresh();
          return;
        }
        if (await dispatchCommand(sessionAbandonedEvent(now()))) {
          pointer.clear();
          set({ statusMessage: null });
        }
      },

      async retryLocationPermission(): Promise<void> {
        await environment?.requestLocationPermission();
        // Restart the position source the ride already uses (the native
        // watcher in the app), never a second one (DV-05).
        if (navigationEngine?.retryPosition !== undefined) await navigationEngine.retryPosition();
        else await navigationEngine?.syncLifecycle();
        refresh();
      },

      async headToStart(): Promise<void> {
        farFromStartSettled = true;
        set({ farFromStart: null });
        await get().reroute(undefined, { wholeRoute: true });
        // No way to the start was found (or no fix good enough to ask): the
        // question comes back, so the rider can try again or ride from here,
        // instead of being left far from a ride with no way there.
        if (running && get().rerouteError !== null && !farFromStartDismissed) farFromStartSettled = false;
      },

      setNoSignal(noSignal: boolean): void {
        if (get().noSignal === noSignal) return;
        set({ noSignal, rerouteAvailable: !noSignal && reroutePlanner !== undefined });
      },

      dismissFarFromStart(): void {
        // The rider rides on: from here an off-route ride re-plans by itself,
        // as a sat-nav does, and the question is not asked again.
        farFromStartDismissed = true;
        farFromStartSettled = true;
        set({ farFromStart: null });
      },
    };
  });

  return store;
}

/** "1 h", "1.5 h", "45 min": a loop's length the way a rider says it. */
function loopLengthLabel(minutes: number): string {
  return minutes < 60 ? `${minutes} min` : `${Number((minutes / 60).toFixed(1))} h`;
}
