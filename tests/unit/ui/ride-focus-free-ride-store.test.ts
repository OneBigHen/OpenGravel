import "fake-indexeddb/auto";

import { describe, expect, it, vi } from "vitest";
import { createFreeRideTelemetry, type FreeRideTelemetry } from "@/application/ride-session/free-ride-telemetry";
import { createRideRecordingWorkflow } from "@/application/ride-session/recording-workflow";
import { createRecordingRepository } from "@/infrastructure/storage/recording-repository";
import { createRideRepository } from "@/infrastructure/storage/ride-repository";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createLibraryService } from "@/application/library/library-service";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import type { ReturnPlanResult } from "@/application/free-ride/return-plan";
import type { GuidedReroutePlanner } from "@/application/ride-session/guided-reroute";
import type { RideNavigationEngine, RideNavigationEngineState } from "@/application/ride-session/navigation-engine";
import type { RideSessionState } from "@/domain/ride-session/types";
import { UI_TELEMETRY_INTENT_EVENT } from "@/ui/telemetry/emit-telemetry";
import type { LiveSuggestionResult } from "@/application/free-ride/live-suggestions";
import type { RideFocusPointerPort, RideFocusPointerRead } from "@/application/persistence/ride-focus-pointer";
import { createRideSessionRepository } from "@/infrastructure/storage/ride-session-repository";
import { createRideFocusStore, type RideFocusStoreOptions } from "@/ui/stores/ride-focus-store";
import { rideRevisedEvent, suggestionsChangedEvent } from "@/domain/ride-session/create";
import { newRideId, type GeometryRef } from "@/domain/ride/ids";
import { asRouteCandidateId } from "@/domain/route/ids";
import type { RideFocusEnvironmentPort, RideFocusEnvironmentSnapshot } from "@/application/ride-session/ports/ride-focus-environment";
import type { RideFocusPointer } from "@/application/persistence/ride-focus-pointer";
import { VNextDatabase } from "@/infrastructure/storage/db";

const BASE = Date.parse("2026-09-24T12:00:00.000Z");
const RIDE_ID = newRideId();
const SESSION_START = { lon: -77.2, lat: 40.1 };
const SAVED_HOME = { lon: -77.4, lat: 40.3 };
const LINE = [SESSION_START, { lon: -77.19, lat: 40.11 }] as const;
let databaseSequence = 0;

function environment(): RideFocusEnvironmentPort {
  const snapshot: RideFocusEnvironmentSnapshot = {
    locationPermission: "granted", wakeLock: "off", speech: "ready",
  };
  return {
    snapshot: () => snapshot,
    subscribe: (listener) => { listener(snapshot); return () => undefined; },
    setRideActive: () => undefined,
    requestLocationPermission: async () => "granted",
    dispose: () => undefined,
  };
}

/** A navigation engine double that records the lifecycle the store drives. */
function engineDouble(): {
  readonly engine: RideNavigationEngine;
  readonly start: ReturnType<typeof vi.fn>;
  readonly syncLifecycle: ReturnType<typeof vi.fn>;
  readonly stop: ReturnType<typeof vi.fn>;
} {
  const start = vi.fn(async () => true);
  const syncLifecycle = vi.fn(async () => undefined);
  const stop = vi.fn(async () => undefined);
  return {
    start,
    syncLifecycle,
    stop,
    engine: {
      snapshot: () => ({ status: "active", message: null } as RideNavigationEngineState),
      start,
      syncLifecycle,
      stop,
      flush: async () => undefined,
    },
  };
}

async function makeRide(input: {
  readonly suggestions: "on" | "off";
  readonly record?: boolean;
  readonly freeRideTelemetry?: FreeRideTelemetry;
  readonly saveSuggestionLine?: RideFocusStoreOptions["saveSuggestionLine"];
  readonly saveFreeRideSummary?: RideFocusStoreOptions["saveFreeRideSummary"];
  readonly evaluateLiveSuggestion?: () => Promise<LiveSuggestionResult>;
  readonly readSavedHome?: () => typeof SAVED_HOME | null;
  readonly readRouteLine?: (ref: GeometryRef) => Promise<readonly { readonly lon: number; readonly lat: number }[] | null>;
  readonly createNavigationEngine?: (
    state: RideSessionState,
    routeLine: readonly { readonly lon: number; readonly lat: number }[],
  ) => RideNavigationEngine;
  /** A switch a test flips to make every journal append fail (a full device). */
  readonly failingJournal?: { failed: boolean };
  readonly returnPlanner?: {
    plan: (request: {
      readonly navigation: import("@/domain/ride-session/navigation").SessionNavigationState;
      readonly target: { readonly kind: "saved-home" | "session-start" | "chosen-destination"; readonly coordinate: { readonly lon: number; readonly lat: number }; readonly label: string | null };
      readonly mode: import("@/application/free-ride/return-routing").ReturnMode;
      readonly signal: AbortSignal;
      readonly loopMinutes?: number;
      readonly rejoin?: readonly { readonly lon: number; readonly lat: number }[];
    }) => Promise<ReturnPlanResult>;
  };
  readonly reroutePlanner?: GuidedReroutePlanner;
  readonly announceOpportunity?: (text: string) => void;
  readonly feelOpportunity?: (kind: "opportunity" | "accepted" | "returned") => void;
  readonly rideOffers?: boolean;
  readonly estimateWayHome?: RideFocusStoreOptions["estimateWayHome"];
}) {
  databaseSequence += 1;
  const database = new VNextDatabase(`ogv-free-ride-store-${databaseSequence}`);
  let tick: (() => void) | null = null;
  const repository = createRideSessionRepository({ database });
  const failingJournal = input.failingJournal;
  const controller = createRideSessionController({
    repository: failingJournal === undefined
      ? repository
      : {
          appendEvents: async (sessionId, entries) => failingJournal.failed
            ? { ok: false, reason: "write-failed" as const }
            : repository.appendEvents(sessionId, entries),
          checkpoint: async (checkpoint) => failingJournal.failed
            ? { ok: false, reason: "write-failed" as const }
            : repository.checkpoint(checkpoint),
          loadSession: (sessionId) => repository.loadSession(sessionId),
          listSessions: () => repository.listSessions(),
          deleteSession: (sessionId) => repository.deleteSession(sessionId),
        },
    now: () => new Date(clock).toISOString(),
  });
  let clock = BASE + 5_000;
  const start = await controller.start({
    activity: "free",
    suggestions: input.suggestions,
    rideId: RIDE_ID,
    rideRevision: 0,
    at: new Date(BASE).toISOString(),
  });
  if (start.state === null) throw new Error("Free Ride did not start");
  let pointerValue: RideFocusPointerRead = {
    status: "found",
    pointer: {
      version: 1,
      sessionId: start.state.sessionId,
      rideId: RIDE_ID,
      routeGeometryRef: null,
      updatedAt: new Date(BASE).toISOString(),
    },
  };
  const writes: Omit<RideFocusPointer, "version">[] = [];
  const pointer: RideFocusPointerPort = {
    read: () => pointerValue,
    write: (value) => {
      writes.push(value);
      pointerValue = { status: "found", pointer: { version: 1, ...value } };
    },
    clear: () => { pointerValue = { status: "absent" }; },
  };
  const library = createLibraryService(createRideRepository({ database }), { geometryStore: createIndexedDbGeometryStore({ databaseName: database.name }) });
  const recordings = createRecordingRepository({ database });
  const recording = createRideRecordingWorkflow({ session: controller, pointer, recordings, library, now: () => new Date(clock).toISOString() });
  const evaluate = input.evaluateLiveSuggestion === undefined
    ? undefined
    : vi.fn(input.evaluateLiveSuggestion);
  const store = createRideFocusStore({
    controller,
    recording,
    ...(input.saveSuggestionLine === undefined ? {} : { saveSuggestionLine: input.saveSuggestionLine }),
    ...(input.freeRideTelemetry === undefined ? {} : { freeRideTelemetry: input.freeRideTelemetry }),
    ...(input.saveFreeRideSummary === undefined ? {} : { saveFreeRideSummary: input.saveFreeRideSummary }),
    environment,
    pointer,
    readRouteLine: input.readRouteLine ?? (async () => LINE),
    ...(evaluate === undefined ? {} : { evaluateLiveSuggestion: evaluate }),
    ...(input.readSavedHome === undefined ? {} : { readSavedHome: input.readSavedHome }),
    ...(input.returnPlanner === undefined ? {} : { returnPlanner: input.returnPlanner }),
    ...(input.reroutePlanner === undefined ? {} : { reroutePlanner: input.reroutePlanner }),
    ...(input.createNavigationEngine === undefined ? {} : { createNavigationEngine: input.createNavigationEngine }),
    ...(input.announceOpportunity === undefined ? {} : { announceOpportunity: input.announceOpportunity }),
    ...(input.feelOpportunity === undefined ? {} : { feelOpportunity: input.feelOpportunity }),
    ...(input.rideOffers === undefined ? {} : { rideOffers: input.rideOffers }),
    ...(input.estimateWayHome === undefined ? {} : { estimateWayHome: input.estimateWayHome }),
    now: () => new Date(clock).toISOString(),
    setInterval: (handler) => { tick = handler; return 1; },
    clearInterval: () => undefined,
  });
  await store.getState().start();
  await store.getState().resume();
  if (input.record) await store.getState().startRecording(RIDE_ID, 0);
  clock += 1_000;
  const observedAt = new Date(clock).toISOString();
  await controller.dispatch({
    type: "position.updated",
    at: observedAt,
    position: {
      coordinate: SESSION_START,
      observedAt,
      accuracyMeters: 5,
      headingDegrees: 40,
      speedMps: 12,
    },
  });
  store.getState().setMapReady(true);
  const moveTo = async (
    coordinate: { readonly lon: number; readonly lat: number },
    headingDegrees = 40,
    speedMps: number | null = 12,
  ): Promise<void> => {
    clock += 1_000;
    const at = new Date(clock).toISOString();
    await controller.dispatch({
      type: "position.updated",
      at,
      position: { coordinate, observedAt: at, accuracyMeters: 5, headingDegrees, speedMps },
    });
  };
  return {
    controller,
    recording,
    recordings,
    library,
    database,
    evaluate,
    pointer,
    store,
    writes,
    advance: (ms = 1_000) => { clock += ms; },
    /** A fresh fix at `coordinate`, heading `headingDegrees`. */
    moveTo,
    /** A break: standing still for longer than a red light. */
    settleOfferAttention: async () => {
      clock += 120_000;
      for (let fix = 0; fix < 4; fix += 1) {
        await moveTo(SESSION_START, 40, 0);
        tick?.();
      }
    },
    tick: () => tick?.(),
  };
}

