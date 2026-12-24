/**
 * The Active Ride handoff: planner → Ride Focus
 * (04-PLANNER-AND-WORKSPACE-UX §28, 08-RIDE-NAVIGATION-AND-FREE-RIDE §1, §13;
 * 02-ARCHITECTURE-CONTRACT §2.3; 17-IMPLEMENTATION-PLAN Task 8.5).
 *
 * §28 is four requirements and this module is all four, in order:
 *
 * 1. **selects the exact route identity** — the ride binds the committed
 *    bundle's `planningGeneration` and its selected `routeId`, never "whatever
 *    was on screen";
 * 2. **creates or resumes the RideSession** — one physical activity (§1), so an
 *    existing session for the same ride is resumed rather than joined by a
 *    second one, and a new one is created only when there is none;
 * 3. **does not destroy the RideDocument** — nothing here touches the document;
 *    the session holds a revision fence (`plan.rideRevision`), it never rewrites
 *    the ride;
 * 4. **requests location if needed / switches to Ride Focus** — the permission
 *    request and the route change are the surface's, driven from the outcome
 *    this module returns (`ride-focus-environment.ts`, `src/app/ride`).
 *
 * The decision half is pure (`buildRideHandoff`) so the refusals can be asserted
 * without a browser, a controller or storage. The impure half
 * (`startRideFromHandoff`) journals the session event and writes the one durable
 * thing the ride surface needs to find it again: the bootstrap pointer.
 */

import type { SketchEndpoints } from "@/domain/sketch/types";
import type { GeometryRef, RideId, StopId } from "@/domain/ride/ids";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { RouteBundle, RouteCandidate, RouteInstruction, SpeedLimitSpan } from "@/domain/route/types";
import type { RouteCandidateId } from "@/domain/route/ids";
import type { RideSessionId } from "@/domain/ride-session/ids";
import type { SessionRouteBinding } from "@/domain/ride-session/types";
import { rideRevisedEvent, sessionAbandonedEvent } from "@/domain/ride-session/create";

import type { RideRecordingWorkflow } from "./recording-workflow";
import type { RideSessionCommandResult, RideSessionController } from "./ride-session-controller";
import type { PlannedRideName, RideFocusPointer, RideFocusPointerPort } from "@/application/persistence/ride-focus-pointer";
import type { RideRepositoryPort } from "@/application/persistence/ride-repository";
import { SKETCH_PREVIEW_RIDE_REFUSAL } from "@/application/planner/sketch-preview";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import { breadcrumbLine, breadcrumbMeasurements } from "@/application/breadcrumb/measurements";
import { surfaceRunSpans } from "@/application/roads/engine-road-evidence";
import type { SurfaceRunSpan } from "./surface-ahead";

/**
 * Why a `Start ride` was refused. Every code is a state the rider can act on,
 * and the message is the instruction that says which action it is.
 */
export type RideHandoffRefusalCode =
  | "no-plan"
  | "no-start"
  | "no-destination"
  | "no-selection"
  | "no-line"
  | "sketch-preview";

/** Everything the handoff decides: what to start and where its line lives. */
export interface RideHandoffRequest {
  readonly rideId: RideId;
  readonly rideRevision: number;
  readonly route: SessionRouteBinding;
  readonly itinerary: readonly StopId[];
  /** The selected candidate's persisted line, for the Ride Focus map. */
  readonly routeGeometryRef: GeometryRef | null;
  /** The selected candidate's duration estimate, for ETA projection. */
  readonly routeDurationSeconds?: number;
  /** Provider facts needed to derive the next active RideSession instruction. */
  readonly instructions?: readonly RouteInstruction[];
  /** Posted speed limits along the route line (NV-04). */
  readonly speedLimits?: readonly SpeedLimitSpan[];
  /**
   * The selected answer's measured surface runs, in metres along its line.
   * Absent when the engine measured no runs — a reroute, a GPX track or an
   * older answer — and the ride then shows no surface line at all.
   */
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
  /** What the rider picked, so the finished ride can carry its name. */
  readonly plannedName?: PlannedRideName;
}

