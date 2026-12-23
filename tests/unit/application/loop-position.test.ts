import { describe, expect, it } from "vitest";

import { nextPassAlong, projectAlong, riderAlong, type LngLat } from "@/application/map-layers";

const KM = 1 / 111.195;
/** Out east 2 km, round a 10 km square, home on the same road, a lane's width off. */
const LOLLIPOP: readonly LngLat[] = [[0, 0], [2 * KM, 0], [2 * KM, 10 * KM], [12 * KM, 10 * KM], [12 * KM, 0.00005], [2 * KM, 0.00005], [0, 0.00005]];
const TOTAL = 2 + 10 + 10 + 10 + 10 + 2;

describe("where a loop's rider is", () => {
  it("is the start, not the finish, when both are the same door", () => {
    // A metre nearer the way home: the nearest spot alone would say the ride is over.
    const door: LngLat = [0, 0.00005];
    expect(projectAlong(LOLLIPOP, door).alongMeters / 1000).toBeCloseTo(TOTAL, 0);
    expect(riderAlong(LOLLIPOP, door, null)).toBeLessThan(50);
  });
  it("is what the navigation matched, when it knows", () => {
    expect(riderAlong(LOLLIPOP, [0, 0], 43_900)).toBe(43_900);
  });
  it("counts the next time the road goes by a place, once out and once home", () => {
    const pump: LngLat = [1 * KM, 0.0004];
    expect(nextPassAlong(LOLLIPOP, pump, 0).alongMeters / 1000).toBeCloseTo(1, 1);
    expect(nextPassAlong(LOLLIPOP, pump, 5_000).alongMeters / 1000).toBeCloseTo(TOTAL - 1, 1);
    // All of it behind: the nearest spot, which the caller reads as passed.
    expect(nextPassAlong(LOLLIPOP, pump, 43_900).alongMeters / 1000).toBeLessThan(43.9);
  });
});