describe("Ride Focus Free Ride actions", () => {
  it("does not query suggestions when their session policy is off", async () => {
    const evaluate = vi.fn(async (): Promise<LiveSuggestionResult> => ({ status: "quiet", reason: "none-ahead" }));
    const ride = await makeRide({ suggestions: "off", evaluateLiveSuggestion: evaluate });

    expect(ride.evaluate).not.toHaveBeenCalled();
    expect(ride.store.getState().suggestions).toBe("off");
    ride.store.getState().stop();
    ride.database.close();
  });

  it("clears the stale location warning once fresh GPS has returned", async () => {
    const evaluate = vi.fn(async (): Promise<LiveSuggestionResult> => ({ status: "quiet", reason: "gps" }));
    const ride = await makeRide({ suggestions: "on", evaluateLiveSuggestion: evaluate });
    await vi.waitFor(() => expect(ride.store.getState().freeRideStatusMessage).toBe("Live suggestions need a fresh, accurate location."));

    ride.tick();

    expect(ride.store.getState().navigation?.position.quality).toBe("fresh-good");
    expect(ride.store.getState().freeRideStatusMessage).toBeNull();
    expect(evaluate).toHaveBeenCalledOnce();

    ride.store.getState().stop();
    ride.database.close();
  });

  it("previews a suggestion without taking camera ownership from Free Ride", async () => {
    const suggestion = {
      id: "ahead-road",
      label: "Oak Hollow Road",
      entry: { lon: -77.19, lat: 40.11 },
      distanceToDecisionMeters: 600,
      distanceMeters: 1_200,
      route: { planningGeneration: 9, routeId: asRouteCandidateId("route_suggestion_preview") },
      routeGeometryRef: "geo_suggestion_preview" as GeometryRef,
      durationSeconds: 300,
      headingDeltaDegrees: 15,
      requiresUTurn: false,
    };
    const ride = await makeRide({
      suggestions: "on",
      evaluateLiveSuggestion: async () => ({ status: "suggestion", suggestion }),
    });

    await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(suggestion));

    expect(ride.controller.snapshot()).toMatchObject({ activity: "free", plan: { route: null } });
    expect(ride.store.getState()).toMatchObject({
      routeLine: [],
      suggestionPreviewLine: LINE,
      follow: true,
      cameraExtent: null,
    });
    // The preview is drawn inside the current view. It does not replace the
    // heading-up follow camera with an overview fit.
    expect(ride.store.getState().rideCamera).not.toBeNull();

    ride.store.getState().stop();
    ride.database.close();
  });

  it("queries only when on, binds accepted suggestions and Head Home to the same session", async () => {
    const suggestion = {
      id: "ahead-road",
      label: "Oak Hollow Road",
      entry: { lon: -77.19, lat: 40.11 },
      distanceToDecisionMeters: 600,
      distanceMeters: 1_200,
      route: { planningGeneration: 9, routeId: asRouteCandidateId("route_suggestion") },
      routeGeometryRef: "geo_suggestion" as GeometryRef,
      durationSeconds: 300,
      headingDeltaDegrees: 15,
      requiresUTurn: false,
    };
    const evaluate = vi.fn(async (): Promise<LiveSuggestionResult> => ({ status: "suggestion", suggestion }));
    const planHome = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 10, routeId: asRouteCandidateId("route_home") },
      routeGeometryRef: "geo_home" as GeometryRef,
      durationSeconds: 600,
      distanceMeters: 4_000,
    }));
    const ride = await makeRide({
      suggestions: "on",
      evaluateLiveSuggestion: evaluate,
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planHome },
    });
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(suggestion));
    const originalSessionId = ride.controller.snapshot()?.sessionId;

    ride.advance();
    await ride.store.getState().acceptLiveSuggestion();
    expect(ride.controller.snapshot()).toMatchObject({
      sessionId: originalSessionId,
      activity: "guided",
      plan: { route: suggestion.route },
    });
    expect(ride.writes.at(-1)).toMatchObject({ routeGeometryRef: suggestion.routeGeometryRef });

    ride.advance();
    await ride.store.getState().continueFreeRide();
    expect(ride.controller.snapshot()).toMatchObject({ sessionId: originalSessionId, activity: "free" });

    ride.store.getState().recenter();
    expect(ride.store.getState().follow).toBe(true);
    const cameraTokenBeforeReturn = ride.store.getState().cameraToken;
    const followTokenBeforeReturn = ride.store.getState().rideCamera?.token ?? 0;
    ride.advance();
    await ride.store.getState().headHome();
    expect(planHome).toHaveBeenCalledWith(expect.objectContaining({
      target: { kind: "saved-home", coordinate: SAVED_HOME, label: "saved Home" },
    }));
    expect(ride.controller.snapshot()).toMatchObject({
      sessionId: originalSessionId,
      activity: "guided",
      plan: { route: { routeId: "route_home" } },
    });
    expect(ride.writes.at(-1)).toMatchObject({ routeGeometryRef: "geo_home" });
    expect(ride.store.getState().follow).toBe(true);
    // The street view stays: the way home is followed, not shown from above.
    expect(ride.store.getState().cameraToken).toBe(cameraTokenBeforeReturn);
    expect(ride.store.getState().rideCamera?.token).toBeGreaterThan(followTokenBeforeReturn);
    expect(ride.store.getState().routeLine).toEqual(LINE);

    ride.store.getState().stop();
    ride.database.close();
  });

  it("keeps the preview line when a taken suggestion's geometry cannot be read again", async () => {
    const suggestion = {
      id: "ahead-road",
      label: "Oak Hollow Road",
      entry: { lon: -77.19, lat: 40.11 },
      distanceToDecisionMeters: 600,
      distanceMeters: 1_200,
      route: { planningGeneration: 9, routeId: asRouteCandidateId("route_suggestion_late") },
      routeGeometryRef: "geo_suggestion_late" as GeometryRef,
      durationSeconds: 300,
      headingDeltaDegrees: 15,
      requiresUTurn: false,
    };
    let lineReadable = true;
    const ride = await makeRide({
      suggestions: "on",
      evaluateLiveSuggestion: async () => ({ status: "suggestion", suggestion }),
      readRouteLine: async () => (lineReadable ? LINE : null),
    });
    await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(suggestion));
    expect(ride.store.getState().suggestionPreviewLine).toEqual(LINE);

    // A second geometry read can fail (storage pressure) though the line the
    // card drew is already in hand. Binding without it leaves nothing to follow.
    lineReadable = false;
    ride.advance();
    await ride.store.getState().acceptLiveSuggestion();

    expect(ride.controller.snapshot()).toMatchObject({
      activity: "guided",
      plan: { route: suggestion.route },
    });
    expect(ride.store.getState()).toMatchObject({ routeLine: LINE, routeLineAvailable: true });
    expect(ride.store.getState().lastError).toBeNull();

    ride.store.getState().stop();
    ride.database.close();
  });

  it("refuses a suggestion that has no line to follow", async () => {
    const ride = await makeRide({ suggestions: "on" });
    ride.store.setState({
      liveSuggestion: {
        id: "no-line",
        label: "Unknown road",
        entry: { lon: -77.19, lat: 40.11 },
        distanceToDecisionMeters: 600,
        distanceMeters: 1_200,
        route: { planningGeneration: 9, routeId: asRouteCandidateId("route_no_line") },
        headingDeltaDegrees: 15,
        requiresUTurn: false,
      },
      suggestionPreviewLine: [],
    });

    await ride.store.getState().acceptLiveSuggestion();

    expect(ride.controller.snapshot()).toMatchObject({ activity: "free", plan: { route: null } });
    expect(ride.store.getState().freeRideError).toBe("That road's line could not be loaded. Keep riding.");

    ride.store.getState().stop();
    ride.database.close();
  });

  it("uses and names the session start when saved Home is not set", async () => {
    const planHome = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 11, routeId: asRouteCandidateId("route_session_start") },
      routeGeometryRef: "geo_session_start" as GeometryRef,
      durationSeconds: 420,
      distanceMeters: 2_800,
    }));
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => null,
      returnPlanner: { plan: planHome },
    });

    await ride.store.getState().headHome();

    expect(planHome).toHaveBeenCalledWith(expect.objectContaining({
      target: { kind: "session-start", coordinate: SESSION_START, label: "your session start" },
    }));
    expect(ride.store.getState().freeRideStatusMessage).toBe("Returning to your session start.");
    expect(ride.controller.snapshot()).toMatchObject({
      activity: "guided",
      plan: { route: { routeId: "route_session_start" } },
    });

    ride.store.getState().stop();
    ride.database.close();
  });

  it("finds a lower-workload way back without starting a new RideSession", async () => {
    const planReturn = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 12, routeId: asRouteCandidateId("route_easy") },
      routeGeometryRef: "geo_easy" as GeometryRef,
      durationSeconds: 480,
      distanceMeters: 2_800,
    }));
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planReturn },
    });
    const sessionId = ride.controller.snapshot()?.sessionId;

    await ride.store.getState().easierWayBack();

    expect(planReturn).toHaveBeenCalledWith(expect.objectContaining({
      mode: "fatigue",
      target: { kind: "saved-home", coordinate: SAVED_HOME, label: "saved Home" },
    }));
    expect(ride.controller.snapshot()).toMatchObject({
      sessionId,
      activity: "guided",
      plan: { route: { routeId: "route_easy" } },
    });
    expect(ride.store.getState().freeRideStatusMessage).toBe("Easier route · 1.7 mi to go");

    ride.store.getState().stop();
    ride.database.close();
  });

  it("routes a Free Ride to a place the rider searched for", async () => {
    const planToPlace = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 13, routeId: asRouteCandidateId("route_searched_place") },
      routeGeometryRef: "geo_searched_place" as GeometryRef,
      durationSeconds: 600,
      distanceMeters: 6_400,
    }));
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planToPlace },
    });
    const sessionId = ride.controller.snapshot()?.sessionId;
    const place = { lon: -77.15, lat: 40.2 };

    await ride.store.getState().navigateTo({ coordinate: place, label: "Riverside Diner" });

    // The same planner that takes a rider home, asked a destination question.
    expect(planToPlace).toHaveBeenCalledWith(expect.objectContaining({
      mode: "head-home",
      target: { kind: "chosen-destination", coordinate: place, label: "Riverside Diner" },
    }));
    expect(ride.controller.snapshot()).toMatchObject({
      sessionId,
      activity: "guided",
      plan: { route: { routeId: "route_searched_place" } },
    });
    expect(ride.store.getState().freeRideStatusMessage).toBe("Route to Riverside Diner · 4 mi to go");
    expect(ride.writes.at(-1)).toMatchObject({ routeGeometryRef: "geo_searched_place" });

    ride.store.getState().stop();
    ride.database.close();
  });

  it("turns around by routing back to the session start instead of reversing geometry", async () => {
    const planReturn = vi.fn(async (request: { readonly mode: import("@/application/free-ride/return-routing").ReturnMode }) => ({
      status: "planned" as const,
      route: {
        planningGeneration: request.mode === "head-home" ? 11 : 12,
        routeId: asRouteCandidateId(request.mode === "head-home" ? "route_home" : "route_turn"),
      },
      routeGeometryRef: (request.mode === "head-home" ? "geo_home" : "geo_turn") as GeometryRef,
      durationSeconds: 420,
      distanceMeters: 3_200,
    }));
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planReturn },
    });

    await ride.store.getState().headHome();
    expect(ride.controller.snapshot()?.activity).toBe("guided");
    await ride.store.getState().turnAround();

    expect(planReturn).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: "turn-around",
      target: { kind: "session-start", coordinate: SESSION_START, label: "Ride start" },
    }));
    expect(ride.controller.snapshot()).toMatchObject({
      activity: "guided",
      plan: { route: { routeId: "route_turn" } },
    });
    expect(ride.store.getState().rerouteMessage).toBe("Turned around · 2 mi to go");

    ride.store.getState().stop();
    ride.database.close();
  });

  it("aborts a pending Head Home plan when a suggestion changes the RideSession", async () => {
    const suggestion = {
      id: "ahead-road",
      label: "Oak Hollow Road",
      entry: { lon: -77.19, lat: 40.11 },
      distanceToDecisionMeters: 600,
      distanceMeters: 1_200,
      route: { planningGeneration: 9, routeId: asRouteCandidateId("route_suggestion") },
      routeGeometryRef: "geo_suggestion" as GeometryRef,
      durationSeconds: 300,
      headingDeltaDegrees: 15,
      requiresUTurn: false,
    };
    const evaluate = vi.fn(async (): Promise<LiveSuggestionResult> => ({ status: "suggestion", suggestion }));
    let resolveHome: (result: Extract<ReturnPlanResult, { readonly status: "planned" }>) => void = () => undefined;
    const pendingHome = new Promise<Extract<ReturnPlanResult, { readonly status: "planned" }>>((resolve) => {
      resolveHome = resolve;
    });
    const planHome = vi.fn((request: { readonly signal: AbortSignal }) => {
      void request;
      return pendingHome;
    });
    const ride = await makeRide({
      suggestions: "on",
      evaluateLiveSuggestion: evaluate,
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planHome },
    });
    await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(suggestion));

    const headHome = ride.store.getState().headHome();
    await vi.waitFor(() => expect(planHome).toHaveBeenCalledOnce());
    const signal = planHome.mock.calls[0]?.[0].signal;
    await ride.store.getState().acceptLiveSuggestion();

    expect(signal?.aborted).toBe(true);
    resolveHome({
      status: "planned",
      route: { planningGeneration: 10, routeId: asRouteCandidateId("route_home") },
      routeGeometryRef: "geo_home" as GeometryRef,
      durationSeconds: 600,
      distanceMeters: 4_000,
    });
    await headHome;
    expect(ride.controller.snapshot()).toMatchObject({
      activity: "guided",
      plan: { route: { routeId: "route_suggestion" } },
    });

    ride.store.getState().stop();
    ride.database.close();
  });

  it("does not bind a Head Home route planned for an older RideDocument revision", async () => {
    let resolveHome: (result: Extract<ReturnPlanResult, { readonly status: "planned" }>) => void = () => undefined;
    const pendingHome = new Promise<Extract<ReturnPlanResult, { readonly status: "planned" }>>((resolve) => {
      resolveHome = resolve;
    });
    const planHome = vi.fn(() => pendingHome);
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planHome },
    });

    const headHome = ride.store.getState().headHome();
    await vi.waitFor(() => expect(planHome).toHaveBeenCalledOnce());
    ride.advance();
    const revised = await ride.controller.dispatch(rideRevisedEvent({
      rideRevision: 1,
      route: null,
    }, new Date(BASE + 7_000).toISOString()));
    expect(revised.outcome).toBe("applied");

    resolveHome({
      status: "planned",
      route: { planningGeneration: 10, routeId: asRouteCandidateId("route_home") },
      routeGeometryRef: "geo_home" as GeometryRef,
      durationSeconds: 600,
      distanceMeters: 4_000,
    });
    await headHome;

    expect(ride.controller.snapshot()).toMatchObject({
      activity: "free",
      plan: { rideRevision: 1, route: null },
    });
    expect(ride.writes).toHaveLength(0);
    expect(ride.store.getState().freeRideError).toMatch(/Ride details changed/);

    ride.store.getState().stop();
    ride.database.close();
  });
});