export type RideHandoffOutcome =
  | { readonly outcome: "ready"; readonly request: RideHandoffRequest }
  | {
      readonly outcome: "refused";
      readonly code: RideHandoffRefusalCode;
      readonly message: string;
    };

export interface RideHandoffInput {
  /** The authored ride. Read only: the handoff never edits it (§28). */
  readonly document: RideDocument;
  /** The committed answer, or `null` when nothing has been planned. */
  readonly bundle: RouteBundle | null;
  /** The candidate the bundle selected, or `null` when it does not resolve. */
  readonly selectedCandidate: RouteCandidate | null;
  /**
   * Whether the selected candidate's line is actually available right now. A
   * ride whose line cannot be loaded still starts — the map is a renderer, not
   * the ride — but the surface says so instead of drawing a line it invented.
   */
  readonly hasRouteLine: boolean;
  /**
   * The answer on screen plans a drawing the ride does not hold yet
   * (snap-as-you-go, OGV-D-285). Riding it would bind a route to a ride that
   * does not describe it.
   */
  readonly sketchPreview?: boolean;
  /** Resolved from the committed trace, as in the planner composer. */
  readonly sketchDerivedEndpoints?: SketchEndpoints | null;
}

/** The non-empty stop list the session takes as its pending objective (§13). */
function itineraryOf(document: RideDocument): readonly StopId[] {
  return document.intent.stops.map((stop) => stop.id);
}

/**
 * Decides whether this ride can start, and with which identity. Pure: the same
 * document and bundle always produce the same answer or the same refusal.
 */
export function buildRideHandoff(input: RideHandoffInput): RideHandoffOutcome {
  const { document, bundle, selectedCandidate } = input;
  if (bundle === null) {
    return { outcome: "refused", code: "no-plan", message: "Plan a ride before starting one." };
  }
  if (input.sketchPreview === true) {
    return { outcome: "refused", code: "sketch-preview", message: SKETCH_PREVIEW_RIDE_REFUSAL };
  }
  const hasSketchEndpoints = document.intent.sketch !== null && input.sketchDerivedEndpoints != null;
  if (document.intent.start === null && !hasSketchEndpoints) {
    return { outcome: "refused", code: "no-start", message: "Set a start point first." };
  }
  // A loop ends where it started, so it needs no finish (UX rework 2: every
  // "2-hour loop from here" used to stop here, planned but unstartable).
  if (document.intent.shape !== "loop" && document.intent.finish === null && document.intent.stops.length === 0 && !hasSketchEndpoints) {
    return {
      outcome: "refused",
      code: "no-destination",
      message: "Set a destination or a stop first.",
    };
  }
  if (selectedCandidate === null) {
    return {
      outcome: "refused",
      code: "no-selection",
      message: "Choose a route before starting the ride.",
    };
  }
  if (!input.hasRouteLine) {
    return {
      outcome: "refused",
      code: "no-line",
      message: "The chosen route's line isn't loaded yet. Try again in a moment.",
    };
  }
  const surfaceRuns = surfaceRunsOf(selectedCandidate);
  return {
    outcome: "ready",
    request: {
      rideId: document.rideId,
      rideRevision: document.revision,
      route: {
        planningGeneration: bundle.planningGeneration,
        routeId: bundle.selectedRouteId,
      },
      itinerary: itineraryOf(document),
      routeGeometryRef: selectedCandidate.geometryRef,
      routeDurationSeconds: selectedCandidate.durationSeconds,
      ...(selectedCandidate.instructions === undefined
        ? {}
        : { instructions: selectedCandidate.instructions }),
      ...(selectedCandidate.speedLimits === undefined
        ? {}
        : { speedLimits: selectedCandidate.speedLimits }),
      ...(surfaceRuns === null ? {} : { surfaceRuns }),
      ...plannedNameOf(document),
    },
  };
}

