import { describe, expect, it } from "vitest";

import { IN_FULL_LEAF, dayOfYear, leafSeason } from "@/application/map/leaf-season";

const SHENANDOAH = { lat: 38.6, lon: -78.3 };
const on = (month: number, day: number, metres?: number) => leafSeason(dayOfYear(new Date(2026, month - 1, day)), SHENANDOAH, metres);

describe("leaves by the time of year", () => {
  it("is bare in winter, full in summer, and always adds up to one wood", () => {
    expect(on(12, 29)).toEqual([1, 0, 0, 0]);
    expect(on(1, 15)).toEqual([1, 0, 0, 0]);
    expect(on(7, 1)).toEqual([0, 0, 1, 0]);
    expect(on(10, 25)[3]).toBeGreaterThan(0.6);
    for (let day = 1; day <= 366; day += 1) {
      const shares = leafSeason(day, SHENANDOAH, 900);
      expect(Math.min(...shares)).toBeGreaterThanOrEqual(0);
      expect(shares.reduce((sum, share) => sum + share)).toBeCloseTo(1, 6);
    }
  });

  it("comes later up a mountain in spring, and turns earlier there in autumn", () => {
    expect(on(4, 15, 1_100)[0]).toBeGreaterThan(on(4, 15, 100)[0]);
    expect(on(10, 1, 1_100)[3]).toBeGreaterThan(on(10, 1, 100)[3]);
  });

  it("leaves woods it was not worked out for as the photo shows them", () => {
    expect(leafSeason(15, { lat: 27, lon: -81 })).toBe(IN_FULL_LEAF);
    expect(leafSeason(15, { lat: 40, lon: -105 })).toBe(IN_FULL_LEAF);
  });
});
