import { describe, expect, it } from "vitest";

import {
  APPROACH_MIN_METERS,
  APPROACH_STORAGE_KEY,
  APPROACH_TTL_MS,
  approachLabel,
  clearApproach,
  distanceToRideStartMeters,
  hasApproach,
  needsApproach,
  PREVIEW_APPROACH_TTL_MS,
  peekApproach,
  requestApproach,
  settleAutoStart,
  STARTING_MS,
  startingFor,
  startingLine,
  takeApproach,
  toStartLine,
  type ApproachStorage,
} from "@/application/ride-session/approach-request";

function memory(): ApproachStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

describe("ride to the start", () => {
  it("shows the library line only during its own start without storing coordinates", () => {
    const storage = memory();
    const preview = [{ lat: 40, lon: -75 }, { lat: 41, lon: -76 }];
    requestApproach("library", { storage, now: 100, preview });
    expect(startingLine({ storage, now: 101 })).toBe(preview);
    expect(storage.getItem(APPROACH_STORAGE_KEY)).not.toContain("lat");
    expect(startingLine({ storage, now: 100 + STARTING_MS })).toBeNull();
    settleAutoStart("library", { storage, now: 102 });
    expect(startingLine({ storage, now: 103 })).toBeNull();
  });

  it("offers the action only when the start is more than about 2 miles away", () => {
    expect(needsApproach(APPROACH_MIN_METERS - 1)).toBe(false);
    expect(needsApproach(APPROACH_MIN_METERS + 1)).toBe(true);
    expect(needsApproach(Number.NaN)).toBe(false);
    expect(approachLabel(1_000)).toBeNull();
  });

  it("a ride started on its own page is on its way to the ride screen for a moment only", () => {
    const storage = memory();
    expect(startingFor({ storage, now: 0 })).toBe(0);
    requestApproach("ride-1", { storage, now: 1_000 });
    expect(startingFor({ storage, now: 1_000 })).toBe(STARTING_MS);
    expect(startingFor({ storage, now: 1_000 + STARTING_MS })).toBe(0);
    // Refused, it waits for the rider's own Start: the home shows itself.
    requestApproach("ride-1", { storage, now: 1_500, autoStart: false });
    expect(startingFor({ storage, now: 1_600 })).toBe(0);
  });

  it("starts by itself once: going back to the map does not start it again, and the way to the start is kept", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 0, meters: 40 * 1609.344 });
    settleAutoStart("ride-2", { storage, now: 1 });
    expect(peekApproach("ride-1", { storage, now: 1 })).toBe(true);
    settleAutoStart("ride-1", { storage, now: 2 });
    expect(peekApproach("ride-1", { storage, now: 3 })).toBe(false);
    expect(toStartLine("ride-1", { storage, now: 3 })).toBe("40 mi to the start");
    expect(takeApproach({ storage, now: 3, rideId: "ride-1" })).toBe(true);
  });

  it("says how far this ride's start is, and keeps it when Start is refused and asked again", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 0, autoStart: false, meters: 69 * 1609.344 });
    expect(toStartLine("ride-1", { storage, now: 1 })).toBe("70 mi to the start");
    requestApproach("ride-1", { storage, now: 2, autoStart: false });
    expect(toStartLine("ride-1", { storage, now: 3 })).toBe("70 mi to the start");
    expect(toStartLine("ride-2", { storage, now: 3 })).toBeNull();
    requestApproach("ride-2", { storage, now: 4 });
    expect(toStartLine("ride-2", { storage, now: 5 })).toBeNull();
    expect(toStartLine("ride-1", { storage: null })).toBeNull();
  });

  it("says the distance in miles a rider would say", () => {
    expect(approachLabel(40 * 1609.344)).toBe("Ride to the start · 40 mi");
    expect(approachLabel(3.6 * 1609.344)).toBe("Ride to the start · 4 mi");
    expect(approachLabel(12.4 * 1609.344)).toBe("Ride to the start · 12 mi");
    expect(approachLabel(69 * 1609.344)).toBe("Ride to the start · 70 mi");
  });

  it("measures a fixture ride that starts about 40 miles away", () => {
    const rider = { lon: -75.4, lat: 40.6 };
    const start = { lon: -75.4, lat: 41.18 };
    const miles = distanceToRideStartMeters(rider, start) / 1609.344;
    expect(miles).toBeGreaterThan(38);
    expect(miles).toBeLessThan(42);
    expect(approachLabel(distanceToRideStartMeters(rider, start))).toMatch(/^Ride to the start · (39|40|41) mi$/);
  });

  it("carries the decision to the ride screen once, for the ride named", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 1_000 });
    expect(peekApproach("ride-2", { storage, now: 2_000 })).toBe(false);
    expect(peekApproach("ride-1", { storage, now: 2_000 })).toBe(true);
    // Peeking keeps it: the ride screen is what uses it up.
    expect(peekApproach("ride-1", { storage, now: 2_000 })).toBe(true);
    expect(takeApproach({ storage, now: 3_000 })).toBe(true);
    expect(takeApproach({ storage, now: 3_000 })).toBe(false);
  });

  it("lets a tap that was never followed through go stale", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 0 });
    expect(takeApproach({ storage, now: APPROACH_TTL_MS + 1 })).toBe(false);
    expect(storage.data.has(APPROACH_STORAGE_KEY)).toBe(false);
  });

  it("can be cleared when the rider is already at the start", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 0 });
    clearApproach({ storage });
    expect(takeApproach({ storage, now: 1 })).toBe(false);
  });

  it("does nothing without storage", () => {
    requestApproach("ride-1", { storage: null });
    expect(peekApproach("ride-1", { storage: null })).toBe(false);
    expect(takeApproach({ storage: null })).toBe(false);
  });

  it("Ride this from far away waits for the rider's own Start, then still rides from here", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 1_000, autoStart: false });
    // The planner does not start it by itself: the rider looks first.
    expect(peekApproach("ride-1", { storage, now: 2_000 })).toBe(false);
    // The ride screen still knows the ride is to be ridden from its start,
    // long after the ten minutes a "Ride to the start" note lasts.
    const later = 1_000 + APPROACH_TTL_MS + 60_000;
    expect(hasApproach("ride-1", { storage, now: later })).toBe(true);
    expect(hasApproach("ride-2", { storage, now: later })).toBe(false);
    // Another ride never uses it up.
    expect(takeApproach({ storage, now: later, rideId: "ride-2" })).toBe(false);
    expect(takeApproach({ storage, now: later, rideId: "ride-1" })).toBe(true);
    expect(hasApproach("ride-1", { storage, now: later })).toBe(false);
  });

  it("a Ride this note goes stale after a few hours", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 0, autoStart: false });
    expect(hasApproach("ride-1", { storage, now: PREVIEW_APPROACH_TTL_MS + 1 })).toBe(false);
  });

  it("a note written before this change still starts the ride by itself", () => {
    const storage = memory();
    storage.setItem(APPROACH_STORAGE_KEY, JSON.stringify({ rideId: "ride-1", requestedAt: 1_000 }));
    expect(peekApproach("ride-1", { storage, now: 2_000 })).toBe(true);
  });
});
