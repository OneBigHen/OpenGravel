import { asRecordingId } from "@/domain/recording/ids";
import { createRideRecordingWorkflow } from "@/application/ride-session/recording-workflow";
/**
 * The Active Ride handoff (04-PLANNER-AND-WORKSPACE-UX §28;
 * 08-RIDE-NAVIGATION-AND-FREE-RIDE §1, §13; 17-IMPLEMENTATION-PLAN Task 8.5).
 *
 * Two halves, both asserted here:
 *
 * - the **pure decision** (`buildRideHandoff`): a ride starts only with a chosen
 *   route whose line resolved, and every refusal is a code plus the instruction
 *   that fixes it;
 * - the **handoff itself** (`startRideFromHandoff`): the session event is
 *   journaled before the bootstrap pointer is written, a session for the same
 *   ride is *resumed* rather than duplicated (8 §1), and a rejected start writes
 *   no pointer at all.
 */

import { describe, expect, it, vi } from "vitest";

import {
  buildRideHandoff,
  prepareRecordingFromPlanner,
  startFreeRideFromPlanner,
  startRideFromHandoff,
} from "@/application/ride-session/ride-focus-handoff";
import type { RideFocusPointerPort } from "@/application/persistence/ride-focus-pointer";
import type { RideSessionRepositoryPort } from "@/application/persistence/ride-session-repository";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import { createRideDocument } from "@/domain/ride/create";
import { newPointId, newStopId, newRideId, newSketchId, type GeometryRef, type RideId } from "@/domain/ride/ids";
import type { RideDocument } from "@/domain/ride/types";
import type { RouteBundle, RouteCandidate } from "@/domain/route/types";
import { asRouteCandidateId } from "@/domain/route/ids";
import { newRideSessionId } from "@/domain/ride-session/ids";

const NOW = "2026-09-21T14:00:00.000Z";
const RIDE_ID: RideId = newRideId();
const ROUTE_ID = asRouteCandidateId("route_best");
const GEOMETRY_REF = "geo_ride_line" as GeometryRef;

/** A ride with a start, a destination and one pending stop. */
function document(overrides: Partial<RideDocument> = {}): RideDocument {
  const base = createRideDocument({ rideId: RIDE_ID, now: NOW });
  return {
    ...base,
    revision: 7,
    intent: {
      ...base.intent,
      start: {
        id: newPointId(),
        kind: "start",
        coordinate: { lon: -75.44, lat: 40.13 },
        provenance: { type: "map", selectedAt: NOW },
      },
      finish: {
        id: newPointId(),
        kind: "finish",
        coordinate: { lon: -75.4, lat: 40.1 },
        provenance: { type: "map", selectedAt: NOW },
      },
      stops: [
        {
          id: newStopId(),
          kind: "stop",
          coordinate: { lon: -75.42, lat: 40.12 },
          provenance: { type: "map", selectedAt: NOW },
        },
      ],
    },
    ...overrides,
  };
}

function candidate(id = ROUTE_ID): RouteCandidate {
  return {
    id,
    provider: { providerId: "fixture", profile: "motorcycle" },
    geometryRef: GEOMETRY_REF,
    distanceMeters: 4_800,
    durationSeconds: 600,
    eligibility: { eligible: true, reasons: [] },
    evidence: {},
    score: { total: 0.5, components: {} },
    warnings: [],
    fingerprint: "fixture",
  } as unknown as RouteCandidate;
}

function bundle(overrides: Partial<RouteBundle> = {}): RouteBundle {
  return {
    rideId: RIDE_ID,
    rideRevision: 7,
    planningGeneration: 3,
    policyVersion: "VNEXT_STUB_0",
    graphVersion: "unknown",
    evidenceVersion: "unknown",
    candidates: [candidate()],
    selectedRouteId: ROUTE_ID,
    selectionSource: "rider",
    roles: {} as RouteBundle["roles"],
    createdAt: NOW,
    ...overrides,
  };
}

