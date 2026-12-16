import { describe, expect, it } from "vitest";

import { solarPositionAt } from "@/application/map/solar-position";
import { moonLight, moonPosition, nextNightSky, upcomingNights } from "@/application/sky/night-sky";

const PHILADELPHIA = { lat: 39.95, lon: -75.17 };
const at = (iso: string) => Date.parse(iso);

describe("the moon", () => {
  it("reads the phases of April 2024 (the eclipse month)", () => {
    expect(moonLight(at("2024-04-08T18:21:00Z")).fraction).toBeLessThan(0.01);
    expect(moonLight(at("2024-04-08T18:21:00Z")).name).toBe("new moon");
    const quarter = moonLight(at("2024-04-15T19:13:00Z"));
    expect(quarter.fraction).toBeCloseTo(0.5, 1);
    expect(quarter).toMatchObject({ waxing: true, name: "first quarter" });
    expect(moonLight(at("2024-04-23T23:49:00Z")).fraction).toBeGreaterThan(0.99);
    expect(moonLight(at("2024-05-01T11:27:00Z"))).toMatchObject({ waxing: false, name: "last quarter" });
    expect(moonLight(at("2024-04-11T03:00:00Z")).name).toBe("waxing crescent");
    expect(moonLight(at("2024-04-27T03:00:00Z")).name).toBe("waning gibbous");
  });

  it("stands where the sun was at totality in Dallas, 8 April 2024", () => {
    const dallas = { lat: 32.78, lon: -96.8 };
    const instant = at("2024-04-08T18:42:00Z");
    const moon = moonPosition(dallas, instant);
    const sun = solarPositionAt(dallas, instant)!;
    // From the earth's centre: parallax keeps the moon within a degree or so of the sun it covers.
    const r = Math.PI / 180;
    const separation = Math.acos(Math.sin(moon.altitude * r) * Math.sin(sun.altitude * r)
      + Math.cos(moon.altitude * r) * Math.cos(sun.altitude * r) * Math.cos((moon.azimuth - sun.azimuth) * r)) / r;
    expect(separation).toBeLessThan(1.5);
  });
});

describe("a night for stars", () => {
  it("is dark from end to end at new moon", () => {
    const night = nextNightSky(PHILADELPHIA, at("2024-04-08T16:00:00Z"))!;
    // Full dark in Philadelphia in early April: about 9 pm to 5 am EDT.
    expect(new Date(night.duskMs).toISOString()).toMatch(/^2024-04-09T0[01]:/);
    expect(new Date(night.dawnMs).toISOString()).toMatch(/^2024-04-09T0[89]:/);
    expect(night.dark).toEqual({ fromMs: night.duskMs, toMs: night.dawnMs });
  });

  it("has no dark at full moon: the moon is up all night", () => {
    const night = nextNightSky(PHILADELPHIA, at("2024-04-23T16:00:00Z"))!;
    expect(night.moon.name).toBe("full moon");
    expect(night.dark).toBeNull();
  });

  it("starts the dark when a bright moon sets", () => {
    const night = nextNightSky(PHILADELPHIA, at("2024-04-18T16:00:00Z"))!;
    expect(night.moon.name).toBe("waxing gibbous");
    expect(night.moonSetMs).not.toBeNull();
    expect(night.dark?.fromMs).toBe(night.moonSetMs);
    expect(night.dark?.toMs).toBe(night.dawnMs);
  });

  it("lists the week's nights, soonest first", () => {
    const nights = upcomingNights(PHILADELPHIA, at("2024-04-08T16:00:00Z"), 7);
    expect(nights).toHaveLength(7);
    for (let index = 1; index < nights.length; index += 1) expect(nights[index]!.duskMs - nights[index - 1]!.duskMs).toBeCloseTo(86_400_000, -6);
  });
});