describe("Ride Focus reroute", () => {
  const homePlan = vi.fn(async () => ({
    status: "planned" as const,
    route: { planningGeneration: 11, routeId: asRouteCandidateId("route_home") },
    routeGeometryRef: "geo_home" as GeometryRef,
    durationSeconds: 600,
    distanceMeters: 4_000,
  }));

  async function guidedRide(reroutePlanner: GuidedReroutePlanner) {
    const ride = await makeRide({ suggestions: "off", readSavedHome: () => SAVED_HOME, returnPlanner: { plan: homePlan }, reroutePlanner });
    await ride.store.getState().headHome();
    expect(ride.controller.snapshot()?.activity).toBe("guided");
    return ride;
  }

  it("routes through a chosen detour and binds the new route", async () => {
    const plan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 12, routeId: asRouteCandidateId("route_via_fuel") },
      routeGeometryRef: "geo_via_fuel" as GeometryRef,
      durationSeconds: 700,
      distanceMeters: 5_000,
    }));
    const ride = await guidedRide({ plan });
    expect(ride.store.getState().rerouteAvailable).toBe(true);

    await ride.store.getState().reroute({ coordinate: { lon: -77.3, lat: 40.2 }, label: "Sunoco" });

    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ detour: { coordinate: { lon: -77.3, lat: 40.2 }, label: "Sunoco" } }));
    expect(ride.controller.snapshot()).toMatchObject({ activity: "guided", plan: { route: { routeId: "route_via_fuel" } } });
    expect(ride.writes.at(-1)).toMatchObject({ routeGeometryRef: "geo_via_fuel", routeDurationSeconds: 700 });
    expect(ride.store.getState()).toMatchObject({ rerouteBusy: false, rerouteError: null, rerouteMessage: "Via Sunoco · 3.1 mi to go" });

    ride.store.getState().stop();
    ride.database.close();
  });

  it("commits a reroute and its geometry together, even if the bootstrap pointer is stale", async () => {
    const journal = { failed: false };
    const plan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 12, routeId: asRouteCandidateId("route_recovered") },
      routeGeometryRef: "geo_recovered" as GeometryRef,
      durationSeconds: 700,
      distanceMeters: 5_000,
    }));
    const ride = await makeRide({ suggestions: "off", failingJournal: journal, readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: homePlan }, reroutePlanner: { plan } });
    await ride.store.getState().headHome();
    const before = ride.controller.snapshot()!;
    const detour = { coordinate: { lon: -77.3, lat: 40.2 }, label: "Sunoco" };

    journal.failed = true;
    await ride.store.getState().reroute(detour);
    expect(ride.controller.snapshot()?.plan.route?.routeId).toBe("route_recovered");
    expect(ride.writes.at(-1)?.routeGeometryRef).toBe("geo_home");
    expect(ride.store.getState().journalWriteFailed).toBe(true);
    const repository = createRideSessionRepository({ database: ride.database });
    expect((await repository.loadSession(before.sessionId))?.checkpoint).toMatchObject({
      state: { plan: { route: before.plan.route } },
      routePointer: { routeGeometryRef: "geo_home" },
    });

    journal.failed = false;
    await ride.controller.flush();
    const reload = createRideSessionController({ repository, now: () => new Date(BASE + 90_000).toISOString() });
    expect(await reload.resume(before.sessionId)).toMatchObject({
      status: "restored",
      state: { plan: { route: { routeId: "route_recovered" } } },
      routePointer: { routeGeometryRef: "geo_recovered", routeDurationSeconds: 700 },
    });
    ride.store.getState().stop();
    ride.database.close();
  });

  it("plans a loop from here in Free Ride, and a missed turn gets the rider back on it", async () => {
    const reroutePlan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const returnPlan = vi.fn(async (request: { readonly mode: import("@/application/free-ride/return-routing").ReturnMode; readonly fallbackToBest?: boolean }) => ({
      status: "planned" as const,
      route: {
        planningGeneration: request.fallbackToBest === true ? 50 + returnPlan.mock.calls.length : 40,
        routeId: asRouteCandidateId(`route_loop_${returnPlan.mock.calls.length}`),
      },
      routeGeometryRef: "geo_loop" as GeometryRef,
      durationSeconds: 7_000,
      distanceMeters: request.fallbackToBest === true ? 1_609 : 80_467,
    }));
    const ride = await makeRide({ suggestions: "off", returnPlanner: { plan: returnPlan }, reroutePlanner: { plan: reroutePlan } });

    await ride.store.getState().loopFromHere(120);
    expect(returnPlan).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: "loop",
      loopMinutes: 120,
      target: expect.objectContaining({ kind: "session-start", label: "Loop start" }),
    }));
    expect(ride.controller.snapshot()?.activity).toBe("guided");
    expect(ride.store.getState().freeRideStatusMessage).toBe("Loop from here · 50 mi");

    ride.advance();
    await ride.store.getState().reroute();
    expect(returnPlan).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: "loop",
      fallbackToBest: true,
      target: expect.objectContaining({ label: "Loop start" }),
    }));
    expect(returnPlan.mock.lastCall?.[0]).not.toHaveProperty("loopMinutes");
    expect(ride.store.getState().rerouteMessage).toBe("Back on your loop · 1 mi to go");
    expect(reroutePlan).not.toHaveBeenCalled();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("keeps a turn-around heading back to the ride start when the rider reroutes or goes off the line", async () => {
    const reroutePlan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const returnPlan = vi.fn(async (request: { readonly mode: import("@/application/free-ride/return-routing").ReturnMode; readonly fallbackToBest?: boolean }) => ({
      status: "planned" as const,
      route: {
        planningGeneration: request.fallbackToBest === true ? 30 + returnPlan.mock.calls.length : 20,
        routeId: asRouteCandidateId(`route_back_${returnPlan.mock.calls.length}`),
      },
      routeGeometryRef: "geo_back" as GeometryRef,
      durationSeconds: 300,
      distanceMeters: 1_609,
    }));
    const ride = await makeRide({ suggestions: "off", readSavedHome: () => SAVED_HOME, returnPlanner: { plan: returnPlan }, reroutePlanner: { plan: reroutePlan } });
    await ride.store.getState().turnAround();
    expect(ride.controller.snapshot()?.activity).toBe("guided");
    const back = { kind: "session-start", coordinate: SESSION_START, label: "Ride start" };

    ride.advance();
    await ride.store.getState().reroute();
    expect(returnPlan).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "turn-around", target: back, fallbackToBest: true }));
    expect(ride.store.getState().rerouteMessage).toBe("New way back · 1 mi to go");

    ride.advance();
    await ride.store.getState().reroute({ coordinate: { lon: -77.3, lat: 40.2 }, label: "Sunoco" });
    expect(returnPlan).toHaveBeenLastCalledWith(expect.objectContaining({ target: back, via: { coordinate: { lon: -77.3, lat: 40.2 }, label: "Sunoco" } }));
    expect(ride.store.getState().rerouteMessage).toBe("Via Sunoco · 1 mi to go");

    expect(reroutePlan).not.toHaveBeenCalled();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("rides home the way picked on a far ride's page, and keeps that way on every re-plan (#533)", async () => {
    const reroutePlan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const returnPlan = vi.fn(async (request: { readonly mode: import("@/application/free-ride/return-routing").ReturnMode; readonly style?: string }) => ({
      status: "planned" as const,
      route: { planningGeneration: (request.style === undefined ? 0 : 40) + returnPlan.mock.calls.length, routeId: asRouteCandidateId(`route_home_${returnPlan.mock.calls.length}`) },
      routeGeometryRef: "geo_home" as GeometryRef,
      durationSeconds: 300,
      distanceMeters: 1_609,
    }));
    const ride = await makeRide({ suggestions: "off", readSavedHome: () => null, returnPlanner: { plan: returnPlan }, reroutePlanner: { plan: reroutePlan } });
    const home = { lon: -77.4, lat: 40.3 };
    await ride.store.getState().rideHome(home, "twisty");
    const target = { kind: "saved-home", coordinate: home, label: "Home" };
    expect(returnPlan).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "head-home", target, style: "twisty" }));
    expect(ride.controller.snapshot()?.activity).toBe("guided");

    ride.advance();
    await ride.store.getState().reroute();
    expect(returnPlan).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "head-home", target, style: "twisty" }));
    expect(ride.store.getState().rerouteMessage).toBe("Twisty way home · 1 mi to go");
    expect(reroutePlan).not.toHaveBeenCalled();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("replans by itself once the rider is off the route, then waits out a cooldown", async () => {
    const plan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const ride = await guidedRide({ plan });
    await ride.controller.dispatch({ type: "off-route.changed", at: new Date(BASE + 7_000).toISOString(), state: "on-route" } as never);
    ride.tick();

    await ride.controller.dispatch({ type: "off-route.changed", at: new Date(BASE + 8_000).toISOString(), state: "off-route" } as never);
    ride.tick();
    await vi.waitFor(() => expect(plan).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(ride.store.getState().rerouteError).toBe("No new route found yet."));

    ride.tick();
    expect(plan).toHaveBeenCalledOnce();

    ride.store.getState().stop();
    ride.database.close();
  });

  it("never replans a rider parked off the line, and does once they ride away from the spot", async () => {
    const plan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const ride = await guidedRide({ plan });
    const here = ride.store.getState().navigation?.position.coordinate as { lon: number; lat: number };
    await ride.controller.dispatch({ type: "off-route.changed", at: new Date(BASE + 8_000).toISOString(), state: "off-route" } as never);
    // Two minutes of helmet, gloves and GPS drift: the plan was made from here already.
    for (let step = 0; step < 8; step += 1) {
      ride.advance(15_000);
      await ride.moveTo({ lon: here.lon + (step % 2) * 0.0001, lat: here.lat });
      ride.tick();
    }
    expect(plan).not.toHaveBeenCalled();

    ride.advance(15_000);
    await ride.moveTo({ lon: here.lon, lat: here.lat - 0.002 });
    ride.tick();
    await vi.waitFor(() => expect(plan).toHaveBeenCalledOnce());
    ride.store.getState().stop();
    ride.database.close();
  });

  describe("copilot (FREE-RIDE-COPILOT §2, §6)", () => {
    const opportunity = {
      id: "ahead-road",
      label: "Oak Hollow Road",
      entry: { lon: -77.19, lat: 40.11 },
      distanceToDecisionMeters: 1_500,
      distanceMeters: 1_600,
      route: { planningGeneration: 9, routeId: asRouteCandidateId("route_opportunity") },
      routeGeometryRef: "geo_opportunity" as GeometryRef,
      durationSeconds: 300,
      headingDeltaDegrees: 15,
      requiresUTurn: false,
    };

    it("keeps a valid opportunity through query ticks and says it once (FR-03)", async () => {
      const announce = vi.fn();
      const feel = vi.fn();
      const ride = await makeRide({
        suggestions: "on",
        evaluateLiveSuggestion: async () => ({ status: "suggestion", suggestion: opportunity }),
        announceOpportunity: announce,
        feelOpportunity: feel,
      });
      await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(opportunity));
      for (let step = 1; step <= 3; step += 1) {
        ride.advance(31_000);
        await ride.moveTo({ lon: -77.2 + step * 0.001, lat: 40.1 + step * 0.001 });
        ride.tick();
      }
      expect(ride.evaluate).toHaveBeenCalledOnce();
      expect(ride.store.getState().liveSuggestion).toEqual(opportunity);
      expect(ride.store.getState().liveSuggestionDistanceMeters).toBeLessThan(opportunity.distanceToDecisionMeters);
      expect(announce).toHaveBeenCalledOnce();
      expect(announce.mock.calls[0]?.[0]).toMatch(/^Oak Hollow Road, ahead in /);
      expect(feel).toHaveBeenCalledWith("opportunity");
      ride.store.getState().stop();
      ride.database.close();
    });

    it("drops the opportunity once the rider has passed its decision point", async () => {
      const ride = await makeRide({
        suggestions: "on",
        evaluateLiveSuggestion: async () => ({ status: "suggestion", suggestion: opportunity }),
      });
      await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(opportunity));
      await ride.moveTo({ lon: -77.185, lat: 40.115 });
      ride.tick();
      expect(ride.store.getState().liveSuggestion).toBeNull();
      expect(ride.store.getState().suggestionPreviewLine).toEqual([]);
      ride.store.getState().stop();
      ride.database.close();
    });

    it("returns to Free Ride by itself at the end of a taken opportunity (FR-04)", async () => {
      const feel = vi.fn();
      const ride = await makeRide({
        suggestions: "on",
        evaluateLiveSuggestion: async () => ({ status: "suggestion", suggestion: opportunity }),
        feelOpportunity: feel,
      });
      await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(opportunity));
      const sessionId = ride.controller.snapshot()?.sessionId;
      ride.advance();
      await ride.store.getState().acceptLiveSuggestion();
      expect(ride.controller.snapshot()).toMatchObject({ sessionId, activity: "guided" });
      expect(feel).toHaveBeenCalledWith("accepted");
      ride.tick();
      // The segment's end (LINE's last point).
      await ride.moveTo({ lon: -77.19, lat: 40.11 });
      ride.tick();
      await vi.waitFor(() => expect(ride.controller.snapshot()).toMatchObject({ sessionId, activity: "free" }));
      await vi.waitFor(() => expect(ride.store.getState().freeRideStatusMessage).toBe("Back to Free Ride."));
      expect(feel).toHaveBeenCalledWith("returned");
      ride.store.getState().stop();
      ride.database.close();
    });
  });
});