function pointer(): RideFocusPointerPort & {
  readonly writes: readonly unknown[];
  readonly cleared: number;
} {
  const writes: unknown[] = [];
  let cleared = 0;
  return {
    get writes() {
      return writes;
    },
    get cleared() {
      return cleared;
    },
    read: () => ({ status: "absent" }),
    write: (value) => {
      writes.push(value);
    },
    clear: () => {
      cleared += 1;
    },
  };
}

describe("buildRideHandoff", () => {
  it("binds the ride's own revision, generation and selected route", () => {
    const guidance = [
      {
        text: "Turn left onto Ridge Pike",
        distanceMeters: 420,
        durationSeconds: 62,
        type: "turn",
        maneuver: "left" as const,
        roadName: "Ridge Pike",
        geometryIndex: 2,
      },
    ];
    const outcome = buildRideHandoff({
      document: document(),
      bundle: bundle(),
      selectedCandidate: { ...candidate(), instructions: guidance },
      hasRouteLine: true,
    });

    expect(outcome.outcome).toBe("ready");
    if (outcome.outcome !== "ready") return;
    expect(outcome.request.rideId).toBe(RIDE_ID);
    expect(outcome.request.rideRevision).toBe(7);
    expect(outcome.request.route).toEqual({ planningGeneration: 3, routeId: ROUTE_ID });
    expect(outcome.request.routeGeometryRef).toBe(GEOMETRY_REF);
    expect(outcome.request.itinerary).toHaveLength(1);
    expect(outcome.request.instructions).toEqual(guidance);
  });

  it("accepts resolved sketch endpoints without asking for an already-visible start", () => {
    const ride = document();
    const input = {
      document: {
        ...ride,
        intent: {
          ...ride.intent,
          start: null,
          finish: null,
          stops: [],
          sketch: {
            id: newSketchId(),
            rawStrokeRefs: [GEOMETRY_REF],
            corridorRef: GEOMETRY_REF,
            topologyHints: [],
            endpointPolicy: "derive" as const,
          },
        },
      },
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
      sketchDerivedEndpoints: { start: { lon: -75.44, lat: 40.13 }, finish: { lon: -75.4, lat: 40.1 } },
    };
    expect(buildRideHandoff(input).outcome).toBe("ready");
    expect(buildRideHandoff({ ...input, sketchDerivedEndpoints: null })).toMatchObject({ code: "no-start" });
    expect(buildRideHandoff({ ...input, sketchPreview: true })).toMatchObject({ code: "sketch-preview" });
  });

  it("carries what the rider picked, so the finished ride has a name", () => {
    const base = document();
    const finish = { ...base.intent.finish!, label: "Doylestown, PA" };
    const ready = buildRideHandoff({ document: { ...base, title: null, intent: { ...base.intent, finish } }, bundle: bundle(), selectedCandidate: candidate(), hasRouteLine: true });
    expect(ready).toMatchObject({ outcome: "ready", request: { plannedName: { title: null, finish: { label: "Doylestown, PA", coordinate: finish.coordinate } } } });
    const looped = buildRideHandoff({ document: { ...base, title: null, intent: { ...base.intent, shape: "loop", finish } }, bundle: bundle(), selectedCandidate: candidate(), hasRouteLine: true });
    expect(looped.outcome === "ready" ? looped.request.plannedName : "refused").toBeUndefined();
  });

  it("carries the engine's surface runs, in metres, for the ride's surface line (N2)", () => {
    const withSurface: RouteCandidate = {
      ...candidate(),
      evidence: {
        surfaceMix: {
          value: {
            surface: "paved",
            pavedMeters: 1_000,
            inferredPavedMeters: 0,
            gravelMeters: 2_000,
            dirtMeters: 0,
            unknownMeters: 0,
            unit: 0.5,
            unpavedShare: 2_000 / 3_000,
            runs: [
              [1_000, "paved"],
              [2_000, "gravel"],
            ],
          },
          status: "estimated",
          confidence: 0.8,
          provenance: [],
        },
      },
    };

    const ready = buildRideHandoff({
      document: document(),
      bundle: bundle(),
      selectedCandidate: withSurface,
      hasRouteLine: true,
    });
    expect(ready.outcome).toBe("ready");
    if (ready.outcome !== "ready") return;
    expect(ready.request.surfaceRuns).toEqual([
      { from: 0, to: 1_000, kind: "paved" },
      { from: 1_000, to: 3_000, kind: "gravel" },
    ]);

    // No measured runs (a reroute, a GPX track, an older answer) is no line.
    const without = buildRideHandoff({
      document: document(),
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
    });
    expect(without.outcome).toBe("ready");
    if (without.outcome !== "ready") return;
    expect(without.request.surfaceRuns).toBeUndefined();
  });

  it("refuses without a plan, a start, a destination, a selection or a line", () => {
    const base = {
      document: document(),
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
    };

    expect(buildRideHandoff({ ...base, bundle: null }).outcome).toBe("refused");
    expect(buildRideHandoff({ ...base, bundle: null })).toMatchObject({ code: "no-plan" });
    expect(
      buildRideHandoff({
        ...base,
        document: { ...document(), intent: { ...document().intent, start: null } },
      }),
    ).toMatchObject({ code: "no-start" });
    expect(
      buildRideHandoff({ ...base, selectedCandidate: null }),
    ).toMatchObject({ code: "no-selection" });
    expect(buildRideHandoff({ ...base, hasRouteLine: false })).toMatchObject({
      code: "no-line",
    });
  });

  it("refuses a snap-as-you-go preview: the ride does not hold that drawing yet (OGV-D-285)", () => {
    const refused = buildRideHandoff({
      document: document(),
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
      sketchPreview: true,
    });
    expect(refused).toMatchObject({ outcome: "refused", code: "sketch-preview" });
    expect(
      buildRideHandoff({
        document: document(),
        bundle: bundle(),
        selectedCandidate: candidate(),
        hasRouteLine: true,
        sketchPreview: false,
      }).outcome,
    ).toBe("ready");
  });

  it("refuses a ride with neither a destination nor a stop", () => {
    const base = createRideDocument({ rideId: RIDE_ID, now: NOW });
    const outcome = buildRideHandoff({
      document: {
        ...base,
        intent: {
          ...base.intent,
          start: {
            id: newPointId(),
            kind: "start",
            coordinate: { lon: -75.44, lat: 40.13 },
            provenance: { type: "map", selectedAt: NOW },
          },
        },
      },
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
    });

    expect(outcome).toMatchObject({ outcome: "refused", code: "no-destination" });
  });

  it("starts a planned loop, which ends where it started and needs no finish", () => {
    const base = createRideDocument({ rideId: RIDE_ID, now: NOW });
    const outcome = buildRideHandoff({
      document: {
        ...base,
        intent: {
          ...base.intent,
          shape: "loop",
          start: {
            id: newPointId(),
            kind: "start",
            coordinate: { lon: -75.44, lat: 40.13 },
            provenance: { type: "map", selectedAt: NOW },
          },
        },
      },
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
    });

    expect(outcome).toMatchObject({ outcome: "ready", request: { itinerary: [] } });
  });
});

