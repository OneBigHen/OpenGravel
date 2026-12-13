import { describe, expect, it } from "vitest";

import { FLYOVER_MAX_MS, FLYOVER_MIN_MS, flyoverDurationMs, flyoverEase, flyoverFrame, flyoverPath, turnToward } from "@/application/map/flyover";

// About 11 km due east, then about 11 km due north.
const ELL = [{ lat: 40, lon: -76 }, { lat: 40, lon: -75.87 }, { lat: 40.1, lon: -75.87 }];

describe("route flyover (owner 2026-12-13)", () => {
  it("needs a real line", () => {
    expect(flyoverPath([])).toBeNull();
    expect(flyoverPath([{ lat: 40, lon: -76 }, { lat: 40, lon: -76 }])).toBeNull();
    expect(flyoverPath(ELL)?.totalMeters).toBeGreaterThan(20_000);
  });

  it("starts at the start, lands at the finish, and eases both ends", () => {
    const path = flyoverPath(ELL)!;
    expect(flyoverFrame(path, 0).center).toEqual(ELL[0]);
    const end = flyoverFrame(path, 1).center;
    expect(end.lat).toBeCloseTo(40.1, 6);
    expect(end.lon).toBeCloseTo(-75.87, 6);
    expect(flyoverEase(0.1)).toBeLessThan(0.1);
    expect(flyoverEase(0.9)).toBeGreaterThan(0.9);
    expect(flyoverEase(0.5)).toBeCloseTo(0.5, 6);
  });

  it("faces along the road, and turns into the bend ahead before reaching it", () => {
    const path = flyoverPath(ELL)!;
    expect(flyoverFrame(path, 0.05).bearing).toBeCloseTo(90, 0);
    expect(flyoverFrame(path, 0.95).bearing).toBeCloseTo(0, 0);
    // Just before the corner, the camera already looks up the next leg.
    const corner = path.cumulative[1]! / path.totalMeters;
    let progress = 0;
    while (flyoverEase(progress) < corner - 300 / path.totalMeters) progress += 0.001;
    expect(flyoverFrame(path, progress).bearing).toBeLessThan(80);
  });

  it("turns the short way round, a little at a time", () => {
    expect(turnToward(350, 10, 5)).toBe(355);
    expect(turnToward(10, 350, 5)).toBe(5);
    expect(turnToward(90, 92, 5)).toBe(92);
  });

  it("lasts long enough to see and short enough to watch", () => {
    expect(flyoverDurationMs(flyoverPath(ELL)!)).toBe(FLYOVER_MIN_MS);
    expect(flyoverDurationMs(flyoverPath([{ lat: 40, lon: -76 }, { lat: 41.5, lon: -76 }])!)).toBe(FLYOVER_MAX_MS);
  });
});
