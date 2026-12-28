import { describe, expect, it } from "vitest";

import { readoutPages } from "@/application/ride-metrics/strip";
import { createFreeRideTelemetry } from "@/application/ride-session/free-ride-telemetry";
import type { RideSessionState } from "@/domain/ride-session/types";

const live = { recording: false, liveTelemetry: true };

describe("the pages of readouts a swipe goes through", () => {
  it("starts with the rider's own three and never shows the same page twice", () => {
    const own = ["elevation.current", "route.distanceRemaining", "route.eta"] as const;
    expect(readoutPages(own, "guided", live)).toEqual([
      own,
      ["speed.max", "speed.average", "time.moving"],
      ["elevation.current", "elevation.gain", "elevation.loss"],
      ["route.timeRemaining", "context.daylightRemaining", "heading"],
    ]);
  });

  it("offers no page it cannot fill", () => {
    const pages = readoutPages(["heading", "route.eta", "gps.accuracy"], "guided", { recording: false });
    expect(pages.flat()).not.toContain("speed.max");
    expect(pages.flat()).not.toContain("speed.current");
  });
});

describe("a guided ride's own numbers", () => {
  const guided = { sessionId: "ride-1", activity: "guided", resumeActivity: null, recordingId: null, pausedDurationMs: 0 } as unknown as RideSessionState;

  it("are kept only by the fold that follows any ride, so a guided ride never looks like a Free Ride to save", () => {
    expect(createFreeRideTelemetry().snapshot(guided)).toBeNull();
    expect(createFreeRideTelemetry({ starts: "any-ride" }).snapshot(guided)).not.toBeNull();
  });

  it("give way to a recording", () => {
    expect(createFreeRideTelemetry({ starts: "any-ride" }).snapshot({ ...guided, recordingId: "rec" } as RideSessionState)).toBeNull();
  });
});
