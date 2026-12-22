import { describe, expect, it } from "vitest";

import { tomTomHours } from "@/infrastructure/geocoding/tomtom-hours";

const time = (date: string, hour: number) => ({ date, hour, minute: 0 });
const poi = (categories: readonly string[], ranges: readonly (readonly [string, number, string, number])[], brands: readonly string[] = []) => ({
  timeZone: { ianaId: "America/New_York" },
  categories,
  ...(brands.length === 0 ? {} : { brands: brands.map((name) => ({ name })) }),
  openingHours: { timeRanges: ranges.map(([d1, h1, d2, h2]) => ({ startTime: time(d1, h1), endTime: time(d2, h2) })) },
});
const NONSTOP = [["2026-12-22", 0, "2026-12-29", 0]] as const;

describe("TomTom opening hours", () => {
  it("does not believe a small restaurant that never closes", () => {
    expect(tomTomHours(poi(["italian", "restaurant"], NONSTOP))).toEqual({});
    expect(tomTomHours(poi(["café/pub"], NONSTOP))).toEqual({});
  });

  it("keeps nonstop hours for fuel, and for a chain that runs all night", () => {
    expect(tomTomHours(poi(["petrol station"], NONSTOP)).hours).toBeDefined();
    expect(tomTomHours(poi(["petrol station", "restaurant"], NONSTOP)).hours).toBeDefined();
    expect(tomTomHours(poi(["restaurant"], NONSTOP, ["Denny's"])).hours).toBeDefined();
  });

  it("keeps a real schedule, late nights included", () => {
    expect(tomTomHours(poi(["restaurant"], [["2026-12-22", 8, "2026-12-23", 3]])).hours?.ranges).toEqual([["2026-12-22T08:00", "2026-12-23T03:00"]]);
  });
});