describe("Free Ride ride offers (#14)", () => {
  function planned(id: string, minutes: number): ReturnPlanResult {
    return {
      status: "planned",
      route: { planningGeneration: 50 + minutes, routeId: asRouteCandidateId(`route_offer_${id}`) },
      routeGeometryRef: `geo_offer_${id}` as GeometryRef,
      durationSeconds: minutes * 60,
      distanceMeters: minutes * 800,
    };
  }

  it("plans the best offer, shows it with a summary, and speaks it once", async () => {
    const plan = vi.fn(async (request: { readonly mode: string; readonly loopMinutes?: number }) =>
      planned(`loop${request.loopMinutes ?? 0}`, request.loopMinutes ?? 30));
    const announce = vi.fn();
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan }, announceOpportunity: announce });
    await ride.settleOfferAttention();

    await vi.waitFor(() => expect(ride.store.getState().rideOffer).not.toBeNull());
    expect(ride.store.getState().rideOffer).toMatchObject({ id: "loop:45", summary: { minutes: 45, chips: ["Curvy", "Back here"] } });
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ mode: "loop", loopMinutes: 45 }));
    expect(ride.store.getState().suggestionPreviewLine).toEqual(LINE);
    expect(ride.store.getState().routeLine).toEqual([]);
    expect(ride.store.getState().routeLineAvailable).toBe(false);
    expect(announce).toHaveBeenCalledOnce();
    // Nothing is bound until the rider takes it.
    expect(ride.controller.snapshot()).toMatchObject({ activity: "free", plan: { route: null } });

    ride.store.getState().stop();
    ride.database.close();
  });

  it("swipe right binds the offer as a guided ride that hands back to Free Ride", async () => {
    const plan = vi.fn(async () => planned("take", 45));
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer).not.toBeNull());

    await ride.store.getState().acceptRideOffer();

    expect(ride.controller.snapshot()).toMatchObject({ activity: "guided", plan: { route: { routeId: "route_offer_take" } } });
    expect(ride.writes.at(-1)).toMatchObject({ routeGeometryRef: "geo_offer_take", routeDurationSeconds: 2_700 });
    expect(ride.store.getState()).toMatchObject({
      rideOffer: null,
      routeLine: LINE,
      routeLineAvailable: true,
      freeRideStatusMessage: "Riding your loop. Free Ride picks up back here.",
    });

    ride.store.getState().stop();
    ride.database.close();
  });

  it("builds the guided navigation engine only after the offer's line is bound", async () => {
    const plan = vi.fn(async () => planned("start-engine", 45));
    const created: {
      readonly state: RideSessionState;
      readonly routeLine: readonly { readonly lon: number; readonly lat: number }[];
    }[] = [];
    const engines: ReturnType<typeof engineDouble>[] = [];
    const ride = await makeRide({
      suggestions: "on",
      rideOffers: true,
      returnPlanner: { plan },
      createNavigationEngine: (state, routeLine) => {
        created.push({ state, routeLine });
        const double = engineDouble();
        engines.push(double);
        return double.engine;
      },
    });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer?.id).toBe("loop:45"));

    await ride.store.getState().acceptRideOffer();

    // The guided engine is created from the accepted line, not the empty Free
    // Ride line — an empty one fails its own binding check and never starts.
    expect(created.at(-1)?.state).toMatchObject({
      activity: "guided",
      plan: { route: { routeId: "route_offer_start-engine" } },
    });
    expect(created.at(-1)?.routeLine).toEqual(LINE);
    expect(engines.at(-1)?.start).toHaveBeenCalledOnce();
    expect(ride.store.getState().lastError).toBeNull();

    ride.store.getState().stop();
    ride.database.close();
  });

  it("takes a Home offer without planning it a second time", async () => {
    const plan = vi.fn(async (request: { readonly mode: string; readonly loopMinutes?: number }) => {
      if (request.mode === "head-home") {
        return {
          status: "planned" as const,
          route: { planningGeneration: 77, routeId: asRouteCandidateId("route_offer_home") },
          routeGeometryRef: "geo_offer_home" as GeometryRef,
          durationSeconds: 1_800,
          distanceMeters: 24_000,
        };
      }
      return planned(`loop${request.loopMinutes ?? 0}`, request.loopMinutes ?? 30);
    });
    const ride = await makeRide({
      suggestions: "on",
      rideOffers: true,
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan },
    });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer?.id).toBe("loop:45"));
    ride.store.getState().skipRideOffer();
    ride.advance(180_000);
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer?.id).toBe("loop:90"));
    ride.store.getState().skipRideOffer();
    ride.advance(180_000);
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer?.id).toBe("home"));
    const plansBeforeAccept = plan.mock.calls.length;

    ride.advance();
    await ride.store.getState().acceptRideOffer();

    // The plan the card was summarized from is the one bound; Home is not
    // re-planned behind the rider's back.
    expect(plan).toHaveBeenCalledTimes(plansBeforeAccept);
    expect(ride.controller.snapshot()).toMatchObject({
      activity: "guided",
      plan: { route: { routeId: "route_offer_home" } },
    });
    expect(ride.writes.at(-1)).toMatchObject({ routeGeometryRef: "geo_offer_home" });
    expect(ride.store.getState().freeRideStatusMessage).toBe("Riding to your saved Home. Free Ride picks up there.");

    ride.store.getState().stop();
    ride.database.close();
  });

  it("swipe left never brings that offer back, and the next waits for a break", async () => {
    const plan = vi.fn(async (request: { readonly loopMinutes?: number }) =>
      planned(`loop${request.loopMinutes ?? 0}`, request.loopMinutes ?? 30));
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer?.id).toBe("loop:45"));

    ride.store.getState().skipRideOffer();
    expect(ride.store.getState().rideOffer).toBeNull();
    await ride.moveTo({ lon: -77.199, lat: 40.101 });
    ride.tick();
    expect(ride.store.getState().rideOfferBusy).toBe(false);
    expect(ride.store.getState().rideOffer).toBeNull();

    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer?.id).toBe("loop:90"));

    ride.store.getState().stop();
    ride.database.close();
  });

  it("an ignored offer lapses and counts as a skip", async () => {
    const plan = vi.fn(async () => planned("lapse", 45));
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer).not.toBeNull());
    const lifetime = ride.store.getState().rideOffer?.lifetimeMs ?? 0;

    ride.advance(lifetime);
    ride.tick();

    expect(ride.store.getState().rideOffer).toBeNull();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("does not start a whole-ride offer when speed is unknown, even when requested", async () => {
    const plan = vi.fn(async () => planned("unknown-speed", 45));
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });

    await ride.moveTo(SESSION_START, 40, null);
    ride.tick();
    ride.store.getState().requestRideOffer();

    expect(plan).not.toHaveBeenCalled();
    expect(ride.store.getState().rideOffer).toBeNull();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("does not publish an offer planned before the rider turns", async () => {
    let resolvePlan: (result: ReturnPlanResult) => void = () => undefined;
    const pendingPlan = new Promise<ReturnPlanResult>((resolve) => { resolvePlan = resolve; });
    const plan = vi.fn(() => pendingPlan);
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(plan).toHaveBeenCalledOnce());

    await ride.moveTo(SESSION_START, 120);
    ride.tick();
    resolvePlan(planned("turned", 45));
    await vi.waitFor(() => expect(ride.store.getState().rideOfferBusy).toBe(false));

    expect(ride.store.getState().rideOffer).toBeNull();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("rechecks suggestion eligibility before publishing a completed plan", async () => {
    let resolvePlan: (result: ReturnPlanResult) => void = () => undefined;
    const pendingPlan = new Promise<ReturnPlanResult>((resolve) => { resolvePlan = resolve; });
    const plan = vi.fn(() => pendingPlan);
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(plan).toHaveBeenCalledOnce());

    ride.advance();
    const changed = await ride.controller.dispatch(suggestionsChangedEvent("off", new Date(BASE + 200_000).toISOString()));
    expect(changed.outcome).toBe("applied");
    resolvePlan(planned("suggestions-off", 45));
    await vi.waitFor(() => expect(ride.store.getState().rideOfferBusy).toBe(false));

    expect(ride.store.getState().rideOffer).toBeNull();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("skips an offer when its route geometry is unavailable", async () => {
    const plan = vi.fn(async () => plan.mock.calls.length === 1
      ? planned("missing-line", 45)
      : { status: "unavailable" as const, reason: "no-route" as const });
    const ride = await makeRide({
      suggestions: "on",
      rideOffers: true,
      returnPlanner: { plan },
      readRouteLine: async () => null,
    });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOfferBusy).toBe(false));

    expect(plan).toHaveBeenCalledTimes(2);
    expect(ride.store.getState()).toMatchObject({
      rideOffer: null,
      rideOfferBusy: false,
      suggestionPreviewLine: [],
    });
    ride.store.getState().stop();
    ride.database.close();
  });

  it("clears public offer state when the store stops", async () => {
    const plan = vi.fn(async () => planned("stop", 45));
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer).not.toBeNull());

    ride.store.getState().stop();

    expect(ride.store.getState()).toMatchObject({
      rideOffer: null,
      rideOfferBusy: false,
      suggestionPreviewLine: [],
    });
    ride.database.close();
  });

  it("does not start a whole-ride planner while a segment suggestion is pending", async () => {
    const suggestion = {
      id: "ahead-road",
      label: "Oak Hollow Road",
      entry: { lon: -77.19, lat: 40.11 },
      distanceToDecisionMeters: 600,
      distanceMeters: 1_200,
      route: { planningGeneration: 9, routeId: asRouteCandidateId("route_competing") },
      routeGeometryRef: "geo_competing" as GeometryRef,
      durationSeconds: 300,
      headingDeltaDegrees: 15,
      requiresUTurn: false,
    };
    let resolveSuggestion: (result: LiveSuggestionResult) => void = () => undefined;
    const pendingSuggestion = new Promise<LiveSuggestionResult>((resolve) => { resolveSuggestion = resolve; });
    const evaluate = vi.fn(() => pendingSuggestion);
    const plan = vi.fn(async () => planned("competing-offer", 45));
    const ride = await makeRide({
      suggestions: "on",
      evaluateLiveSuggestion: evaluate,
      rideOffers: true,
      returnPlanner: { plan },
    });
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalledOnce());
    await ride.settleOfferAttention();

    expect(ride.store.getState().suggestionBusy).toBe(true);
    expect(plan).not.toHaveBeenCalled();
    resolveSuggestion({ status: "suggestion", suggestion });
    await vi.waitFor(() => expect(ride.store.getState().liveSuggestion).toEqual(suggestion));

    expect(plan).not.toHaveBeenCalled();
    expect(ride.store.getState().suggestionPreviewLine).toEqual(LINE);
    ride.store.getState().stop();
    ride.database.close();
  });

  it("stays off unless the composition root turns offers on", async () => {
    const plan = vi.fn(async () => planned("off", 45));
    const ride = await makeRide({ suggestions: "on", returnPlanner: { plan } });
    ride.tick();
    await Promise.resolve();
    expect(plan).not.toHaveBeenCalled();
    expect(ride.store.getState().rideOffersAvailable).toBe(false);
    ride.store.getState().stop();
    ride.database.close();
  });
});

