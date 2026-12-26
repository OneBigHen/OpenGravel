import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";

import type { RideSessionRepositoryPort } from "@/application/persistence/ride-session-repository";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import { newRideId, type GeometryRef } from "@/domain/ride/ids";
import { modeChangedEvent, positionUpdatedEvent, sessionPausedEvent, sessionResumedEvent } from "@/domain/ride-session/create";
import type { RideSessionState } from "@/domain/ride-session/types";
import { asRouteCandidateId } from "@/domain/route/ids";
import { createRideSessionRepository } from "@/infrastructure/storage/ride-session-repository";

/** Small seeded generator: a failing seed replays exactly. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Storage that fails like a phone's: refuses, throws, or commits the write and
 * then reports an error (the page was suspended before the answer came back).
 */
function flaky(real: RideSessionRepositoryPort, next: () => number, rate: { value: number }): RideSessionRepositoryPort {
  async function write<T>(work: () => Promise<T>, refused: T): Promise<T> {
    if (next() >= rate.value) return work();
    const kind = next();
    if (kind < 0.34) return refused;
    if (kind < 0.67) throw new Error("storage is gone");
    await work();
    throw new Error("the write landed, the answer did not");
  }
  return {
    appendEvents: (id, entries) => write(() => real.appendEvents(id, entries), { ok: false, reason: "write-failed", error: new Error("full") }),
    checkpoint: (input) => write(() => real.checkpoint(input), { ok: false, reason: "write-failed", error: new Error("full") }),
    loadSession: (id) => real.loadSession(id),
    listSessions: () => real.listSessions(),
    deleteSession: (id) => real.deleteSession(id),
  };
}

const START = Date.parse("2026-12-22T14:00:00.000Z");
const at = (second: number): string => new Date(START + second * 1_000).toISOString();

describe("a ride through a storage outage (#375)", () => {
  it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))("reloads as the ride that was live — seed %i", async (seed) => {
    const next = random(seed);
    const rate = { value: 0 };
    const databaseName = `outage-${seed}`;
    const real = createRideSessionRepository({ databaseName });
    let clock = 0;
    const live = createRideSessionController({ repository: flaky(real, next, rate), now: () => at(clock) });
    const started = await live.start({ activity: "free", rideId: newRideId(), rideRevision: 1, at: at(0) });
    const sessionId = started.state!.sessionId;

    let reroutes = 0;
    const pending: Promise<unknown>[] = [];
    for (clock = 1; clock <= 70; clock += 1) {
      if (clock % 10 === 1) rate.value = next() < 0.5 ? 0 : next();
      const roll = next();
      const event = roll < 0.12
        ? live.snapshot()!.activity === "paused" ? sessionResumedEvent(at(clock)) : sessionPausedEvent(at(clock), "rider")
        : positionUpdatedEvent({ coordinate: { lon: -75.8 + clock / 10_000, lat: 40.7 }, observedAt: at(clock), accuracyMeters: 6, headingDegrees: 90, speedMps: 12 }, at(clock));
      // A re-route: the new route and its line's reference travel as one write.
      if (roll > 0.92 && live.snapshot()!.activity !== "paused") {
        pending.push(live.dispatch(
          modeChangedEvent("guided", at(clock), { planningGeneration: clock, routeId: asRouteCandidateId(`route-${clock}`) }),
          { version: 1, sessionId, rideId: started.state!.plan.rideId, updatedAt: at(clock), routeGeometryRef: `line-route-${clock}` as GeometryRef },
        ));
        reroutes += 1;
      }
      // Commands and flushes overlap, as they do on a phone.
      pending.push(live.dispatch(event));
      if (next() < 0.15) pending.push(live.flush());
      if (next() < 0.4) await Promise.all(pending.splice(0));
    }
    await Promise.all(pending);
    rate.value = 0;
    await live.flush();
    expect(live.journalWriteFailed()).toBe(false);

    const final = live.snapshot() as RideSessionState;
    const loaded = await real.loadSession(sessionId);
    // Bounded: an outage never leaves a growing backlog behind.
    expect(loaded!.events.length).toBeLessThanOrEqual(16);
    const reopened = createRideSessionController({ repository: real, now: () => at(clock) });
    const report = await reopened.resume(sessionId);
    expect(report.status).toBe("restored");
    if (report.status !== "restored") return;
    expect(report.droppedEvents).toEqual([]);
    // The route being ridden and the line drawn for it never come back mismatched.
    const routeId = report.state.plan.route?.routeId;
    expect(routeId).toBe(final.plan.route?.routeId);
    expect(reopened.routePresentation()?.routeGeometryRef).toBe(routeId === undefined ? undefined : `line-${routeId}`);
    if (reroutes > 0 && final.activity === "guided") expect(routeId).toBeDefined();
    if (final.activity === "paused") expect(report.state).toEqual(final);
    else {
      expect(report.pausedByRecovery).toBe(true);
      expect({ ...report.state, activity: final.activity, pausedAt: final.pausedAt, updatedAt: final.updatedAt, pauseReason: null })
        .toMatchObject({ position: final.position, startedAt: final.startedAt, pausedDurationMs: final.pausedDurationMs, sessionStartPosition: final.sessionStartPosition });
    }
  });
});