function plannedNameOf(document: RideDocument): { readonly plannedName?: PlannedRideName } {
  const title = document.title?.trim() || null;
  const finish = document.intent.shape === "loop" ? null : document.intent.finish;
  const label = finish?.label?.trim() ?? "";
  if (title === null && (finish === null || label === "")) return {};
  return { plannedName: { title, finish: finish === null || label === "" ? null : { label, coordinate: finish.coordinate } } };
}

/**
 * The surface runs the engine measured along the selected answer, in metres,
 * or `null` when it measured none. Read from the same `surfaceMix` evidence the
 * planner map and the elevation strip use, so the ride cannot paint a different
 * surface from the one the rider chose.
 */
function surfaceRunsOf(candidate: RouteCandidate): readonly SurfaceRunSpan[] | null {
  return surfaceRunSpans(candidate.evidence["surfaceMix"]);
}

/** What the planner's `Start ride` (or the retry of it) ended as. */
export type RideStartOutcome =
  | {
      readonly outcome: "started" | "resumed";
      readonly sessionId: RideSessionId;
      readonly message: null;
    }
  | {
      readonly outcome: "rejected";
      readonly sessionId: RideSessionId | null;
      readonly message: string;
    };

/** Start never runs over another ride that is still open: it would strand that ride's recording. */
export const ANOTHER_RIDE_OPEN = "Your last ride is still open. Go back to it and end it, then start this one.";

export interface StartRideFromHandoffInput {
  readonly controller: RideSessionController;
  readonly pointer: RideFocusPointerPort;
  readonly request: RideHandoffRequest;
  /** The instant the session starts; the caller owns the clock. */
  readonly now: string;
  /**
   * Whether a session for this ride is already recorded in the pointer. When it
   * is, the ride is **resumed** (8 §1: one physical activity) instead of a
   * second one being started on the same route.
   */
  readonly existingSessionId?: RideSessionId | null;
  /**
   * Recording is on from Start for every ride, so the trace begins with the
   * ride rather than behind a switch in the Menu. Absent in tests and in any
   * composition root that has no recording storage.
   */
  readonly recording?: RideRecordingWorkflow;
}

/**
 * Starts the ride's recording if it has none yet. `true` when the ride is
 * recording afterwards (or there is no recording workflow to ask).
 */
async function ensureRecording(
  input: StartRideFromHandoffInput,
  rideId: RideId,
  rideRevision: number,
): Promise<boolean> {
  if (input.recording === undefined) return true;
  const state = input.controller.snapshot();
  if (state === null) return false;
  if (state.activity === "completed" || state.recordingId !== null) return true;
  const started = await input.recording.start(rideId, rideRevision, input.now);
  return started.outcome === "started";
}

/** What the ride screen needs to draw the requested route on `sessionId`. */
function pointerFor({ request, now }: StartRideFromHandoffInput, sessionId: RideSessionId): RideFocusPointer {
  return {
    version: 1,
    sessionId,
    rideId: request.rideId,
    routeGeometryRef: request.routeGeometryRef,
    ...(request.routeDurationSeconds === undefined ? {} : { routeDurationSeconds: request.routeDurationSeconds }),
    ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
    ...(request.speedLimits === undefined ? {} : { speedLimits: request.speedLimits }),
    ...(request.surfaceRuns === undefined ? {} : { surfaceRuns: request.surfaceRuns }),
    ...(request.plannedName === undefined ? {} : { plannedName: request.plannedName }),
    updatedAt: now,
  };
}

/**
 * Starts (or hands off to) the session and records the bootstrap pointer.
 *
 * Order matters: the session event is journaled **before** the pointer is
 * written, so a crash between the two leaves a session the rider can find in the
 * journal and never a pointer to a session that does not exist.
 */