describe("Ride Focus navigation engine binding", () => {
  it("waits for a guided ride's line and rebuilds the engine when it arrives", async () => {
    let lineReadable = false;
    const created: {
      readonly state: RideSessionState;
      readonly routeLine: readonly { readonly lon: number; readonly lat: number }[];
    }[] = [];
    const engines: ReturnType<typeof engineDouble>[] = [];
    const planHome = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 31, routeId: asRouteCandidateId("route_home_late") },
      routeGeometryRef: "geo_home_late" as GeometryRef,
      durationSeconds: 1_200,
      distanceMeters: 9_000,
    }));
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => SAVED_HOME,
      returnPlanner: { plan: planHome },
      readRouteLine: async () => (lineReadable ? LINE : null),
      createNavigationEngine: (state, routeLine) => {
        created.push({ state, routeLine });
        const double = engineDouble();
        engines.push(double);
        return double.engine;
      },
    });

    await ride.store.getState().headHome();

    // A guided binding exists, but with no readable line there is nothing to
    // guide by; a guided engine built on an empty line fails and freezes GPS.
    expect(ride.controller.snapshot()?.activity).toBe("guided");
    expect(created.filter((entry) => entry.state.activity === "guided")).toHaveLength(0);
    expect(ride.store.getState().routeLineAvailable).toBe(false);
    expect(ride.store.getState().lastError).toBeNull();

    await ride.store.getState().pause();
    expect(created.filter((entry) => entry.state.activity === "guided")).toHaveLength(0);

    lineReadable = true;
    await ride.store.getState().resume();

    // The line is part of the engine's identity: the arrived line rebuilds it.
    const guided = created.filter((entry) => entry.state.activity === "guided");
    expect(guided).toHaveLength(1);
    expect(guided[0]?.routeLine).toEqual(LINE);
    expect(engines.at(-1)?.start).toHaveBeenCalledOnce();
    expect(ride.store.getState().routeLineAvailable).toBe(true);
    expect(ride.store.getState().lastError).toBeNull();

    ride.store.getState().stop();
    ride.database.close();
  });
});

