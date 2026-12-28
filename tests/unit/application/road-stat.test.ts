import { describe, expect, it } from "vitest";

import { leanFor, roadStat, type RoadStatInput } from "@/application/ride-metrics/road-stat";
import type { Bend } from "@/application/ride-session/curves-ahead";

const bend = (startMeters: number): Bend => ({ startMeters, endMeters: startMeters + 60, direction: "left", turnDegrees: 90, radiusMeters: 40, severity: "tight" });
const say = (over: Partial<RoadStatInput>) => roadStat({ bends: [], alongMeters: 0, ridden: null, altitudeMeters: null, units: "imperial", ...over });

describe("the Road slot", () => {
  it("works out lean from speed and radius, and says nothing outside what a road bike does", () => {
    // 15 m/s round 40 m: atan(225 / 392) = 29.9°.
    expect(leanFor(40, 15)).toBe(30);
    expect(leanFor(40, 3)).toBeNull();
    expect(leanFor(15, 25)).toBeNull();
    expect(leanFor(0, 10)).toBeNull();
  });

  it("shows the lean just after the bend, as an estimate, and never in it", () => {
    const ridden = { bend: bend(100), speedMps: 15 };
    expect(say({ ridden, alongMeters: 130 })).toBeNull();
    expect(say({ ridden, alongMeters: 170 })).toMatchObject({ kind: "lean", value: "30°", caption: "Lean, est." });
    expect(say({ ridden, alongMeters: 400 })).toBeNull();
  });

  it("says how far the twisties are", () => {
    const far = [bend(8_047), bend(8_300), bend(8_600)];
    expect(say({ bends: far })).toMatchObject({ kind: "to-bends", value: "5.0", unit: "mi" });
    expect(say({ bends: far, units: "metric" })).toMatchObject({ value: "8.0", unit: "km" });
  });

  it("falls back to elevation, and to nothing when that is unknown", () => {
    expect(say({ altitudeMeters: 700 })).toMatchObject({ kind: "elevation", value: "2,300", unit: "ft" });
    expect(say({ alongMeters: null, bends: [bend(10), bend(90)] })).toBeNull();
  });
});