export async function startRideFromHandoff(
  input: StartRideFromHandoffInput,
): Promise<RideStartOutcome> {
  let existing = input.existingSessionId ?? null;
  if (existing !== null && input.controller.snapshot() === null) {
    // The app was closed mid-ride and reopened: the pointer still names that
    // session, but this page has not loaded it. Load it first; one that is gone
    // or already finished gives way to a fresh start. Without this, Start said
    // "recording could not start. Check device storage" (QA 2026-12-16).
    // A journal that cannot be read at all is the same as one that is gone.
    const recovered = await input.controller.resume(existing).catch(() => null);
    if (recovered === null || recovered.status !== "restored" || recovered.state.activity === "completed") existing = null;
  }
  if (existing !== null) {
    const resumed = pointerFor(input, existing);
    let taken = true;
    // Edited on the planner since it was opened: the open ride takes the new
    // version, or it would keep the old route and refuse to reroute.
    const open = input.controller.snapshot();
    const guided = open !== null && (open.activity === "guided" || (open.activity === "paused" && open.resumeActivity === "guided"));
    if (guided && open.sessionId === existing && input.request.rideRevision > open.plan.rideRevision) {
      // Loading the ride may have paused it a moment after Start was pressed.
      const at = Date.parse(open.updatedAt) > Date.parse(input.now) ? open.updatedAt : input.now;
      const revised = await input.controller.dispatch(rideRevisedEvent({
        rideRevision: input.request.rideRevision,
        route: input.request.route,
        remainingStopIds: input.request.itinerary.filter((stop) => !open.completedStopIds.includes(stop)),
      }, at), resumed);
      // Never in the way of getting back to the ride: it goes on as it was.
      taken = revised.outcome !== "rejected";
    }
    if (taken) input.pointer.write(resumed);
    if (!(await ensureRecording(input, input.request.rideId, input.request.rideRevision))) {
      return {
        outcome: "rejected",
        sessionId: existing,
        message: "The ride is open, but recording could not start. Check device storage and try again.",
      };
    }
    return { outcome: "resumed", sessionId: existing, message: null };
  }

  const started: RideSessionCommandResult = await input.controller.start({
    activity: "guided",
    rideId: input.request.rideId,
    rideRevision: input.request.rideRevision,
    route: input.request.route,
    itinerary: input.request.itinerary,
    at: input.now,
  });
  if (started.outcome === "rejected" || started.state === null) {
    return {
      outcome: "rejected",
      sessionId: null,
      message: started.message ?? "The ride could not be started.",
    };
  }
  input.pointer.write(pointerFor(input, started.state.sessionId));
  if (!(await ensureRecording(input, input.request.rideId, input.request.rideRevision))) {
    return {
      outcome: "rejected",
      sessionId: started.state.sessionId,
      message: "The ride is open, but recording could not start. Check device storage and try again.",
    };
  }
  return { outcome: "started", sessionId: started.state.sessionId, message: null };
}

export type RecordingPreparationOutcome =
  | { readonly outcome: "ready" }
  | { readonly outcome: "rejected"; readonly message: string };

/** A ride's line with its shut stretches replaced. */
export interface RideAround {
  readonly line: readonly Coordinate[];
  readonly addedSeconds: number;
}

/** The same ride on another line: turns, limits and surface measured along the old one do not hold for it. */
export function requestAround(request: RideHandoffRequest, around: RideAround, routeGeometryRef: GeometryRef): RideHandoffRequest {
  const { rideId, rideRevision, route, itinerary, routeDurationSeconds, plannedName } = request;
  return {
    rideId, rideRevision, route, itinerary, routeGeometryRef,
    ...(routeDurationSeconds === undefined ? {} : { routeDurationSeconds: routeDurationSeconds + around.addedSeconds }),
    ...(plannedName === undefined ? {} : { plannedName }),
  };
}

/** Typed planner actions that cross into physical RideSession ownership. */
export interface PlannerRideActions {
  /** `around`: the line to ride instead of the ride's own, with the time it adds. */
  readonly start: (request: RideHandoffRequest, around?: RideAround) => Promise<RideStartOutcome>;
  readonly record: (document: RideDocument) => Promise<RecordingPreparationOutcome>;
  readonly freeRide: (document: RideDocument) => Promise<RideStartOutcome>;
  readonly startBreadcrumb?: (document: RideDocument) => Promise<RideStartOutcome>;
  /**
   * Whether a ride is still open, so the map can offer a way back to it. With
   * a ride id: whether that ride is the one still open.
   */
  readonly inProgress?: (rideId?: string) => Promise<boolean>;
  /** Back to the ride that is still open, as it is: needs nothing from the map. */
  readonly backToRide?: () => void;
}