describe("Ride Focus journal write failures", () => {
  function collectTelemetryIntents(): { readonly intents: string[]; readonly stop: () => void } {
    const intents: string[] = [];
    const listener = (event: Event): void => {
      intents.push((event as CustomEvent<{ readonly name: string }>).detail.name);
    };
    window.addEventListener(UI_TELEMETRY_INTENT_EVENT, listener);
    return {
      intents,
      stop: () => window.removeEventListener(UI_TELEMETRY_INTENT_EVENT, listener),
    };
  }

  it("surfaces a failed completion, keeps the pointer and does not report the ride saved", async () => {
    const journal = { failed: false };
    const ride = await makeRide({ suggestions: "off", failingJournal: journal });
    const telemetry = collectTelemetryIntents();

    journal.failed = true;
    ride.advance();
    await ride.store.getState().finish();

    expect(ride.controller.snapshot()?.activity).toBe("completed");
    expect(ride.store.getState().journalWriteFailed).toBe(true);
    // Not durable, so the pointer stays: the ride must still be recoverable.
    expect(ride.pointer.read().status).toBe("found");
    expect(telemetry.intents).not.toContain("ride_completed");

    telemetry.stop();
    ride.store.getState().stop();
    ride.database.close();
  });

  it("leaving the ride mid-outage makes one last save, so a return restores the latest ride", async () => {
    const journal = { failed: false };
    const ride = await makeRide({ suggestions: "off", failingJournal: journal });
    const sessionId = ride.controller.snapshot()!.sessionId;

    journal.failed = true;
    await ride.store.getState().pause();
    expect(ride.store.getState().journalWriteFailed).toBe(true);
    journal.failed = false;

    ride.store.getState().stop();
    const repository = createRideSessionRepository({ database: ride.database });
    await vi.waitFor(async () => {
      expect((await repository.loadSession(sessionId))?.checkpoint?.state.activity).toBe("paused");
    });
    expect(ride.controller.journalWriteFailed()).toBe(false);
    ride.database.close();
  });

  it("surfaces a failed pause instead of reporting nothing", async () => {
    const journal = { failed: false };
    const ride = await makeRide({ suggestions: "off", failingJournal: journal });

    journal.failed = true;
    await ride.store.getState().pause();

    expect(ride.controller.snapshot()?.activity).toBe("paused");
    expect(ride.store.getState().lastError).toBeNull();
    expect(ride.store.getState().journalWriteFailed).toBe(true);

    // A paused rider gets no fresh fixes to trigger a write.
    journal.failed = false;
    ride.tick();
    await vi.waitFor(() => expect(ride.store.getState().journalWriteFailed).toBe(false));
    const stored = await createRideSessionRepository({ database: ride.database }).loadSession(ride.controller.snapshot()!.sessionId);
    expect(stored?.checkpoint?.state.activity).toBe("paused");

    ride.store.getState().stop();
    ride.database.close();
  });
});


