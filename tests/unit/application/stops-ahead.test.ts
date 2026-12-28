import { describe, expect, it } from "vitest";

import {
  distanceToStop,
  glanceCard,
  stopCardDetail,
  overOnArrival,
  placeOnRide,
  remainingLine,
  shouldAsk,
  stopAheadText,
  type LastAsk,
} from "@/application/ride-session/stops-ahead";

const here = { lon: -75, lat: 40 };
/** About 0.69 miles north per step of 0.01 degrees. */
const north = (steps: number) => ({ lon: -75, lat: 40 + steps * 0.01 });
const line = Array.from({ length: 101 }, (_, i) => north(i));
const last = (over: Partial<LastAsk> = {}): LastAsk => ({ atMs: 0, position: here, again: { afterMiles: 5, afterSeconds: 600 }, ...over });

describe("when to ask", () => {
  it("asks at the start of a ride", () => {
    expect(shouldAsk({ nowMs: 0, position: here, last: null })).toBe(true);
  });
  it("waits for the distance or the time, whichever comes first", () => {
    expect(shouldAsk({ nowMs: 120_000, position: north(6), last: last() })).toBe(false);
    expect(shouldAsk({ nowMs: 120_000, position: north(8), last: last() })).toBe(true);
    expect(shouldAsk({ nowMs: 600_000, position: here, last: last() })).toBe(true);
  });
  it("never asks more often than every 40 seconds", () => {
    const eager = last({ again: { afterMiles: 0.1, afterSeconds: 1 } });
    expect(shouldAsk({ nowMs: 39_999, position: north(50), last: eager })).toBe(false);
    expect(shouldAsk({ nowMs: 40_000, position: north(50), last: eager })).toBe(true);
  });
});

describe("where an answered place is now", () => {
  const stop = north(20);
  const on = placeOnRide(line, stop, 0)!;
  const at = (riderAlongMeters: number) => distanceToStop({ position: here, headingDegrees: null, stop, riderAlongMeters, onRide: on, closestMeters: null });

  it("counts down along the route from the rider", () => {
    const first = at(0);
    const nearer = at(on.along / 2);
    expect(first).toMatchObject({ passed: false });
    expect(!nearer.passed && !first.passed && nearer.meters).toBeCloseTo(on.along / 2, -1);
  });
  it("drops a place gone by", () => {
    expect(at(on.along + 400)).toEqual({ passed: true });
    expect(placeOnRide(line, stop, on.along + 2_000)!.along).toBeGreaterThan(on.along);
  });
  it("does not place what is far off the route", () => {
    expect(placeOnRide(line, { lon: -74, lat: 40.2 }, 0)).toBeNull();
  });
  it("on a free ride, drops what is behind or left behind", () => {
    const free = (headingDegrees: number | null, closestMeters: number | null) =>
      distanceToStop({ position: here, headingDegrees, stop, riderAlongMeters: null, onRide: null, closestMeters });
    expect(free(0, null)).toMatchObject({ passed: false });
    expect(free(180, null)).toEqual({ passed: true });
    expect(free(null, 100)).toEqual({ passed: true });
  });
  it("sends only the ride still to come", () => {
    const rest = remainingLine(line, on.along);
    expect(rest[0]!.lat).toBeGreaterThan(40.18);
    expect(rest.at(-1)).toEqual(line.at(-1));
    expect(remainingLine(line, null)).toBe(line);
  });
});

describe("what the line says", () => {
  const stop = { name: "Farmers market", text: "On until 1 PM" };
  it("words the distance", () => {
    expect(stopAheadText(stop, 9.2 * 1609.344)).toBe("Farmers market in 9 mi · On until 1 PM");
    expect(stopAheadText(stop, 800)).toBe("Farmers market in under 1 mi · On until 1 PM");
    expect(stopAheadText(stop, 100)).toBe("Farmers market just ahead · On until 1 PM");
  });
  it("knows when it will be over before the rider gets there", () => {
    const now = Date.parse("2027-01-02T17:30:00Z");
    const ends = { endsAt: "2027-01-02T18:00:00Z" };
    expect(overOnArrival(ends, 5 * 1609.344, now)).toBe(false);
    expect(overOnArrival(ends, 40 * 1609.344, now)).toBe(true);
    expect(overOnArrival({ endsAt: null }, 40 * 1609.344, now)).toBe(false);
  });
});

describe("when the card is on the map", () => {
  const MILE = 1609.344;
  const ask = (over: Partial<Parameters<typeof glanceCard>[0]> = {}) =>
    glanceCard({ nowMs: 1_000_000, id: "a", meters: 9 * MILE, last: null, had: false, ...over });

  it("is only for a stop 1 to 15 miles away", () => {
    expect(ask({ meters: 0.9 * MILE })).toBeNull();
    expect(ask({ meters: MILE })).toBe("start");
    expect(ask({ meters: 15 * MILE })).toBe("start");
    expect(ask({ meters: 15.1 * MILE })).toBeNull();
  });
  it("lasts 25 seconds", () => {
    expect(ask({ last: { id: "a", atMs: 1_000_000 - 24_999 }, had: true })).toBe("keep");
    expect(ask({ last: { id: "a", atMs: 1_000_000 - 25_000 }, had: true })).toBeNull();
  });
  it("comes once per place, however long ago", () => {
    expect(ask({ had: true, last: { id: "b", atMs: 0 } })).toBeNull();
  });
  it("comes at most once every ten minutes", () => {
    expect(ask({ last: { id: "b", atMs: 1_000_000 - 599_999 } })).toBeNull();
    expect(ask({ last: { id: "b", atMs: 1_000_000 - 600_000 } })).toBe("start");
  });
  it("offers an outdoor place at most once every thirty minutes, and one that is open sooner", () => {
    const NOW = 10_000_000;
    const last = { id: "b", atMs: NOW - 700_000 };
    expect(ask({ nowMs: NOW, last, openAir: true, lastOpenAirMs: last.atMs })).toBeNull();
    expect(ask({ nowMs: NOW, last, openAir: false, lastOpenAirMs: last.atMs })).toBe("start");
    expect(ask({ nowMs: NOW, last, openAir: true, lastOpenAirMs: NOW - 1_800_000 })).toBe("start");
    expect(ask({ nowMs: NOW, last: { id: "a", atMs: NOW - 5_000 }, had: true, openAir: true, lastOpenAirMs: NOW - 5_000 })).toBe("keep");
  });
  it("says miles and the provider's words", () => {
    expect(stopCardDetail({ text: "On until 1 PM" }, 9.2 * MILE)).toBe("9 mi · On until 1 PM");
  });
});
