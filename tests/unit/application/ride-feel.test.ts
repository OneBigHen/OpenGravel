import { describe, expect, it } from "vitest";

import { rideFeel, ridingSpeedMph, windChillF } from "@/application/weather/ride-feel";

const at = (mile: number, tempF: number | null) => ({ mile, eta: null, tempF });

describe("wind chill at riding speed", () => {
  it("matches the NWS chart", () => {
    // NWS chart: 40°F at 40 mph reads 27°F; 20°F at 30 mph reads 1°F.
    expect(Math.round(windChillF(40, 40))).toBe(27);
    expect(Math.round(windChillF(20, 30))).toBe(1);
  });

  it("is the air itself when still, and above 65°F", () => {
    expect(windChillF(40, 2)).toBe(40);
    expect(windChillF(72, 60)).toBe(72);
  });

  it("never reads warmer than the air", () => {
    for (const temp of [50, 55, 60, 65]) expect(windChillF(temp, 3.5)).toBeLessThanOrEqual(temp);
  });
});

describe("riding speed", () => {
  it("is the route's average, to 5 mph, never under 40 nor over 70", () => {
    expect(ridingSpeedMph(80_467, 3600)).toBe(50); // 50 mi in an hour
    expect(ridingSpeedMph(160_934, 3600)).toBe(70); // 100 mph average is not a ride speed
    expect(ridingSpeedMph(40_000, 3600)).toBe(40); // a 25 mph average still meets 40 mph air on the open road
    expect(ridingSpeedMph(0, 3600)).toBeNull();
    expect(ridingSpeedMph(10_000, null)).toBeNull();
  });
});

describe("what to wear", () => {
  it("dresses for the coldest felt point and says where", () => {
    expect(rideFeel([at(0, 54), at(12, 51), at(24, 48), at(36, 53)], 45)).toEqual({
      tier: "cold",
      title: "Dress for 38°F",
      detail: "48°F air feels like about 38°F at 45 mph near mile 24 · heated or thermal layer, winter gloves",
      feelsF: 38,
      speedMph: 45,
      prominent: true,
    });
  });

  it("calls 38°F air at 45 mph freezing: heated gear", () => {
    expect(rideFeel([at(0, 41), at(20, 38)], 45)).toMatchObject({ tier: "freezing", title: "Dress for 23°F", prominent: true });
  });

  it("calls a cool afternoon a mid-layer ride", () => {
    const feel = rideFeel([at(0, 66), at(10, 64)], 40)!;
    expect(feel.tier).toBe("cool");
    expect(feel.title).toBe("Dress for 60°F");
    expect(feel.prominent).toBe(false);
  });

  it("calls warm air mesh weather and real heat a hot ride", () => {
    expect(rideFeel([at(0, 82), at(10, 84)], 45)).toMatchObject({ tier: "warm", title: "Mesh weather", prominent: false });
    expect(rideFeel([at(0, 88), at(10, 93)], 45)).toMatchObject({ tier: "hot", title: "Hot ride, up to 93°F", prominent: true });
  });

  it("never lets a hot afternoon hide a cold start", () => {
    const feel = rideFeel([at(0, 45), at(40, 91)], 45)!;
    expect(feel.tier).toBe("cold");
    expect(feel.title).toBe("Dress for 33°F");
    expect(feel.detail).toBe("45°F air feels like about 33°F at 45 mph at the start · heated or thermal layer, winter gloves · warms to 91°F later, wear layers you can shed");
    expect(feel.prominent).toBe(true);
  });

  it("says where measured when some samples are missing, and nothing when most are", () => {
    expect(rideFeel([at(0, 40), at(10, null)], 45)?.detail).toContain("where measured");
    expect(rideFeel([at(0, 40), at(10, null), at(20, null)], 45)).toBeNull();
    expect(rideFeel([at(0, 40)], null)).toBeNull();
    expect(rideFeel([], 45)).toBeNull();
  });
});
