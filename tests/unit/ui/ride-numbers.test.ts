import { describe, expect, it } from "vitest";

import { clockLength, measuredSurface, storedSurface } from "@/ui/next/ride-numbers";

describe("the numbers on a ride's card", () => {
  it("never drops the miles nobody measured", () => {
    // QA 2026-12-22: Hermy's to the Gas Stop said "15 mi unpaved" and left out its 25 unknown miles.
    expect(storedSurface("Mixed · 15 mi unpaved · 25 mi unknown")).toEqual({ value: "15", unit: "mi unpaved, 25\u00a0unknown" });
    expect(storedSurface("Paved · 3.2 mi unknown")).toEqual({ value: null, unit: "paved, 3.2 mi unknown" });
    expect(measuredSurface(1.2, 6.4)).toEqual({ value: "1.2", unit: "mi gravel, 6.4\u00a0unknown" });
    expect(measuredSurface(0, 6)).toEqual({ value: null, unit: "paved where known" });
    expect(measuredSurface(0, undefined).unit).toBe("paved where known");
  });
  it("says unknown when nobody measured anything", () => {
    for (const none of [null, "", " "]) expect(storedSurface(none)).toEqual({ value: null, unit: "surface unknown" });
    expect(measuredSurface(null, 0)).toEqual({ value: null, unit: "surface unknown" });
  });
  it("keeps the plain cases short", () => {
    expect(storedSurface("Mostly paved · 1 mi gravel")).toEqual({ value: "1", unit: "mi gravel" });
    expect(storedSurface("Paved")).toEqual({ value: null, unit: "paved" });
    expect(measuredSurface(24.4, 0.2)).toEqual({ value: "24", unit: "mi gravel" });
    expect(measuredSurface(0, 0)).toEqual({ value: null, unit: "all paved" });
    expect([clockLength(8100), clockLength(2700)]).toEqual([{ value: "2:15", unit: "h" }, { value: "45", unit: "min" }]);
  });
});