describe("storage slower than the GPS (live QA 2026-12-22)", () => {
  it("writes everything waiting in one go, so the queue never grows, and reloads the same ride", async () => {
    const real = createRideSessionRepository({ databaseName: "slow-storage" });
    const sizes: number[] = [];
    let slow = false;
    const gates: (() => void)[] = [];
    const live = createRideSessionController({
      repository: {
        appendEvents: async (id, entries) => {
          sizes.push(entries.length);
          if (slow) await new Promise<void>((resolve) => { gates.push(resolve); });
          return real.appendEvents(id, entries);
        },
        checkpoint: (input) => real.checkpoint(input),
        loadSession: (id) => real.loadSession(id),
        listSessions: () => real.listSessions(),
        deleteSession: (id) => real.deleteSession(id),
      },
      now: () => at(400),
    });
    const started = await live.start({ activity: "free", rideId: newRideId(), rideRevision: 1, at: at(0) });
    sizes.length = 0;
    slow = true;
    const fix = (second: number) => live.dispatch(positionUpdatedEvent(
      { coordinate: { lon: -75.8 + second / 10_000, lat: 40.7 }, observedAt: at(second), accuracyMeters: 6, headingDegrees: 90, speedMps: 12 }, at(second)));
    const first = fix(1);
    // Five minutes of fixes arrive while the first is still being written.
    await Promise.resolve();
    const rest = Array.from({ length: 299 }, (_, index) => fix(index + 2));
    slow = false;
    await expect.poll(() => gates.length).toBe(1);
    gates[0]!();
    const saved = await Promise.all([first, ...rest]);

    expect(sizes).toEqual([1, 299]);
    expect(saved.every((result) => result.persistence === "durable")).toBe(true);
    const reopened = await createRideSessionController({ repository: real, now: () => at(401) }).resume(started.state!.sessionId);
    expect(reopened).toMatchObject({ status: "restored", droppedEvents: [], state: { position: { observedAt: at(300) } } });
  });
});

describe("a phone whose clock is set back mid-ride", () => {
  it("still resumes, follows the rider and comes back in one piece", async () => {
    const real = createRideSessionRepository({ databaseName: "clock-set-back" });
    let clock = 10;
    const live = createRideSessionController({ repository: real, now: () => at(clock) });
    const { sessionId } = (await live.start({ activity: "free", rideId: newRideId(), rideRevision: 1, at: at(10) })).state!;
    await live.dispatch(sessionPausedEvent(at(10), "interruption"));
    clock = 7;
    expect((await live.dispatch(sessionResumedEvent(at(clock)))).outcome).toBe("applied");
    const fix = { coordinate: { lon: -75.8, lat: 40.7 }, observedAt: at(8), accuracyMeters: 6, headingDegrees: 90, speedMps: 12 };
    expect((await live.dispatch(positionUpdatedEvent(fix, at(8)))).persistence).toBe("durable");
    expect(live.snapshot()).toMatchObject({ activity: "free", position: fix, updatedAt: at(10) });

    const reopened = createRideSessionController({ repository: real, now: () => at(9) });
    expect(await reopened.resume(sessionId)).toMatchObject({ status: "restored", droppedEvents: [], pausedByRecovery: true, state: { position: fix } });
  });
});
