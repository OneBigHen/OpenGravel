import { describe, expect, it } from "vitest";

import { dirtAfterRain, dirtRainPoints, unpavedMilesOf } from "@/application/weather/dirt-after-rain";

const wet = (inches48h: number | null, hoursSinceRain: number | null = null) => ({ inches48h, hoursSinceRain });
/** A reading with the ground measured: `frozenHours7d` frozen this week, `soilNowC` now. */
const ground = (inches48h: number, frozenHours7d: number, soilNowC: number, hoursSinceRain: number | null = null, hoursSinceFrozen: number | null = frozenHours7d > 0 ? 14 : null) =>
  ({ inches48h, hoursSinceRain, frozenHours7d, soilNowC, hoursSinceFrozen });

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
    expect(dirtAfterRain([ground(0.01, 0, 8), ground(0, 3, 6)], 12)).toMatchObject({ condition: "dry", verdict: "Dirt should be dry", detail: "under 0.1 in of rain in the last 48 h on 12 mi of unpaved road" });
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

describe("mud-season thaw", () => {
  it("calls ground that froze a day or more this week and is above freezing now a thaw, rain or not", () => {
    expect(dirtAfterRain([ground(0, 60, 1.6), ground(0, 0, 5)], 7.2)).toEqual({
      condition: "thawing",
      verdict: "Mud season: dirt thawing, expect soft ruts",
      detail: "Ground frozen 2.5 days this week, thawed 14 h ago on 7.2 mi of unpaved road",
      partial: false,
      wettestInches: 0,
    });
    expect(dirtAfterRain([ground(0.2, 30, 2)], 5)?.detail).toBe("Ground frozen a day this week, thawed 14 h ago on 5.0 mi of unpaved road · 0.2 in of rain in 48 h");
  });

  it("outranks soft and damp, but a soaking still reads greasy with the thaw as evidence", () => {
    expect(dirtAfterRain([ground(0.4, 48, 3, 2)], 5)?.condition).toBe("thawing");
    expect(dirtAfterRain([ground(1, 48, 3, 2)], 5)).toMatchObject({ condition: "greasy", detail: expect.stringContaining("ground thawing after 2 days frozen") });
  });

  it("does not call one cold night a thaw", () => {
    expect(dirtAfterRain([ground(0, 10, 4)], 5)?.condition).toBe("dry");
  });

  it("says frozen, never firm, when all the dirt is still frozen, and warns of ice where it was wet", () => {
    expect(dirtAfterRain([ground(0, 100, -1.5, null, 0), ground(0, 90, -0.2, null, 0)], 5)).toMatchObject({ condition: "frozen", verdict: "Dirt frozen", detail: "Ground below freezing on 5.0 mi of unpaved road · frost or ice possible" });
    expect(dirtAfterRain([ground(0.1, 100, -1, null, 0)], 5)?.detail).toContain("wet spots may be ice");
  });

  it("keeps the ice warning when light rain just fell on frozen dirt", () => {
    expect(dirtAfterRain([ground(0.1, 100, -2, 2, 0)], 5)).toMatchObject({ condition: "frozen", detail: expect.stringContaining("rain 2 h ago · wet spots may be ice") });
  });

  it("does not call a thaw that finished days ago thawing now", () => {
    expect(dirtAfterRain([ground(0, 30, 8, null, 140)], 5)?.condition).toBe("dry");
    expect(dirtAfterRain([ground(0, 30, 8, null, 50)], 5)?.detail).toContain("thawed 2 days ago");
    expect(dirtAfterRain([ground(0, 30, 0.1, null, 0)], 5)?.detail).toContain("thawing now");
  });

  it("calls real rain on ground frozen now ice, not mud", () => {
    expect(dirtAfterRain([ground(0.9, 80, -2, 12), ground(0.4, 70, -1)], 5)).toMatchObject({ condition: "icy", verdict: "Dirt frozen, wet spots likely ice", detail: expect.stringContaining("ground below freezing now") });
    // One stretch already thawed: that one is mud.
    expect(dirtAfterRain([ground(0.9, 80, -2, 12), ground(0.4, 70, 1)], 5)?.condition).toBe("greasy");
  });

  it("never calls dirt dry while the ground temperature is unmeasured", () => {
    expect(dirtAfterRain([wet(0), ground(0, 0, 6)], 5)).toMatchObject({ condition: "unknown", verdict: "Dirt dry of rain", partial: true, detail: expect.stringContaining("ground temperature unmeasured") });
  });
});
