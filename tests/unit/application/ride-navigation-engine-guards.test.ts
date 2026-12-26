import { describe, expect, it, vi } from "vitest";

import {
  createRideNavigationEngine,
  TURN_AROUND_WORDS,
  type ResolvedNavigationRoute,
} from "@/application/ride-session/navigation-engine";
import type { PositionSource, PositionSourceObserver } from "@/application/ride-session/position-pipeline";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import type { RideSessionRepositoryPort } from "@/application/persistence/ride-session-repository";
import type { SpeechCue, SpeechPort } from "@/application/ride-session/speech";
import { modeChangedEvent, recordingStartedEvent, sessionPausedEvent, sessionResumedEvent } from "@/domain/ride-session/create";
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
  fix(eastMeters: number, observedAt: string, northMeters?: number, headingDegrees?: number): void;
  deviation(offRoute: boolean): void;
} {
  let observer: PositionSourceObserver | null = null;
  return {
    source: { permission: async () => "granted", watch: (next) => { observer = next; return { stop: () => undefined }; } },
    fix(eastMeters, observedAt, northMeters = 0, headingDegrees = 90) {
      observer?.position({
        coordinate: { lon: START_LON + eastMeters / METERS_PER_DEGREE_LON, lat: LAT + northMeters / 111_195 },
        observedAt,
        accuracyMeters: 5,
        headingDegrees,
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
      checkpoint: async () => failing.on
        ? { ok: false as const, reason: "write-failed" as const }
        : { ok: true as const },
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
  it("drains earlier fixes and replays held fixes in order if Finish fails", async () => {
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
    // A fix after Finish began is held until we know whether the trace was sealed.
    time.advance(750);
    positions.fix(40, time.now());
    const heldAt = time.now();
    await Promise.resolve();
    expect(drained).toBe(false);
    release();
    await draining;

    expect(recorded).toEqual(sent);
    engine.endRecordingDrain?.(true);
    time.advance(750);
    positions.fix(50, time.now());
    await engine.flush();
    expect(recorded).toEqual([...sent, heldAt, time.now()]);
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

describe("a turn still being spoken stops when the rider leaves the route", () => {
  it.each(["the web matcher", "a native source"])("as judged by %s", async (judge) => {
    const cancel = vi.fn();
    const speech: SpeechPort = { speak: () => new Promise<void>(() => undefined), cancel };
    const { time, bindingA, controller, positions } = await guidedRide();
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_left_behind"), positionSource: positions.source, speech, now: time.now,
    });
    await engine.start();
    time.advance(1_000);
    positions.fix(450, time.now());
    await Promise.resolve();
    expect(cancel).not.toHaveBeenCalled();
    if (judge === "a native source") positions.deviation(true);
    else for (let step = 1; step <= 12 && controller.snapshot()?.offRouteState !== "off-route"; step += 1) {
      time.advance(1_000);
      positions.fix(450, time.now(), step * 40);
      await Promise.resolve();
    }
    expect(controller.snapshot()?.offRouteState).toBe("off-route");
    expect(cancel).toHaveBeenCalled();
    void engine.stop();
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
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source,
      speech: {
        speak: () => new Promise<void>(() => undefined),
        speakText: (text: string) => { events.push(`text:${text}`); },
        cancel: () => { events.push("cancel"); return new Promise<void>(() => undefined); },
      },
      surfaceVoice: async (_progress, voice) => { await voice.speakText?.("Gravel ahead."); },
      now: time.now,
    });
    await engine.start();
    time.advance(750);
    positions.fix(450, time.now());
    await Promise.resolve();

    const stopped = engine.stop().then(() => engine.flush());
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      expect(await Promise.race([stopped.then(() => "stopped"), new Promise((resolve) => {
        timer = setTimeout(() => resolve("stuck"), 100);
      })])).toBe("stopped");
    } finally {
      clearTimeout(timer);
    }

    expect(events).toEqual(["cancel"]);
  });
});

describe("journal health without event replay", () => {
  it("recovers via a checkpoint without retrying missed appends", async () => {
    const journal = gatedJournal();
    const { time, controller } = await guidedRide({ journal });
    journal.failing.on = true;
    time.advance(1_000);
    const first = await controller.dispatch(modeChangedEvent("guided", time.now(), { planningGeneration: 2, routeId: asRouteCandidateId("route_b") }));
    expect(first.persistence).toBe("failed");
    expect(controller.journalWriteFailed()).toBe(true);
    await controller.flush();

    journal.failing.on = false;
    time.advance(1_000);
    const flushing = Promise.all([controller.flush(), controller.flush()]);
    await controller.dispatch({
      type: "position.updated",
      at: time.now(),
      position: { coordinate: { lon: START_LON, lat: LAT }, observedAt: time.now(), accuracyMeters: 5, headingDegrees: 90, speedMps: 10 },
    });

    await flushing;
    expect(journal.written).toEqual(["session.started", "position.updated"]);
    expect(controller.journalWriteFailed()).toBe(false);
    journal.failing.on = true;
    for (let index = 0; index < 100; index += 1) {
      await controller.dispatch(sessionPausedEvent(time.now(), "rider"));
      await controller.dispatch(sessionResumedEvent(time.now()));
    }
    journal.failing.on = false;
    await controller.dispatch(sessionPausedEvent(time.now(), "rider"));
    expect(journal.written).toEqual(["session.started", "position.updated"]);
    expect(controller.journalWriteFailed()).toBe(false);
  });
});

it("serializes turns and then drops a surface cue when guidance is off-route", async () => {
  const { time, bindingA, controller, positions } = await guidedRide();
  const events: string[] = [];
  const done: Array<() => void> = [];
  const engine = createRideNavigationEngine({
    session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source, now: time.now,
    speech: {
      speak: (cue) => {
        events.push(cue.distanceMeters < 100 ? "near turn" : "turn");
        return new Promise<void>((resolve) => { done.push(resolve); });
      },
      speakText: () => { events.push("gravel"); },
    },
    surfaceVoice: async (_progress, voice) => { await voice.speakText?.("Gravel ahead."); },
  });
  await engine.start();
  time.advance(750);
  positions.fix(100, time.now());
  time.advance(750);
  positions.fix(450, time.now());
  expect(events).toEqual(["turn"]);
  done[0]?.();
  await vi.waitFor(() => expect(events).toEqual(["turn", "near turn"]));
  positions.deviation(true);
  done[1]?.();
  await engine.flush();
  expect(events).toEqual(["turn", "near turn"]);
  await engine.stop();
});

describe("a rider who turned round on their own ride", () => {
  const rideBack = async (native: boolean) => {
    const { time, bindingA, controller, positions } = await guidedRide();
    const said: string[] = [];
    const engine = createRideNavigationEngine({
      session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source, now: time.now,
      speech: { speak: (cue) => { said.push(`turn ${Math.round(cue.distanceMeters)}`); }, speakText: (text) => { said.push(text); } },
    });
    await engine.start();
    const to = async (from: number, until: number, heading: number): Promise<void> => {
      for (let east = from; heading === 90 ? east <= until : east >= until; east += heading === 90 ? 13 : -13) {
        time.advance(1_000);
        positions.fix(east, time.now(), 0, heading);
        await engine.flush();
      }
    };
    await to(0, 338, 90);
    if (native) positions.deviation(false);
    said.length = 0;
    return { controller, engine, said, to };
  };

  it("is told once, hears no turn that is behind them, and hears the turn again once they are back", async () => {
    const { controller, engine, said, to } = await rideBack(false);
    await to(325, 156, 270);
    expect(said).toEqual([TURN_AROUND_WORDS]);
    expect(controller.navigationState()?.offRouteState).toBe("on-route");
    await to(169, 442, 90);
    expect(said.slice(1)).toEqual([expect.stringMatching(/^turn /)]);
    await engine.stop();
  });

  it("gets another way when they keep going, on the iPhone app's own navigator too", async () => {
    for (const native of [false, true]) {
      const time = clock();
      const bindingA = { planningGeneration: 1, routeId: asRouteCandidateId("route_a") };
      const controller = createRideSessionController({ now: time.now });
      await controller.start({ activity: "guided", rideId: newRideId(), rideRevision: 1, route: bindingA, at: time.now() });
      const positions = source();
      const engine = createRideNavigationEngine({ session: controller, route: routeFor(bindingA, "instr_turn"), positionSource: positions.source, now: time.now });
      await engine.start();
      const go = async (from: number, until: number, heading: number): Promise<void> => {
        for (let east = from; heading === 90 ? east <= until : east >= until; east += heading === 90 ? 13 : -13) {
          time.advance(1_000);
          positions.fix(east, time.now(), 0, heading);
          await engine.flush();
        }
      };
      await go(0, 1_300, 90);
      if (native) positions.deviation(false);
      await go(1_287, 780, 270);
      expect(controller.navigationState()?.offRouteState).toBe("off-route");
      await go(793, 1_000, 90);
      expect(controller.navigationState()?.offRouteState).toBe("on-route");
      await engine.stop();
    }
  });
});

describe("a ride reopened long after Start", () => {
  /** Out along a street, round, and home by the same street. */
  const loop = (binding: Parameters<typeof routeFor>[0]): ResolvedNavigationRoute => ({
    ...routeFor(binding, "instr_loop"),
    geometry: [[0, 0], [3_000, 0], [3_000, 3_000], [-500, 3_000], [-500, 8], [400, 8]].map(([east, north]) => ({
      lon: START_LON + east! / METERS_PER_DEGREE_LON, lat: LAT + north! / 111_195,
    })),
  });

  it("goes on from the place it was at, and one never yet on its route is still at the start", async () => {
    const { time, bindingA, controller, positions } = await guidedRide();
    const kept = new Map<string, number>();
    const progressMemory = {
      read: (sessionId: string, routeId: string) => kept.get(`${sessionId} ${routeId}`) ?? null,
      write: (sessionId: string, routeId: string, along: number) => { kept.set(`${sessionId} ${routeId}`, along); },
    };
    const open = async (eastMeters: number, northMeters: number, heading: number): Promise<number> => {
      const engine = createRideNavigationEngine({ session: controller, route: loop(bindingA), positionSource: positions.source, progressMemory, now: time.now });
      await engine.start();
      time.advance(1_000);
      positions.fix(eastMeters, time.now(), northMeters, heading);
      const left = engine.snapshot().frame!.distanceRemainingMeters;
      await engine.stop();
      return left;
    };
    time.advance(40 * 60_000);
    expect(await open(200, 60, 270)).toBeGreaterThan(12_000);
    expect(await open(300, 0, 90)).toBeGreaterThan(12_000);
    time.advance(40 * 60_000);
    expect(await open(300, 6, 270)).toBeGreaterThan(12_000);
    // Seen again on the last street, home is what is left.
    expect(await open(-500, 1_500, 180)).toBeLessThan(3_000);
    time.advance(40 * 60_000);
    expect(await open(100, 6, 90)).toBeLessThan(1_000);
  });
});
