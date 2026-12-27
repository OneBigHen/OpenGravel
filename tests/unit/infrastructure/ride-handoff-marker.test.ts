// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { consumeRideHandoff, HANDOFF_MAX_AGE_MS, markRideHandoff, peekRideHandoff, rideHandoffPreview } from "@/infrastructure/storage/ride-handoff-marker";

describe("ride handoff marker", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("only previews the fresh start for the matching session", () => {
    const line = [{ lat: 40, lon: -75 }, { lat: 41, lon: -76 }];
    markRideHandoff(1_000, { sessionId: "ride", line });
    expect(rideHandoffPreview("other", 1_100)).toBeNull();
    expect(rideHandoffPreview("ride", 1_100)).toBe(line);
    expect(rideHandoffPreview("ride", 1_001 + HANDOFF_MAX_AGE_MS)).toBeNull();
    consumeRideHandoff(1_200);
    expect(rideHandoffPreview("ride", 1_300)).toBeNull();
  });

  it("is consumed once, within its window", () => {
    markRideHandoff(1_000);
    expect(consumeRideHandoff(1_500)).toBe(true);
    expect(consumeRideHandoff(1_600)).toBe(false);
  });

  it("does not resume a ride from a stale mark or none at all", () => {
    expect(consumeRideHandoff(5_000)).toBe(false);
    markRideHandoff(1_000);
    expect(consumeRideHandoff(1_000 + HANDOFF_MAX_AGE_MS + 1)).toBe(false);
  });

  it("still starts the ride when the phone sets its clock back after the tap", () => {
    markRideHandoff(100_000);
    expect(peekRideHandoff(98_500)).toBe(true);
    expect(consumeRideHandoff(100_000 - HANDOFF_MAX_AGE_MS - 1)).toBe(false);
  });

  it("can be looked at without using it up", () => {
    markRideHandoff(1_000);
    expect(peekRideHandoff(1_500)).toBe(true);
    expect(consumeRideHandoff(1_600)).toBe(true);
    expect(peekRideHandoff(1_700)).toBe(false);
  });
});