describe("Free Ride recording and smarts", () => {
  it("starts recording mid-ride without replacing the session, keeps suggestions, and saves to My rides", async () => {
    const ride = await makeRide({ suggestions: "on", evaluateLiveSuggestion: async () => ({ status: "quiet", reason: "none-ahead" }) });
    const sessionId = ride.controller.snapshot()?.sessionId;
    await ride.store.getState().startRecording(RIDE_ID, 0);
    expect(ride.controller.snapshot()).toMatchObject({ sessionId, activity: "free", suggestions: "on" });
    expect(ride.controller.snapshot()?.recordingId).toMatch(/^rec_/);
    ride.advance(31_000);
    await ride.moveTo(SESSION_START);
    ride.tick();
    await vi.waitFor(() => expect(ride.evaluate?.mock.calls.length).toBeGreaterThan(1));
    await ride.store.getState().setSuggestions(false);
    expect(ride.controller.snapshot()?.suggestions).toBe("off");
    await ride.store.getState().setSuggestions(true);
    expect(ride.controller.snapshot()?.suggestions).toBe("on");
    await ride.recording.append({ coordinate: SESSION_START, observedAt: new Date(BASE + 40_000).toISOString(), accuracyMeters: 5 });
    await ride.recording.append({ coordinate: LINE[1], observedAt: new Date(BASE + 50_000).toISOString(), accuracyMeters: 5 });
    ride.advance(60_000);
    await ride.store.getState().finish();
    expect(ride.controller.snapshot()?.activity).toBe("completed");
    expect(await ride.library.listRides()).toHaveLength(1);
    expect(ride.pointer.read().status).toBe("absent");
    ride.store.getState().stop();
    ride.database.close();
  });

  it("plans Head Home and resumes Free Ride while recording", async () => {
    const plan = vi.fn(async () => ({ status: "planned" as const, route: { planningGeneration: 42, routeId: asRouteCandidateId("route_record_home") }, routeGeometryRef: "geo_home" as GeometryRef, durationSeconds: 300, distanceMeters: 2000 }));
    const ride = await makeRide({ suggestions: "off", readSavedHome: () => SAVED_HOME, returnPlanner: { plan } });
    await ride.store.getState().startRecording(RIDE_ID, 0);
    const id = ride.controller.snapshot()?.recordingId;
    expect(id).toMatch(/^rec_/);
    await ride.store.getState().headHome();
    expect(plan).toHaveBeenCalledOnce();
    expect(ride.controller.snapshot()).toMatchObject({ activity: "guided", recordingId: id });
    ride.advance();
    await ride.store.getState().continueFreeRide();
    expect(ride.controller.snapshot()).toMatchObject({ activity: "free", recordingId: id });
    await ride.recording.discard(new Date(BASE + 90_000).toISOString());
    ride.store.getState().stop();
    ride.database.close();
  });
});


describe("Free Ride opt-out and summary finishing", () => {
  it("turns off recording without ending the ride or its suggestions, and can start again", async () => {
    const ride = await makeRide({ suggestions: "on", record: true });
    const sessionId = ride.controller.snapshot()?.sessionId;
    const previousId = ride.controller.snapshot()?.recordingId;
    expect(previousId).toMatch(/^rec_/);
    await ride.store.getState().stopRecording();
    expect(ride.controller.snapshot()).toMatchObject({ sessionId, activity: "free", suggestions: "on", recordingId: null });
    expect(ride.recording.snapshot()).toBeNull();
    ride.advance();
    await ride.store.getState().startRecording(RIDE_ID, 0);
    expect(ride.controller.snapshot()?.recordingId).toMatch(/^rec_/);
    expect(ride.controller.snapshot()?.recordingId).not.toBe(previousId);
    await ride.recording.discard(new Date(BASE + 90_000).toISOString());
    ride.store.getState().stop();
    ride.database.close();
  });

  it("keeps an unrecorded ride recoverable when summary saving fails, and retries before completing", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("full")).mockResolvedValue(RIDE_ID);
    const ride = await makeRide({ suggestions: "off", saveFreeRideSummary: save });
    await ride.store.getState().finish();
    expect(ride.controller.snapshot()?.activity).toBe("free");
    expect(ride.pointer.read().status).toBe("found");
    expect(ride.store.getState().savedSummaryRideId).toBeNull();
    ride.advance();
    await ride.store.getState().finish();
    expect(save).toHaveBeenCalledTimes(2);
    expect(ride.controller.snapshot()?.activity).toBe("completed");
    expect(ride.store.getState().savedSummaryRideId).toBe(RIDE_ID);
    expect(ride.pointer.read().status).toBe("absent");
    ride.store.getState().stop();
    ride.database.close();
  });

  it("finishes without saving when explicitly requested", async () => {
    const save = vi.fn();
    const ride = await makeRide({ suggestions: "off", saveFreeRideSummary: save });
    await ride.store.getState().finish(false);
    expect(save).not.toHaveBeenCalled();
    expect(ride.controller.snapshot()?.activity).toBe("completed");
    ride.store.getState().stop();
    ride.database.close();
  });

  it("offers and accepts a loop while recording, retaining the trace and accepted line through Free Ride", async () => {
    const plan = vi.fn(async () => ({ status: "planned" as const, route: { planningGeneration: 44, routeId: asRouteCandidateId("route_record_loop") }, routeGeometryRef: "geo_record_loop" as GeometryRef, durationSeconds: 2700, distanceMeters: 40_000 }));
    const save = vi.fn(async () => RIDE_ID);
    const ride = await makeRide({ suggestions: "on", record: true, rideOffers: true, returnPlanner: { plan }, saveFreeRideSummary: save });
    const recordingId = ride.controller.snapshot()?.recordingId;
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer).not.toBeNull());
    await ride.store.getState().acceptRideOffer();
    expect(ride.controller.snapshot()).toMatchObject({ activity: "guided", recordingId });
    ride.advance();
    await ride.store.getState().continueFreeRide();
    await ride.store.getState().stopRecording();
    await ride.store.getState().finish();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ acceptedGeometryRefs: ["geo_record_loop"] }));
    ride.store.getState().stop();
    ride.database.close();
  });
});


it("retries failed opt-out cleanup before permitting another recording or finish", async () => {
  const ride = await makeRide({ suggestions: "on", record: true });
  const remove = vi.spyOn(ride.recordings, "delete").mockResolvedValueOnce({ ok: false, reason: "write-failed" });
  await ride.store.getState().stopRecording();
  expect(ride.store.getState().recordingCleanupPending).toBe(true);
  await ride.store.getState().startRecording(RIDE_ID, 0);
  await ride.store.getState().finish();
  await ride.store.getState().discard();
  expect(ride.controller.snapshot()?.activity).toBe("free");
  expect(ride.recording.snapshot()).not.toBeNull();
  ride.advance();
  await ride.store.getState().stopRecording();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(ride.store.getState().recordingCleanupPending).toBe(false);
  expect(ride.recording.snapshot()).toBeNull();
  ride.store.getState().stop();
  ride.database.close();
});


it("adopts recording telemetry only once when the opt-out toggle is double tapped", async () => {
  const telemetry = createFreeRideTelemetry();
  const adopt = vi.spyOn(telemetry, "adoptRecording");
  const ride = await makeRide({ suggestions: "on", record: true, freeRideTelemetry: telemetry });
  await Promise.all([ride.store.getState().stopRecording(), ride.store.getState().stopRecording()]);
  expect(adopt).toHaveBeenCalledOnce();
  ride.store.getState().stop();
  ride.database.close();
});

it("journals opt-out again after an initial write failure before deleting the trace", async () => {
  const journal = { failed: false };
  const ride = await makeRide({ suggestions: "on", record: true, failingJournal: journal });
  const sessionId = ride.controller.snapshot()!.sessionId;
  const recordingId = ride.controller.snapshot()!.recordingId!;
  journal.failed = true;
  await ride.store.getState().stopRecording();
  expect(ride.store.getState().recordingCleanupPending).toBe(true);
  expect(await ride.recordings.load(recordingId)).not.toBeNull();
  journal.failed = false;
  ride.advance();
  await ride.store.getState().stopRecording();
  expect(ride.store.getState().recordingCleanupPending).toBe(false);
  const restored = createRideSessionController({ repository: createRideSessionRepository({ database: ride.database }), now: () => new Date(BASE + 90_000).toISOString() });
  await restored.resume(sessionId);
  expect(restored.snapshot()?.recordingId).toBeNull();
  expect(await ride.recordings.load(recordingId)).toBeNull();
  ride.store.getState().stop();
  ride.database.close();
});


it("persists an accepted preview line that arrived without a geometry reference", async () => {
  const saveLine = vi.fn(async () => "geo_preserved_preview" as GeometryRef);
  const save = vi.fn(async () => RIDE_ID);
  const ride = await makeRide({ suggestions: "on", saveSuggestionLine: saveLine, saveFreeRideSummary: save });
  ride.store.setState({ liveSuggestion: { id: "preview-only", label: "Oak Road", route: { planningGeneration: 50, routeId: asRouteCandidateId("route_preview_only") }, entry: LINE[0], distanceToDecisionMeters: 500, distanceMeters: 1000, headingDeltaDegrees: 0, requiresUTurn: false }, suggestionPreviewLine: LINE });
  await ride.store.getState().acceptLiveSuggestion();
  expect(saveLine).toHaveBeenCalledWith(LINE);
  expect(ride.controller.snapshot()?.activity).toBe("guided");
  ride.advance();
  await ride.store.getState().continueFreeRide();
  await ride.store.getState().finish();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ acceptedGeometryRefs: ["geo_preserved_preview"] }));
  ride.store.getState().stop();
  ride.database.close();
});


it("recovers pending opt-out trace cleanup after a reload", async () => {
  const ride = await makeRide({ suggestions: "on", record: true });
  const id = ride.controller.snapshot()!.recordingId!;
  vi.spyOn(ride.recordings, "delete").mockResolvedValueOnce({ ok: false, reason: "write-failed" });
  await ride.store.getState().stopRecording();
  expect(ride.pointer.read()).toMatchObject({ status: "found", pointer: { pendingRecordingDiscardId: id } });
  ride.store.getState().stop();
  const controller = createRideSessionController({ repository: createRideSessionRepository({ database: ride.database }), now: () => new Date(BASE + 90_000).toISOString() });
  const recording = createRideRecordingWorkflow({ session: controller, pointer: ride.pointer, recordings: ride.recordings, library: ride.library });
  const store = createRideFocusStore({ controller, recording, pointer: ride.pointer, environment, now: () => new Date(BASE + 90_000).toISOString(), setInterval: () => 1, clearInterval: () => undefined });
  await store.getState().start();
  expect(store.getState().recordingCleanupPending).toBe(true);
  expect(controller.snapshot()?.activity).toBe("paused");
  await store.getState().discard();
  expect(ride.pointer.read().status).toBe("found");
  await store.getState().stopRecording();
  expect(store.getState().recordingCleanupPending).toBe(false);
  expect(await ride.recordings.load(id)).toBeNull();
  const pointed = ride.pointer.read();
  expect(pointed.status === "found" && pointed.pointer.pendingRecordingDiscardId).toBeUndefined();
  store.getState().stop();
  ride.database.close();
});

