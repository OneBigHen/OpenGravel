import { describe, expect, it } from "vitest";

import { dirtAfterRain, dirtRainPoints, unpavedMilesOf } from "@/application/weather/dirt-after-rain";

const wet = (inches48h: number | null, hoursSinceRain: number | null = null) => ({ inches48h, hoursSinceRain });

describe("dirt after rain", () => {
  it("says nothing for a route with no real dirt", () => {
    expect(dirtAfterRain([wet(2)], null)).toBeNull();
    expect(dirtAfterRain([wet(2)], 0.3)).toBeNull();
  });

  it("calls a soaking greasy and shows the evidence", () => {
    expect(dirtAfterRain([wet(0.2), wet(0.81, 3)], 9.4)).toEqual({
      condition: "greasy",
      verdict: "Dirt likely greasy",
      detail: "0.8 in of rain in the last 48 h on 9.4 mi of unpaved road · rain 3 h ago",
      partial: false,
      wettestInches: 0.81,
    });
  });

  it("calls a moderate total soft, and fresh light rain damp", () => {
    expect(dirtAfterRain([wet(0.4, 20)], 5)?.verdict).toBe("Dirt may be soft in spots");
    expect(dirtAfterRain([wet(0.1, 2)], 5)).toMatchObject({ condition: "damp", detail: expect.stringContaining("rain 2 h ago") });
    expect(dirtAfterRain([wet(0.3, 0)], 5)?.detail).toContain("rain within the hour");
  });

  it("says dry only when every dirt point was measured", () => {
    expect(dirtAfterRain([wet(0.01), wet(0)], 12)).toMatchObject({ condition: "dry", verdict: "Dirt should be dry", detail: "under 0.1 in of rain in the last 48 h on 12 mi of unpaved road" });
    expect(dirtAfterRain([wet(0.01), wet(null)], 12)).toMatchObject({ condition: "unknown", partial: true, verdict: "Dirt mostly dry where measured" });
  });

  it("never turns no readings into dry", () => {
    expect(dirtAfterRain([wet(null), wet(null)], 4)).toMatchObject({ condition: "unknown", verdict: "Dirt condition unknown", wettestInches: null });
  });

  it("lets one soaked stretch decide, even with others unmeasured", () => {
    expect(dirtAfterRain([wet(null), wet(1.2, 10)], 4)).toMatchObject({ condition: "greasy", partial: true, detail: expect.stringContaining("some dirt unmeasured") });
  });
});

describe("where to ask about the rain", () => {
  const line = [{ lon: -77, lat: 40 }, { lon: -77, lat: 40.1 }, { lon: -77, lat: 40.2 }];

  it("measures the unpaved miles from the shares", () => {
    const runs = [{ kind: "paved", from: 0, to: 0.5 }, { kind: "gravel", from: 0.5, to: 0.75 }, { kind: "dirt", from: 0.75, to: 1 }];
    expect(unpavedMilesOf(runs, 16093.44)).toBeCloseTo(5, 5);
    expect(unpavedMilesOf([], 1000)).toBeNull();
    expect(unpavedMilesOf(undefined, 1000)).toBeNull();
  });

  it("asks at the middle of each unpaved stretch, longest first, in travel order", () => {
    const runs = [
      { kind: "dirt", from: 0, to: 0.1 },
      { kind: "paved", from: 0.1, to: 0.5 },
      { kind: "gravel", from: 0.5, to: 1 },
      { kind: "unknown", from: 0.2, to: 0.3 },
    ];
    const points = dirtRainPoints(line, runs, 1);
    expect(points).toHaveLength(1);
    expect(points[0]!.lat).toBeCloseTo(40.15, 3);
    const both = dirtRainPoints(line, runs);
    expect(both.map((point) => Number(point.lat.toFixed(3)))).toEqual([40.01, 40.15]);
  });
});