/** A journal that only records what was written, for ordering assertions. */
function journalSpy(log: string[]): RideSessionRepositoryPort {
  return {
    appendEvents: async () => {
      log.push("journal");
      return { ok: true };
    },
    checkpoint: async () => {
      log.push("checkpoint");
      return { ok: true };
    },
    loadSession: async () => null,
    listSessions: async () => [],
    deleteSession: async () => undefined,
  };
}

describe("startRideFromHandoff", () => {
  it("starts a route-free session and stores an empty-line pointer", async () => {
    const order: string[] = [];
    const controller = createRideSessionController({ repository: journalSpy(order), now: () => NOW });
    const port = pointer();
    const ride = document();
    const saveRide = vi.fn(async () => { order.push("ride"); return { ok: true as const }; });

    const outcome = await startFreeRideFromPlanner({
      controller,
      pointer: port,
      document: ride,
      rides: { saveRide } as never,
      writerToken: "free-ride-test-writer",
      now: NOW,
      recording: createRideRecordingWorkflow({
        session: controller, pointer: port,
        recordings: { load: async (recordingId: string) => ({ recordingId, status: "open", lastBatchSeq: 0, pointCount: 0, summary: null }), create: async () => { order.push("recording"); return { ok: true }; }, delete: async () => ({ ok: true }) } as never,
        library: {} as never,
      }),
    });

    expect(outcome.outcome).toBe("started");
    expect(order.slice(0, 2)).toEqual(["ride", "recording"]);
    expect(controller.snapshot()?.recordingId).toMatch(/^rec_/);
    expect(saveRide).toHaveBeenCalledWith(ride, { writerToken: "free-ride-test-writer", baseRevision: 7 });
    expect(controller.snapshot()).toMatchObject({
      activity: "free",
      suggestions: "on",
      plan: { rideId: RIDE_ID, rideRevision: 7, route: null },
    });
    expect(port.writes).toContainEqual({
      sessionId: outcome.sessionId,
      rideId: RIDE_ID,
      routeGeometryRef: null,
      updatedAt: NOW,
    });
  });

  it("ends a ride left open (not recording) and starts Free Ride anyway", async () => {
    const controller = createRideSessionController({ repository: journalSpy([]), now: () => NOW });
    await controller.start({ activity: "free", rideId: RIDE_ID, rideRevision: 7, itinerary: [], at: NOW });
    const leftoverSessionId = controller.snapshot()!.sessionId;
    const dispatch = vi.spyOn(controller, "dispatch");
    const base = pointer();
    let found = true;
    const port = {
      ...base,
      get writes() { return base.writes; },
      get cleared() { return base.cleared; },
      read: () => (found
        ? { status: "found" as const, pointer: { version: 1, sessionId: leftoverSessionId, rideId: RIDE_ID, routeGeometryRef: null, updatedAt: NOW } }
        : { status: "absent" as const }),
      clear: () => { found = false; base.clear(); },
    } as unknown as ReturnType<typeof pointer>;

    const outcome = await startFreeRideFromPlanner({
      controller,
      pointer: port,
      document: document(),
      rides: { saveRide: vi.fn(async () => ({ ok: true as const })) } as never,
      writerToken: "free-ride-test-writer",
      now: NOW,
      recording: createRideRecordingWorkflow({
        session: controller, pointer: port,
        recordings: { load: async (recordingId: string) => ({ recordingId, status: "open", lastBatchSeq: 0, pointCount: 0, summary: null }), create: async () => ({ ok: true }), delete: async () => ({ ok: true }) } as never,
        library: {} as never,
      }),
    });

    expect(outcome.outcome).toBe("started");
    expect(port.cleared).toBe(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "session.abandoned" }));
    expect(controller.snapshot()).toMatchObject({ activity: "free", suggestions: "on" });
    expect(controller.snapshot()?.recordingId).toMatch(/^rec_/);
    expect(controller.snapshot()?.sessionId).not.toBe(leftoverSessionId);
  });

  it.each(["free", "guided"] as const)("opens an existing recording %s ride before starting a new one", async (activity) => {
    const controller = createRideSessionController({ repository: journalSpy([]), now: () => NOW });
    await controller.start({ activity, rideId: RIDE_ID, rideRevision: 7, itinerary: [],
      route: activity === "guided" ? { planningGeneration: 3, routeId: ROUTE_ID } : null,
      recordingId: asRecordingId("rec_existing"), at: NOW });
    const existing = controller.snapshot()!;
    const base = pointer();
    const port = { ...base, read: () => ({ status: "found" as const, pointer: {
      version: 1 as const, sessionId: existing.sessionId, rideId: RIDE_ID,
      routeGeometryRef: null, updatedAt: NOW,
    } }) };
    const saveRide = vi.fn();
    const start = vi.fn();
    const outcome = await startFreeRideFromPlanner({ controller, pointer: port, document: document(),
      rides: { saveRide } as never, recording: { start } as never, writerToken: "new", now: NOW });
    expect(outcome).toMatchObject({ outcome: "rejected", sessionId: existing.sessionId });
    expect(controller.snapshot()).toMatchObject({ sessionId: existing.sessionId, recordingId: existing.recordingId, activity });
    expect(base.cleared).toBe(0);
    expect(base.writes).toEqual([]);
    expect(saveRide).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("does not start or publish a session when the RideDocument cannot be persisted", async () => {
    const controller = createRideSessionController({ now: () => NOW });
    const port = pointer();
    const outcome = await startFreeRideFromPlanner({
      controller,
      pointer: port,
      document: document(),
      rides: { saveRide: vi.fn(async () => ({ ok: false as const, reason: "write-failed" as const, error: new Error("storage down") })) } as never,
      writerToken: "free-ride-test-writer",
      now: NOW,
    });
    expect(outcome).toMatchObject({ outcome: "rejected", message: "The ride could not be saved, so Free Ride was not started." });
    expect(controller.snapshot()).toBeNull();
    expect(port.writes).toEqual([]);
  });

  it("does not start or publish Free Ride when default recording creation fails", async () => {
    const controller = createRideSessionController({ repository: journalSpy([]), now: () => NOW });
    const port = pointer();
    const outcome = await startFreeRideFromPlanner({
      controller, pointer: port, document: document(),
      rides: { saveRide: async () => ({ ok: true }) } as never,
      writerToken: "free-ride-test-writer", now: NOW,
      recording: createRideRecordingWorkflow({
        session: controller, pointer: port,
        recordings: { create: async () => ({ ok: false, reason: "quota" }) } as never,
        library: {} as never,
      }),
    });
    expect(outcome.outcome).toBe("rejected");
    expect(controller.snapshot()).toBeNull();
    expect(port.writes).toEqual([]);
  });

  it("supports an explicit recording opt-out while keeping suggestions on", async () => {
    const controller = createRideSessionController({ repository: journalSpy([]), now: () => NOW });
    const port = pointer();
    const outcome = await startFreeRideFromPlanner({
      controller, pointer: port, document: document(),
      rides: { saveRide: async () => ({ ok: true }) } as never,
      writerToken: "free-ride-test-writer", now: NOW, record: false,
    });
    expect(outcome.outcome).toBe("started");
    expect(controller.snapshot()).toMatchObject({ activity: "free", suggestions: "on", recordingId: null });
  });

  const request = (() => {
    const outcome = buildRideHandoff({
      document: document(),
      bundle: bundle(),
      selectedCandidate: candidate(),
      hasRouteLine: true,
    });
    if (outcome.outcome !== "ready") throw new Error("fixture handoff was refused");
    return outcome.request;
  })();

  it("journals the session before it writes the pointer", async () => {
    const order: string[] = [];
    const controller = createRideSessionController({
      now: () => NOW,
      repository: journalSpy(order),
    });
    const port = pointer();

    const outcome = await startRideFromHandoff({
      controller,
      pointer: {
        ...port,
        write: (value): void => {
          order.push("pointer");
          port.write(value);
        },
      },
      request,
      now: NOW,
    });

    expect(outcome.outcome).toBe("started");
    // 8 §13: the event is the durable record, so a crash between the two writes
    // leaves a session the rider can find — never a pointer to nothing.
    expect(order).toEqual(["journal", "checkpoint", "pointer"]);
    // The event reached the state machine, so the session is real rather than a
    // pointer to nothing.
    expect(controller.snapshot()?.activity).toBe("guided");
    expect(controller.snapshot()?.plan.route).toEqual({
      planningGeneration: 3,
      routeId: ROUTE_ID,
    });
    expect(controller.snapshot()?.remainingStopIds).toHaveLength(1);
    expect(port.writes).toHaveLength(1);
    expect(port.writes[0]).toMatchObject({
      sessionId: outcome.sessionId,
      rideId: RIDE_ID,
      routeGeometryRef: GEOMETRY_REF,
    });
  });

  it("writes the surface runs to the pointer, on start and on resume (N2)", async () => {
    const surfaceRuns = [
      { from: 0, to: 1_000, kind: "paved" as const },
      { from: 1_000, to: 3_000, kind: "gravel" as const },
    ];
    const controller = createRideSessionController({ now: () => NOW });

    const started = pointer();
    const first = await startRideFromHandoff({
      controller,
      pointer: started,
      request: { ...request, surfaceRuns },
      now: NOW,
    });
    expect(started.writes[0]).toMatchObject({ surfaceRuns });

    const resumed = pointer();
    const resumedId = first.sessionId!;
    await startRideFromHandoff({
      controller,
      pointer: resumed,
      request: { ...request, surfaceRuns },
      now: NOW,
      existingSessionId: resumedId,
    });
    expect(resumed.writes[0]).toMatchObject({ sessionId: resumedId, surfaceRuns });
  });

  it("resumes an existing session for the same ride instead of starting a second one", async () => {
    const controller = createRideSessionController({ now: () => NOW });
    const port = pointer();
    const running = await startRideFromHandoff({ controller, pointer: pointer(), request, now: NOW });
    const start = vi.spyOn(controller, "start");
    const existing = running.sessionId!;

    const outcome = await startRideFromHandoff({
      controller,
      pointer: port,
      request,
      now: NOW,
      existingSessionId: existing,
    });

    expect(outcome).toMatchObject({ outcome: "resumed", sessionId: existing });
    expect(start).not.toHaveBeenCalled();
    expect(port.writes[0]).toMatchObject({ sessionId: existing });
  });

  it.each([["still moving", false], ["paused", true]])("Resume takes the ride as it was edited on the planner, with the session %s", async (_how, paused) => {
    // Before: the open ride kept the old version, so it never rerouted again,
    // and "A newer version is ready: Switch" switched nothing.
    const controller = createRideSessionController({ now: () => NOW });
    const { sessionId } = await startRideFromHandoff({ controller, pointer: pointer(), request, now: NOW });
    // Reopening pauses the ride a moment after Start was pressed.
    if (paused) await controller.dispatch({ type: "session.paused", at: new Date(Date.parse(NOW) + 40).toISOString(), reason: "rider" });
    const edited = { ...request, rideRevision: request.rideRevision + 2, routeGeometryRef: `${String(GEOMETRY_REF)}-edited` as typeof GEOMETRY_REF, itinerary: [],
      route: { ...request.route, planningGeneration: request.route.planningGeneration + 1 } };
    const port = pointer();

    const outcome = await startRideFromHandoff({ controller, pointer: port, request: edited, now: NOW, existingSessionId: sessionId });

    expect(outcome).toMatchObject({ outcome: "resumed", sessionId });
    expect(controller.snapshot()).toMatchObject({ sessionId, plan: { rideRevision: edited.rideRevision, route: edited.route }, remainingStopIds: [] });
    expect(controller.routePresentation()).toMatchObject({ routeGeometryRef: edited.routeGeometryRef });
    expect(port.writes.at(-1)).toMatchObject({ sessionId, routeGeometryRef: edited.routeGeometryRef });
  });

  it("still goes back to the ride, as it was, when the edit cannot be taken", async () => {
    const controller = createRideSessionController({ now: () => NOW });
    const { sessionId } = await startRideFromHandoff({ controller, pointer: pointer(), request, now: NOW });
    const port = pointer();
    const outcome = await startRideFromHandoff({ controller, pointer: port, now: NOW, existingSessionId: sessionId,
      request: { ...request, rideRevision: request.rideRevision + 1, route: { ...request.route, planningGeneration: -1 } } });
    expect(outcome).toMatchObject({ outcome: "resumed", sessionId });
    expect(controller.snapshot()?.plan.rideRevision).toBe(request.rideRevision);
    expect(port.writes).toHaveLength(0);
  });

  it("Resume of an unchanged ride never replaces the route it is on now", async () => {
    const controller = createRideSessionController({ now: () => NOW });
    const { sessionId } = await startRideFromHandoff({ controller, pointer: pointer(), request, now: NOW });
    const dispatch = vi.spyOn(controller, "dispatch");
    await startRideFromHandoff({ controller, pointer: pointer(), request, now: NOW, existingSessionId: sessionId });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("starts afresh when the app reopens and the session the pointer names is gone", async () => {
    // QA 2026-12-16: close the app mid-ride, reopen, press Start: the pointer
    // still named the old session, this page had never loaded it, and Start
    // said "recording could not start. Check device storage".
    const controller = createRideSessionController({ now: () => NOW });
    const port = pointer();
    const stale = newRideSessionId();

    const outcome = await startRideFromHandoff({
      controller,
      pointer: port,
      request,
      now: NOW,
      existingSessionId: stale,
    });

    expect(outcome.outcome).toBe("started");
    expect(outcome.sessionId).not.toBe(stale);
    expect(port.writes.at(-1)).toMatchObject({ sessionId: outcome.sessionId });
  });

  it("starts afresh when the session the pointer names cannot be read at all", async () => {
    const controller = createRideSessionController({ now: () => NOW });
    vi.spyOn(controller, "resume").mockRejectedValue(new Error("storage unreadable"));
    const port = pointer();
    const stale = newRideSessionId();

    const outcome = await startRideFromHandoff({ controller, pointer: port, request, now: NOW, existingSessionId: stale });

    expect(outcome.outcome).toBe("started");
    expect(outcome.sessionId).not.toBe(stale);
  });

  it("returns the reducer's refusal and writes no pointer", async () => {
    const controller = createRideSessionController({ now: () => NOW });
    const port = pointer();
    // A session that is already running cannot be started twice.
    await controller.start({
      activity: "guided",
      rideId: RIDE_ID,
      rideRevision: 7,
      route: request.route,
      at: NOW,
    });

    const outcome = await startRideFromHandoff({ controller, pointer: port, request, now: NOW });

    expect(outcome.outcome).toBe("rejected");
    expect(outcome.message).not.toBeNull();
    expect(port.writes).toHaveLength(0);
  });
});

describe("prepareRecordingFromPlanner", () => {
  it("durably checkpoints the current RideDocument before the recording route opens", async () => {
    const ride = document();
    const saveRide = vi.fn(async () => ({ ok: true as const }));

    const outcome = await prepareRecordingFromPlanner({
      document: ride,
      rides: { saveRide } as never,
      writerToken: "recording-handoff-writer",
    });

    expect(outcome).toEqual({ outcome: "ready" });
    expect(saveRide).toHaveBeenCalledWith(ride, {
      writerToken: "recording-handoff-writer",
      baseRevision: ride.revision,
    });
  });

  it("refuses to open Ride Focus if the RideDocument checkpoint fails", async () => {
    const outcome = await prepareRecordingFromPlanner({
      document: document(),
      rides: {
        saveRide: vi.fn(async () => ({
          ok: false as const,
          reason: "write-failed" as const,
          error: new Error("storage down"),
        })),
      } as never,
      writerToken: "recording-handoff-writer",
    });

    expect(outcome).toMatchObject({
      outcome: "rejected",
      message: "The current ride could not be saved, so recording was not started.",
    });
  });
});
