import { describe, expect, it } from "vitest";

import type { RideCandidate, RideWindowAnswer } from "@/application/weather/ride-window";
import { bestTimeReading } from "@/ui/weather/BestTimeToRide";
import type { RideWindowState } from "@/ui/weather/useRideWindow";

const ZONE = "America/New_York";
const HOUR = 3_600_000;
// Friday 12 June 2026, 8 am EDT.
const NOW = Date.parse("2026-06-12T12:00:00Z");
const SAT_10 = Date.parse("2026-06-13T14:00:00Z");

function candidate(departureMs: number, extra: Partial<RideCandidate> = {}): RideCandidate {
  return { departureMs, rainPct: 5, feelsF: 58, warmestF: 66, coldestF: 62, windMph: 7, glareSeconds: 0, wet: false, cold: false, score: 2, ...extra };
}

function ready(answer: RideWindowAnswer): RideWindowState {
  return { status: "ready", answer, speedMph: 45 };
}

const BEST = candidate(SAT_10 + HOUR);
const ANSWER: RideWindowAnswer = {
  status: "ok",
  best: { fromMs: SAT_10, toMs: SAT_10 + 3 * HOUR, best: BEST },
  other: { fromMs: SAT_10 + 24 * HOUR, toMs: SAT_10 + 26 * HOUR, best: candidate(SAT_10 + 24 * HOUR, { score: 5 }) },
  candidates: [
    candidate(NOW + 2 * HOUR, { rainPct: 70, wet: true, score: 90 }),
    candidate(NOW + 3 * HOUR, { score: 8 }),
    BEST,
  ],
};

describe("best time to ride on the conditions card", () => {
  it("names the window, why, a second choice, and the hour to leave", () => {
    const reading = bestTimeReading(ready(ANSWER), NOW + 3 * HOUR, NOW, ZONE)!;
    expect(reading.kind).toBe("best");
    expect(reading.title).toBe("Best time to ride: tomorrow 10 am – 1 pm");
    expect(reading.detail).toBe("dry · feels 58°F at 45 mph · light wind · no low sun in your eyes · next best Sun 10 am – 12 pm");
    expect(reading.leave).toEqual({ atMs: SAT_10 + HOUR, label: "Leave tomorrow 11 am" });
    // Friday 11 am is dry and only a little worse: stays in the fold.
    expect(reading.prominent).toBe(false);
  });

  it("comes out of the fold when the planned departure is wet", () => {
    expect(bestTimeReading(ready(ANSWER), NOW + 2 * HOUR, NOW, ZONE)?.prominent).toBe(true);
  });

  it("says the plan is already the best time, with nothing to tap", () => {
    const reading = bestTimeReading(ready(ANSWER), SAT_10 + 2 * HOUR, NOW, ZONE)!;
    expect(reading).toMatchObject({ kind: "now", title: "Leaving at the best time", leave: null, prominent: false });
  });

  it("offers to leave now when the best window has already opened", () => {
    const tenPast = NOW + 10 * 60_000;
    const opened: RideWindowAnswer = { status: "ok", best: { fromMs: NOW, toMs: NOW + 2 * HOUR, best: candidate(NOW) }, other: null, candidates: [candidate(NOW)] };
    const reading = bestTimeReading(ready(opened), SAT_10, tenPast, ZONE)!;
    expect(reading.title).toBe("Best time to ride: now – 10 am");
    expect(reading.leave).toEqual({ atMs: null, label: "Leave now" });
  });

  it("goes quiet when a tab has held the answer past its window", () => {
    expect(bestTimeReading(ready(ANSWER), SAT_10 + 30 * HOUR, SAT_10 + 5 * HOUR, ZONE)).toBeNull();
  });

  it("says no dry time quietly, and nothing at all when unknown, dark or not ready", () => {
    expect(bestTimeReading(ready({ status: "none", reason: "wet", candidates: [] }), NOW, NOW, ZONE)).toMatchObject({ kind: "wet", title: "No dry time to ride in the next 3 days", prominent: false });
    expect(bestTimeReading(ready({ status: "none", reason: "cold", candidates: [] }), NOW, NOW, ZONE)).toMatchObject({ kind: "cold", title: "No dry time above freezing in the next 3 days", detail: "The dry hours have air at or below 32°F on this ride, or feel colder than 20°F at 45 mph.", prominent: false, leave: null });
    expect(bestTimeReading(ready({ status: "none", reason: "unknown", candidates: [] }), NOW, NOW, ZONE)).toBeNull();
    expect(bestTimeReading(ready({ status: "none", reason: "dark", candidates: [] }), NOW, NOW, ZONE)).toBeNull();
    expect(bestTimeReading({ status: "loading" }, NOW, NOW, ZONE)).toBeNull();
    expect(bestTimeReading({ status: "unavailable" }, NOW, NOW, ZONE)).toBeNull();
  });
});
