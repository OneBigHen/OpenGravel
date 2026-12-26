import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRideNavigationEngine,
  type RideNavigationEngine,
  type ResolvedNavigationRoute,
} from "@/application/ride-session/navigation-engine";
import type {
  PositionSource,
  PositionSourceObserver,
} from "@/application/ride-session/position-pipeline";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import { buildRideFocusViewModel } from "@/application/ride-session/ride-focus-view-model";
import type { RideFocusEnvironmentSnapshot } from "@/application/ride-session/ports/ride-focus-environment";
import { modeChangedEvent } from "@/domain/ride-session/create";
import { asSessionInstructionId } from "@/domain/ride-session/ids";
import type { RouteManeuver } from "@/domain/ride-session/progress";
import { POSITION_STALE_AFTER_MS } from "@/domain/ride-session/navigation";
import { newRideId } from "@/domain/ride/ids";
import { asRouteCandidateId } from "@/domain/route/ids";

/**
 * Off the route, the ride card said "Waiting for a GPS fix…" and then the way
 * back, again and again, while a fresh fix arrived every 750 ms. The fix was
 * never old: the ride only applied a fix after the one before it had finished
 * *everything* (the spoken turn, the recording write), so a few slow steps
 * made the ride's position fall more than 20 s behind the real one.
 */

const METERS_PER_DEGREE_LON = 85_000;
const METERS_PER_DEGREE_LAT = 111_000;
const START_LON = -75.48;
const LAT = 40.14;
const FIX_EVERY_MS = 750;
const METERS_PER_FIX = 10;
/** A browser whose speech engine never says it has finished holds the cue for this long. */
const SLOW_SPEECH_MS = 10_000;
const ENVIRONMENT: RideFocusEnvironmentSnapshot = {
  locationPermission: "granted",
  wakeLock: "active",
  speech: "ready",
};

function lineOf(lengthMeters: number): readonly { lon: number; lat: number }[] {
  return Array.from({ length: Math.ceil(lengthMeters / 10) + 1 }, (_, index) => ({
    lon: START_LON + (index * 10) / METERS_PER_DEGREE_LON,
    lat: LAT,
  }));
}

/** A turn every 120 m, so a cue is always about to be spoken. */
function turnsEvery120(count: number): readonly RouteManeuver[] {
  return Array.from({ length: count }, (_, index) => ({
    instructionId: asSessionInstructionId(`instr_fresh_${index}`),
    kind: "turn" as const,
    maneuver: "left" as const,
    roadName: `Road ${index}`,
    targetStopId: null,
    atDistanceMeters: 300 + index * 120,
  }));
}

function recordingSource(): { readonly source: PositionSource; fix(eastMeters: number, northMeters: number): void } {
  let observer: PositionSourceObserver | null = null;
  return {
    source: {
      permission: async () => "granted",
      watch: (next) => {
        observer = next;
        return { stop: () => { observer = null; } };
      },
    },
    fix(eastMeters, northMeters) {
      observer?.position({
        coordinate: { lon: START_LON + eastMeters / METERS_PER_DEGREE_LON, lat: LAT + northMeters / METERS_PER_DEGREE_LAT },
        observedAt: new Date().toISOString(),
        accuracyMeters: 5,
        headingDegrees: 90,
        speedMps: 13,
      });
    },
  };
}