export async function startBreadcrumbFromPlanner(input: { readonly document: RideDocument; readonly rides: RideRepositoryPort; readonly geometry: GeometryStore; readonly controller: RideSessionController; readonly pointer: RideFocusPointerPort; readonly now: string; readonly recording?: RideRecordingWorkflow }): Promise<RideStartOutcome> {
  const route = input.document.intent.breadcrumb;
  if (route == null || route.waypoints.length < 2 || route.waypoints.length > 2048) return { outcome: "rejected", sessionId: null, message: "Add at least two waypoints before following this route." };
  const existing = input.pointer.read();
  if (existing.status === "found") return { outcome: "rejected", sessionId: existing.pointer.sessionId, message: "A ride is already in progress. Open it before starting another." };
  if (existing.status !== "absent") return { outcome: "rejected", sessionId: null, message: "The current ride could not be checked. Open Ride first." };
  try {
    const saved = await input.rides.saveRide(input.document, { writerToken: crypto.randomUUID(), baseRevision: input.document.revision });
    if (!saved.ok) throw new Error("Ride could not be saved");
    const line = breadcrumbLine(route);
    const stored = await input.geometry.put({ kind: "line", coordinates: line }, { kind: "route", now: input.now });
    const started = await input.controller.start({ activity: "track", rideId: input.document.rideId, rideRevision: input.document.revision, at: input.now });
    if (started.outcome === "rejected" || started.state === null || started.persistence !== "durable") return { outcome: "rejected", sessionId: null, message: "The route could not be started." };
    let along = 0;
    const lengths = breadcrumbMeasurements(route, null).legs;
    const breadcrumbWaypoints = route.waypoints.map((point, index) => {
      if (index > 0) along += lengths[index - 1]!.distanceMeters;
      return { coordinate: point.coordinate, name: point.name?.trim() || null, distanceAlongMeters: along };
    });
    input.pointer.write({ sessionId: started.state.sessionId, rideId: input.document.rideId, routeGeometryRef: stored.geometryRef, breadcrumbWaypoints, updatedAt: input.now });
    if (input.recording !== undefined && started.state.recordingId === null) {
      const recorded = await input.recording.start(input.document.rideId, input.document.revision, input.now);
      if (recorded.outcome !== "started") {
        return {
          outcome: "rejected",
          sessionId: started.state.sessionId,
          message: "The ride is open, but recording could not start. Check device storage and try again.",
        };
      }
    }
    return { outcome: "started", sessionId: started.state.sessionId, message: null };
  } catch {
    return { outcome: "rejected", sessionId: null, message: "The route could not be saved for Ride. Try again." };
  }
}

/** Checkpoints the current authoring revision before Ride Focus loads it. */
export async function prepareRecordingFromPlanner(input: {
  readonly document: RideDocument;
  readonly rides: RideRepositoryPort;
  readonly writerToken: string;
}): Promise<RecordingPreparationOutcome> {
  try {
    const saved = await input.rides.saveRide(input.document, {
      writerToken: input.writerToken,
      baseRevision: input.document.revision,
    });
    return saved.ok
      ? { outcome: "ready" }
      : {
          outcome: "rejected",
          message: "The current ride could not be saved, so recording was not started.",
        };
  } catch {
    return {
      outcome: "rejected",
      message: "The current ride could not be saved, so recording was not started.",
    };
  }
}

/**
 * Ends a ride session nobody is riding any more, unless it is recording.
 * `true` when the way is clear for a new ride.
 */