describe("review findings: Finish and the journal", () => {
  it("hands over the fixes the engine already accepted before it seals the recording", async () => {
    const order: string[] = [];
    const engine = engineDouble();
    const drain = vi.fn(async () => { order.push("drain"); });
    const ride = await makeRide({
      suggestions: "on",
      record: true,
      createNavigationEngine: () => ({ ...engine.engine, drainRecording: drain, endRecordingDrain: () => { order.push("reopen"); } }),
    });
    const finish = ride.recording.finish.bind(ride.recording);
    vi.spyOn(ride.recording, "finish").mockImplementation(async (at) => { order.push("seal"); return finish(at); });
    ride.advance();

    await ride.store.getState().finish();

    expect(order.slice(0, 2)).toEqual(["drain", "seal"]);
    ride.store.getState().stop();
    ride.database.close();
  });

  it("times out a stuck Finish once and reopens the recording without sealing", async () => {
    const engine = engineDouble();
    const drain = vi.fn(() => new Promise<void>(() => undefined));
    const reopen = vi.fn();
    const ride = await makeRide({
      suggestions: "off",
      record: true,
      createNavigationEngine: () => ({ ...engine.engine, drainRecording: drain, endRecordingDrain: reopen }),
    });
    const seal = vi.spyOn(ride.recording, "finish");
    vi.useFakeTimers();
    try {
      const finishing = ride.store.getState().finish();
      void ride.store.getState().finish();
      expect(drain).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10_000);
      await finishing;
      expect(seal).not.toHaveBeenCalled();
      expect(reopen).toHaveBeenCalledExactlyOnceWith(true);
      expect(ride.store.getState().lastError).toMatch(/try again/i);
    } finally {
      vi.useRealTimers();
      ride.store.getState().stop();
      ride.database.close();
    }
  });

  it("keeps waiting, and says so, while queued fixes are still being stored", async () => {
    // A whole ride on a busy phone: the queue needed longer than five seconds.
    const engine = engineDouble();
    let drained: () => void = () => undefined;
    const ride = await makeRide({
      suggestions: "off",
      record: true,
      createNavigationEngine: () => ({ ...engine.engine, drainRecording: () => new Promise<void>((resolve) => { drained = resolve; }), endRecordingDrain: vi.fn() }),
    });
    const real = ride.recording.snapshot.bind(ride.recording);
    let stored = 100;
    vi.spyOn(ride.recording, "snapshot").mockImplementation(() => {
      const now = real();
      return now === null ? null : { ...now, summary: { ...now.summary, pointCount: stored } };
    });
    const seal = vi.spyOn(ride.recording, "finish").mockResolvedValue({ outcome: "failed", message: "sealed in this test" });
    vi.useFakeTimers();
    try {
      const finishing = ride.store.getState().finish();
      for (let second = 0; second < 20; second += 1) {
        stored += 10;
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(ride.store.getState().statusMessage).toBe("Saving your ride…");
      expect(seal).not.toHaveBeenCalled();
      drained();
      await finishing;
      expect(seal).toHaveBeenCalledTimes(1);
      expect(ride.store.getState().statusMessage).not.toBe("Saving your ride…");
    } finally {
      vi.useRealTimers();
      ride.store.getState().stop();
      ride.database.close();
    }
  });

  it("reopens a recording if saving throws before it is sealed", async () => {
    const engine = engineDouble();
    const reopen = vi.fn();
    const ride = await makeRide({
      suggestions: "off",
      record: true,
      createNavigationEngine: () => ({ ...engine.engine, drainRecording: async () => undefined, endRecordingDrain: reopen }),
    });
    vi.spyOn(ride.recording, "finish").mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(ride.store.getState().finish()).resolves.toBeUndefined();
    expect(reopen).toHaveBeenCalledExactlyOnceWith(true);
    expect(ride.store.getState().lastError).toMatch(/try again/i);
    ride.store.getState().stop();
    ride.database.close();
  });

  it("shows journal health independently of the recording status", async () => {
    const journal = { failed: false };
    const ride = await makeRide({ suggestions: "off", record: true, failingJournal: journal });
    await ride.store.getState().stopRecording();
    const recordingMessage = ride.store.getState().statusMessage;
    expect(recordingMessage).toMatch(/recording is off/i);

    journal.failed = true;
    await ride.moveTo({ lon: -77.199, lat: 40.101 });
    ride.tick();
    expect(ride.store.getState().statusMessage).toBe(recordingMessage);
    expect(ride.store.getState()).toMatchObject({ journalWriteFailed: true });

    journal.failed = false;
    await ride.moveTo({ lon: -77.1989, lat: 40.1011 });
    ride.tick();
    expect(ride.store.getState()).toMatchObject({ journalWriteFailed: false, statusMessage: recordingMessage });
    await ride.store.getState().pause();
    expect(ride.store.getState()).toMatchObject({ journalWriteFailed: false });

    ride.store.getState().stop();
    ride.database.close();
  });
});

describe("Free Ride: the way home and the good roads", () => {
  it("keeps the way home on the glass, measured again only once they are further on", async () => {
    let minutes = 24;
    const estimateWayHome = vi.fn(async () => ({ durationSeconds: minutes * 60, distanceMeters: 30_000 }));
    const ride = await makeRide({ suggestions: "off", readSavedHome: () => SAVED_HOME, estimateWayHome });
    ride.tick();
    await vi.waitFor(() => expect(ride.store.getState().wayHome).toEqual({ durationSeconds: 1_440, distanceMeters: 30_000, savedHome: true }));

    minutes = 31;
    await ride.moveTo({ lon: -77.199, lat: 40.1 });
    ride.tick();
    expect(estimateWayHome).toHaveBeenCalledTimes(1);

    ride.advance(180_000);
    await ride.moveTo({ lon: -77.15, lat: 40.1 });
    ride.tick();
    await vi.waitFor(() => expect(ride.store.getState().wayHome?.durationSeconds).toBe(1_860));
    ride.store.getState().stop();
    ride.database.close();
  });

  it("shows no way home rather than an old one when it can't be measured", async () => {
    let fails = false;
    const ride = await makeRide({
      suggestions: "off",
      readSavedHome: () => SAVED_HOME,
      estimateWayHome: async () => {
        if (fails) throw new Error("router down");
        return { durationSeconds: 1_440, distanceMeters: 30_000 };
      },
    });
    ride.tick();
    await vi.waitFor(() => expect(ride.store.getState().wayHome).not.toBeNull());
    fails = true;
    ride.advance(180_000);
    await ride.moveTo({ lon: -77.15, lat: 40.1 });
    ride.tick();
    await vi.waitFor(() => expect(ride.store.getState().wayHome).toBeNull());
    ride.store.getState().stop();
    ride.database.close();
  });

  it("rides a tapped road by way of its near end, then hands back to Free Ride", async () => {
    const plan = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 14, routeId: asRouteCandidateId("route_tapped_road") },
      routeGeometryRef: "geo_tapped_road" as GeometryRef,
      durationSeconds: 600,
      distanceMeters: 9_000,
    }));
    const ride = await makeRide({ suggestions: "on", returnPlanner: { plan } });
    const entry = { lon: -77.195, lat: 40.105 };
    const exit = { lon: -77.19, lat: 40.11 };

    await ride.store.getState().rideRoad(entry, exit, "Geigel Hill Road");

    expect(plan).toHaveBeenCalledWith(expect.objectContaining({
      target: { kind: "chosen-destination", coordinate: exit, label: "Geigel Hill Road" },
      via: expect.objectContaining({ coordinate: entry }),
    }));
    expect(ride.controller.snapshot()).toMatchObject({ activity: "guided" });
    ride.tick();
    await ride.moveTo(exit);
    ride.tick();
    await vi.waitFor(() => expect(ride.controller.snapshot()).toMatchObject({ activity: "free" }));
    ride.store.getState().stop();
    ride.database.close();
  });

  it("clears an offer nobody asked for once the rider sets off without it", async () => {
    const plan = vi.fn(async () => ({
      status: "planned" as const,
      route: { planningGeneration: 15, routeId: asRouteCandidateId("route_at_the_kerb") },
      routeGeometryRef: "geo_at_the_kerb" as GeometryRef,
      durationSeconds: 2_700,
      distanceMeters: 36_000,
    }));
    const ride = await makeRide({ suggestions: "on", rideOffers: true, returnPlanner: { plan } });
    await ride.settleOfferAttention();
    await vi.waitFor(() => expect(ride.store.getState().rideOffer).not.toBeNull());

    await ride.moveTo({ lon: -77.1995, lat: 40.1005 }, 40, 12);
    ride.tick();

    expect(ride.store.getState().rideOffer).toBeNull();
    expect(ride.controller.snapshot()).toMatchObject({ activity: "free", plan: { route: null } });
    ride.store.getState().stop();
    ride.database.close();
  });
});