describe("a fresh fix is never called stale because earlier work is slow", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2026, 8, 21, 12, 0, 0) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function startRide(options: {
    readonly speakMs: number;
    readonly appendMs?: number;
    /** Whether the ride has a journal at all (its writes are slowed with `slowJournal`). */
    readonly journal?: boolean;
    readonly recorded?: string[];
    readonly routeId?: string;
  }) {
    const now = (): string => new Date().toISOString();
    const binding = { planningGeneration: 1, routeId: asRouteCandidateId(options.routeId ?? "route_fresh") };
    const pause = (ms: number): Promise<void> =>
      ms <= 0 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, ms));
    let journalMs = 0;
    const controller = createRideSessionController({
      now,
      ...(options.journal !== true
        ? {}
        : {
            repository: {
              appendEvents: async () => { await pause(journalMs); return { ok: true as const }; },
              checkpoint: async () => { await pause(journalMs); return { ok: true as const }; },
              loadSession: async () => null,
              listSessions: async () => [],
              deleteSession: async () => undefined,
            },
          }),
    });
    await controller.start({ activity: "guided", rideId: newRideId(), rideRevision: 1, route: binding, at: now() });
    const positions = recordingSource();
    const route: ResolvedNavigationRoute = { mode: "guided", binding, geometry: lineOf(6_000), maneuvers: turnsEvery120(40) };
    const engine = createRideNavigationEngine({
      session: controller,
      route,
      positionSource: positions.source,
      speech: { speak: () => new Promise<void>((resolve) => setTimeout(resolve, options.speakMs)) },
      ...(options.appendMs === undefined
        ? {}
        : {
            onAcceptedFix: async (fix) => {
              await pause(options.appendMs ?? 0);
              options.recorded?.push(fix.observedAt);
            },
          }),
      now,
    });
    // `onAcceptedFix` only runs for a recording ride; give the session one.
    await engine.start();
    return { controller, engine, positions, now, slowJournal: (ms: number): void => { journalMs = ms; } };
  }

  /** One rider second-ish: a fix every 750 ms, checked the way the ride card is built. */
  async function ride(
    harness: Awaited<ReturnType<typeof startRide>>,
    steps: number,
    pathAt: (step: number) => { east: number; north: number },
    stale: number[],
    first = 0,
  ): Promise<void> {
    for (let step = first; step < first + steps; step += 1) {
      await vi.advanceTimersByTimeAsync(FIX_EVERY_MS);
      const { east, north } = pathAt(step);
      harness.positions.fix(east, north);
      await vi.advanceTimersByTimeAsync(1);
      const navigation = harness.controller.navigationState();
      if (navigation === null) throw new Error("the ride session is missing");
      const guidance = buildRideFocusViewModel({ navigation, environment: ENVIRONMENT, now: harness.now() }).guidance;
      if (
        navigation.position.quality === "stale" ||
        (guidance.kind === "suspended" && guidance.reason === "gps-stale")
      ) {
        stale.push(step);
      }
    }
  }

  const ridesThenLeavesTheRoute = (leaveAtStep: number) => (step: number): { east: number; north: number } => ({
    east: Math.min(step, leaveAtStep) * METERS_PER_FIX,
    north: Math.max(0, step - leaveAtStep) * METERS_PER_FIX,
  });

  it("keeps the card off 'Waiting for a GPS fix' while slow spoken turns are in flight and the rider is off the route", async () => {
    const harness = await startRide({ speakMs: SLOW_SPEECH_MS });
    const stale: number[] = [];

    // The rider leaves the route after a run of spoken turns, then rides off it
    // for well over 20 s, with a fresh fix every 750 ms throughout.
    await ride(harness, 180 + Math.ceil((2 * POSITION_STALE_AFTER_MS) / FIX_EVERY_MS), ridesThenLeavesTheRoute(180), stale);

    expect(stale).toEqual([]);
    expect(harness.controller.navigationState()?.offRouteState).toBe("off-route");
  });

  it("keeps the card off 'Waiting for a GPS fix' while a slow recording write is in flight", async () => {
    const harness = await startRide({ speakMs: 0, appendMs: 30_000 });
    // A recording ride: the engine only hands fixes to the recording once the session has one.
    await harness.controller.dispatch({
      type: "recording.started",
      at: harness.now(),
      recordingId: "rec_fresh" as never,
    });
    const stale: number[] = [];

    await ride(harness, 120, ridesThenLeavesTheRoute(30), stale);

    expect(stale).toEqual([]);
  });

  it("keeps the card off 'Waiting for a GPS fix' across a reroute whose first turn is spoken slowly", async () => {
    const harness = await startRide({ speakMs: SLOW_SPEECH_MS });
    const stale: number[] = [];
    const path = ridesThenLeavesTheRoute(180);

    await ride(harness, 200, path, stale);

    // The reroute: the session takes the new route and a new engine rides it.
    const newBinding = { planningGeneration: 2, routeId: asRouteCandidateId("route_fresh_2") };
    const here = harness.controller.snapshot()?.position?.coordinate;
    if (here === undefined) throw new Error("the rider has no fix");
    await harness.controller.dispatch(modeChangedEvent("guided", harness.now(), newBinding));
    const positions = recordingSource();
    const rerouted: RideNavigationEngine = createRideNavigationEngine({
      session: harness.controller,
      route: {
        mode: "guided",
        binding: newBinding,
        geometry: [here, { lon: here.lon + 0.01, lat: here.lat }],
        maneuvers: turnsEvery120(30).map((maneuver, index) => ({ ...maneuver, instructionId: asSessionInstructionId(`instr_rerouted_${index}`), atDistanceMeters: 100 + index * 60 })),
      },
      positionSource: positions.source,
      speech: { speak: () => new Promise<void>((resolve) => setTimeout(resolve, SLOW_SPEECH_MS)) },
      now: harness.now,
    });
    await harness.engine.stop();
    await rerouted.start();
    const afterReroute = { ...harness, engine: rerouted, positions };

    await ride(afterReroute, 90, (step) => {
      const base = path(200 + step);
      return { east: base.east + step * METERS_PER_FIX, north: base.north };
    }, stale, 200);

    expect(stale).toEqual([]);
  });

  it.each([900, 1_500])(
    "guides the newest fix when every fix costs %i ms of work against a 750 ms gap and a spoken cue never ends",
    async (perFixMs) => {
      // A recording ride: the journal write and the recording write each take
      // `perFixMs` per fix, and speech never finishes. None of that may sit
      // between a fix and the card.
      const recorded: string[] = [];
      const harness = await startRide({ speakMs: 3_600_000, appendMs: perFixMs, journal: true, recorded });
      await harness.controller.dispatch({
        type: "recording.started",
        at: harness.now(),
        recordingId: "rec_turns" as never,
      });
      harness.slowJournal(perFixMs);
      const maneuvers = turnsEvery120(40);
      const issued: string[] = [];
      const stale: number[] = [];
      const behind: string[] = [];
      let worstDistanceErrorMeters = 0;
      const sent: string[] = [];

      for (let step = 0; step < 100; step += 1) {
        await vi.advanceTimersByTimeAsync(FIX_EVERY_MS);
        const alongMeters = step * METERS_PER_FIX;
        harness.positions.fix(alongMeters, 0);
        sent.push(new Date().toISOString());
        await vi.advanceTimersByTimeAsync(1);

        const navigation = harness.controller.navigationState();
        const frame = harness.engine.snapshot().frame;
        if (navigation === null || frame === null) throw new Error("the ride has no frame");
        // (a) the stored fix is the newest one, so never stale
        if (navigation.position.quality === "stale") stale.push(step);
        // (d) nothing waits to be guided: the frame is the newest fix's, every step
        if (frame.observedAt !== sent.at(-1)) behind.push(`${step}: frame ${frame.observedAt} vs fix ${sent.at(-1)}`);
        // (b) the distance on the card is the true one to the next turn
        const nextTurn = maneuvers.find((maneuver) => maneuver.atDistanceMeters > alongMeters);
        if (frame.distanceToManeuverMeters !== null && frame.nextManeuver !== null && nextTurn !== undefined) {
          // Within two fix intervals of a turn the matcher may still call the turn just passed "next".
          const justPassed = maneuvers.find((maneuver) => maneuver.atDistanceMeters <= alongMeters && alongMeters - maneuver.atDistanceMeters <= 2 * METERS_PER_FIX);
          expect([nextTurn.instructionId, justPassed?.instructionId]).toContain(frame.nextManeuver.instructionId);
          if (frame.nextManeuver.instructionId === nextTurn.instructionId) {
            worstDistanceErrorMeters = Math.max(
              worstDistanceErrorMeters,
              Math.abs(frame.distanceToManeuverMeters - (nextTurn.atDistanceMeters - alongMeters)),
            );
          }
          expect(navigation.instruction?.instructionId).toBe(frame.nextManeuver.instructionId);
        }
        const id = navigation.instruction?.instructionId;
        if (id !== undefined && issued.at(-1) !== id) issued.push(id);
      }

      expect(stale).toEqual([]);
      expect(behind).toEqual([]);
      // Two fix intervals of riding, at most (the pipeline smooths each fix a little).
      expect(worstDistanceErrorMeters).toBeLessThanOrEqual(2 * METERS_PER_FIX);
      // (c) every turn the rider rode up to was issued, in order, none skipped
      expect(issued).toEqual(maneuvers.slice(0, issued.length).map((maneuver) => maneuver.instructionId));
      expect(issued.length).toBeGreaterThanOrEqual(6);
      // The recording is the one place that still gets every fix, in order.
      await vi.advanceTimersByTimeAsync(100 * perFixMs + 60_000);
      expect(recorded).toEqual(sent);
    },
  );

  it("keeps following the rider when the phone sets its clock back", async () => {
    const { controller, engine, positions } = await startRide({ speakMs: 0 });
    for (let step = 0; step < 6; step += 1) {
      if (step === 3) vi.setSystemTime(Date.now() - 30_000);
      positions.fix(step * METERS_PER_FIX, 0);
      await vi.advanceTimersByTimeAsync(FIX_EVERY_MS);
    }
    expect(controller.snapshot()?.position?.coordinate.lon).toBeGreaterThan(START_LON + (3.5 * METERS_PER_FIX) / METERS_PER_DEGREE_LON);
    await engine.stop();
  });
});