async function endLeftoverSession(
  controller: RideSessionController,
  sessionId: RideSessionId,
  now: string,
): Promise<boolean> {
  try {
    await controller.resume(sessionId);
  } catch {
    // The journal cannot be read back: nothing is left to end.
    return true;
  }
  const state = controller.snapshot();
  if (state === null || state.sessionId !== sessionId) return true;
  if (state.recordingId !== null) return false;
  if (state.activity === "completed") return true;
  try {
    const result = await controller.dispatch(sessionAbandonedEvent(now));
    return result.outcome !== "rejected";
  } catch {
    return false;
  }
}

/** Starts the distinct, route-free Free Ride activity from the planner. */
export async function startFreeRideFromPlanner(input: {
  readonly controller: RideSessionController;
  readonly pointer: RideFocusPointerPort;
  readonly document: RideDocument;
  readonly rides: RideRepositoryPort;
  readonly writerToken: string;
  readonly now: string;
  readonly recording?: RideRecordingWorkflow;
  /** Explicit opt-out; recording is otherwise required before starting. */
  readonly record?: boolean;
}): Promise<RideStartOutcome> {
  const current = input.pointer.read();
  if (current.status === "found") {
    // A ride left open (closed app, crashed tab) must not block a new one: end
    // it and carry on. One that is recording is the rider's data, so that one
    // is opened instead of ended.
    const ended = await endLeftoverSession(input.controller, current.pointer.sessionId, input.now);
    if (!ended) {
      return {
        outcome: "rejected",
        sessionId: current.pointer.sessionId,
        message: "A ride is already in progress. Resume it before starting another.",
      };
    }
    input.pointer.clear();
  } else if (current.status !== "absent") {
    return {
      outcome: "rejected",
      sessionId: null,
      message: "The current ride could not be checked. Try opening the ride first.",
    };
  }

  let saved: Awaited<ReturnType<RideRepositoryPort["saveRide"]>>;
  try {
    saved = await input.rides.saveRide(input.document, {
      writerToken: input.writerToken,
      baseRevision: input.document.revision,
    });
  } catch {
    return { outcome: "rejected", sessionId: null, message: "The ride could not be saved, so Free Ride was not started." };
  }
  if (!saved.ok) {
    return { outcome: "rejected", sessionId: null, message: "The ride could not be saved, so Free Ride was not started." };
  }

  if (input.record !== false) {
    const recorded = await input.recording?.start(input.document.rideId, input.document.revision, input.now, "on");
    const state = input.controller.snapshot();
    if (recorded?.outcome !== "started" || state === null) {
      return { outcome: "rejected", sessionId: null, message: "Recording could not start. Check device storage and try again." };
    }
    return { outcome: "started", sessionId: state.sessionId, message: null };
  }

  const started = await input.controller.start({
    activity: "free",
    suggestions: "on",
    rideId: input.document.rideId,
    rideRevision: input.document.revision,
    itinerary: [],
    at: input.now,
  });
  if (started.outcome === "rejected" || started.state === null) {
    return {
      outcome: "rejected",
      sessionId: null,
      message: started.message ?? "Free Ride could not be started.",
    };
  }

  input.pointer.write({
    sessionId: started.state.sessionId,
    rideId: input.document.rideId,
    routeGeometryRef: null,
    updatedAt: input.now,
  });
  return { outcome: "started", sessionId: started.state.sessionId, message: null };
}

/** The URL the Ride Focus surface lives at (04 §28 "switches to Ride Focus"). */
export const RIDE_FOCUS_PATH = "/ride";

/** Narrowing helper for a route binding whose candidate is known to exist. */
export function routeBindingFor(
  bundle: RouteBundle,
  routeId: RouteCandidateId,
): SessionRouteBinding {
  return { planningGeneration: bundle.planningGeneration, routeId };
}

/** The line a scene should draw, or `null` when the handle did not resolve. */
export function routeLineOrNull(
  geometry: Readonly<Record<string, { readonly kind: string; readonly coordinates?: readonly Coordinate[] }>>,
  ref: GeometryRef,
): readonly Coordinate[] | null {
  const payload = geometry[ref];
  if (payload === undefined || payload.kind !== "line" || payload.coordinates === undefined) {
    return null;
  }
  return payload.coordinates;
}
