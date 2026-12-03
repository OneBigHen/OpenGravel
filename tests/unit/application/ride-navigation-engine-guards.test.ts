import { describe, expect, it, vi } from "vitest";

import {
  createRideNavigationEngine,
  type ResolvedNavigationRoute,
} from "@/application/ride-session/navigation-engine";
import type { PositionSource, PositionSourceObserver } from "@/application/ride-session/position-pipeline";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import type { RideSessionRepositoryPort } from "@/application/persistence/ride-session-repository";
import type { SpeechCue, SpeechPort } from "@/application/ride-session/speech";
import { modeChangedEvent, recordingStartedEvent } from "@/domain/ride-session/create";
import { asSessionInstructionId } from "@/domain/ride-session/ids";
import { newRideId } from "@/domain/ride/ids";
import { asRouteCandidateId } from "@/domain/route/ids";
import type { RecordingId } from "@/domain/recording/ids";

/**
 * Review findings on the "guide the newest fix on arrival" engine. Each test
 * names one way a fix, a deviation callback, a spoken sentence or a journal
 * write could go wrong while storage is slow.
 */

const METERS_PER_DEGREE_LON = 85_000;
const START_LON = -75.48;
const LAT = 40.14;

function clock(): { now(): string; advance(ms: number): void } {
  let at = Date.UTC(2026, 8, 21, 12, 0, 0);
  return { now: () => new Date(at).toISOString(), advance: (ms) => { at += ms; } };
}

function source(): {
  readonly source: PositionSource;
  fix(eastMeters: number, observedAt: string): void;
  deviation(offRoute: boolean): void;
} {
  let observer: PositionSourceObserver | null = null;
  return {
    source: { permission: async () => "granted", watch: (next) => { observer = next; return { stop: () => undefined }; } },
    fix(eastMeters, observedAt) {
      observer?.position({
        coordinate: { lon: START_LON + eastMeters / METERS_PER_DEGREE_LON, lat: LAT },
        observedAt,
        accuracyMeters: 5,
        headingDegrees: 90,
        speedMps: 13,
      });
    },
    deviation: (offRoute) => observer?.routeDeviation?.(offRoute),
  };
}

function routeFor(binding: { planningGeneration: number; routeId: ReturnType<typeof asRouteCandidateId> }, turnId: string): ResolvedNavigationRoute {
  return {
    mode: "guided",
    binding,
    geometry: [
      { lon: START_LON, lat: LAT },
      { lon: START_LON + 2_000 / METERS_PER_DEGREE_LON, lat: LAT },
    ],
    maneuvers: [{
      instructionId: asSessionInstructionId(turnId),
      kind: "turn",
      maneuver: "left",
      roadName: "Ridge Road",
      targetStopId: null,
      atDistanceMeters: 500,
    }],
  };
}

/** A journal whose writes can be held shut, then released. */
function gatedJournal(): { readonly repository: RideSessionRepositoryPort; hold(): void; release(): void; readonly written: string[]; failing: { on: boolean } } {
  let gate: Promise<void> | null = null;
  let open: () => void = () => undefined;
  const written: string[] = [];
  const failing = { on: false };
  return {
    repository: {
      appendEvents: async (_id, entries) => {
        if (gate !== null) await gate;
        if (failing.on) return { ok: false as const, reason: "write-failed" as const };
        for (const entry of entries) written.push(entry.event.type);
        return { ok: true as const };
      },
      checkpoint: async () => ({ ok: true as const }),
      loadSession: async () => null,
      listSessions: async () => [],
      deleteSession: async () => undefined,
    },
    hold() { gate = new Promise<void>((resolve) => { open = resolve; }); },
    release() { open(); gate = null; },
    written,
    failing,
  };
}

async function guidedRide(options: { readonly speech?: SpeechPort; readonly journal?: ReturnType<typeof gatedJournal> } = {}) {
  const time = clock();
  const bindingA = { planningGeneration: 1, routeId: asRouteCandidateId("route_a") };
  const controller = createRideSessionController({
    now: time.now,
    ...(options.journal === undefined ? {} : { repository: options.journal.repository }),
  });
  await controller.start({ activity: "guided", rideId: newRideId(), rideRevision: 1, route: bindingA, at: time.now() });
  const positions = source();
  return { time, bindingA, controller, positions, options };
}

describe("a reroute that has not finished saving does not let the old route guide", () => {
  it("issues and speaks nothing from the old route, and still takes the fix", async () => {
    const journal = gatedJournal();
    const speak = vi.fn(async () => undefined);
    const { time, bindingA, controller, positions } = await guidedRide({ journal });
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_old_turn"), positionSource: positions.source, speech: { speak }, now: time.now,
    });
    await engine.start();

    // The rider takes a new route: the session reads as rebound at once, its journal write is still open.
    journal.hold();
    time.advance(1_000);
    void controller.dispatch(modeChangedEvent("guided", time.now(), { planningGeneration: 2, routeId: asRouteCandidateId("route_b") }));
    time.advance(1_000);
    positions.fix(100, time.now());
    await Promise.resolve();

    expect(controller.snapshot()?.position).not.toBeNull();
    expect(controller.snapshot()?.activeInstruction).toBeNull();
    expect(speak).not.toHaveBeenCalled();
    expect(engine.snapshot().frame).toBeNull();
    journal.release();
    await engine.stop();
  });

  it("ignores a native deviation callback for the old route", async () => {
    const journal = gatedJournal();
    const { time, bindingA, controller, positions } = await guidedRide({ journal });
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_old_turn"), positionSource: positions.source, now: time.now,
    });
    await engine.start();
    journal.hold();
    time.advance(1_000);
    void controller.dispatch(modeChangedEvent("guided", time.now(), { planningGeneration: 2, routeId: asRouteCandidateId("route_b") }));

    positions.deviation(true);

    expect(controller.snapshot()?.offRouteState).toBeNull();
    journal.release();
    await engine.stop();
  });
});

describe("Finish keeps every accepted track point", () => {
  it("drains the fixes still waiting for the recording, then refuses new ones", async () => {
    const journal = gatedJournal();
    const { time, bindingA, controller, positions } = await guidedRide({ journal });
    await controller.dispatch(recordingStartedEvent("rec_guard" as RecordingId, time.now()));
    const recorded: string[] = [];
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source, now: time.now,
      onAcceptedFix: async (fix) => { await slow; recorded.push(fix.observedAt); },
    });
    await engine.start();
    const sent: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      time.advance(750);
      sent.push(time.now());
      positions.fix(index * 10, time.now());
    }

    let drained = false;
    const draining = engine.drainRecording?.().then(() => { drained = true; });
    // A fix after Finish began is not the recording's any more.
    time.advance(750);
    positions.fix(40, time.now());
    await Promise.resolve();
    expect(drained).toBe(false);
    release();
    await draining;

    expect(recorded).toEqual(sent);
    await engine.stop();
  });
});

describe("a surface prompt never cuts off a turn", () => {
  it("waits for the turn to finish and is covered by flush()", async () => {
    const time = clock();
    const bindingA = { planningGeneration: 1, routeId: asRouteCandidateId("route_s") };
    const controller = createRideSessionController({ now: time.now });
    await controller.start({ activity: "guided", rideId: newRideId(), rideRevision: 1, route: bindingA, at: time.now() });
    const positions = source();
    const events: string[] = [];
    let finishTurn: () => void = () => undefined;
    const speech: SpeechPort = {
      speak: (cue: SpeechCue) => { events.push(`turn:${cue.roadName}`); return new Promise<void>((resolve) => { finishTurn = resolve; }); },
      speakText: (text: string) => { events.push(`text:${text}`); },
      cancel: () => { events.push("cancel"); },
    };
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source, speech,
      // A surface change always has something to say on this fix.
      surfaceVoice: async (_progress, voice) => { await voice.speakText?.("Gravel ahead."); },
      now: time.now,
    });
    await engine.start();

    time.advance(750);
    positions.fix(450, time.now());
    await Promise.resolve();
    await Promise.resolve();

    // The turn is speaking: the surface prompt waits and nothing is cancelled.
    expect(events).toEqual(["turn:Ridge Road"]);
    let flushed = false;
    const flushing = engine.flush().then(() => { flushed = true; });
    await Promise.resolve();
    expect(flushed).toBe(false);

    finishTurn();
    await flushing;
    expect(events).toEqual(["turn:Ridge Road", "text:Gravel ahead."]);
    await engine.stop();
  });
});

describe("speech waiting behind a turn is dropped when the route is replaced", () => {
  it("cancels speech on stop and never speaks the waiting surface prompt late", async () => {
    const time = clock();
    const bindingA = { planningGeneration: 1, routeId: asRouteCandidateId("route_stop") };
    const controller = createRideSessionController({ now: time.now });
    await controller.start({ activity: "guided", rideId: newRideId(), rideRevision: 1, route: bindingA, at: time.now() });
    const positions = source();
    const events: string[] = [];
    let finishTurn: () => void = () => undefined;
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source,
      speech: {
        speak: () => new Promise<void>((resolve) => { finishTurn = resolve; }),
        speakText: (text: string) => { events.push(`text:${text}`); },
        cancel: () => { events.push("cancel"); },
      },
      surfaceVoice: async (_progress, voice) => { await voice.speakText?.("Gravel ahead."); },
      now: time.now,
    });
    await engine.start();
    time.advance(750);
    positions.fix(450, time.now());
    await Promise.resolve();

    await engine.stop();
    finishTurn();
    await engine.flush();

    expect(events).toEqual(["cancel"]);
  });
});

describe("a journal write that fails is reported and retried, not forgotten", () => {
  it("keeps the unsaved events, writes them in order on the next write, and says so on flush()", async () => {
    const journal = gatedJournal();
    const { time, controller } = await guidedRide({ journal });
    journal.failing.on = true;
    time.advance(1_000);
    const first = await controller.dispatch(modeChangedEvent("guided", time.now(), { planningGeneration: 2, routeId: asRouteCandidateId("route_b") }));
    expect(first.persistence).toBe("failed");
    expect(controller.journalWriteFailed()).toBe(true);
    expect(await controller.flush()).toBe("failed");

    journal.failing.on = false;
    time.advance(1_000);
    await controller.dispatch({
      type: "position.updated",
      at: time.now(),
      position: { coordinate: { lon: START_LON, lat: LAT }, observedAt: time.now(), accuracyMeters: 5, headingDegrees: 90, speedMps: 10 },
    });

    expect(controller.journalWriteFailed()).toBe(false);
    expect(journal.written.slice(-2)).toEqual(["mode.changed", "position.updated"]);
    expect(await controller.flush()).toBe("durable");
  });
});
