import { describe, expect, it } from "vitest";

import { solarPositionAt } from "@/application/map/solar-position";
import { angleBetween, compassWord, headingDegrees, skyHidesSun, sunGlareAlong, sunGlareWords } from "@/application/weather/sun-glare";
import type { Coordinate } from "@/domain/ride/types";

const START: Coordinate = { lon: -75.99, lat: 40.634 }; // Hawk Mountain
// 3:55 pm EST on 14 Dec 2026: the sun is low in the southwest (sunset about 4:37 pm).
const LOW_SUN_MS = Date.parse("2026-12-14T20:55:00Z");
const NOON_MS = Date.parse("2026-12-14T17:00:00Z");
const NIGHT_MS = Date.parse("2026-12-15T01:00:00Z");

/** A straight line of `km` heading `bearing` from `start`, one vertex every 100 m. */
function line(start: Coordinate, bearing: number, km: number): Coordinate[] {
  const points: Coordinate[] = [];
  const radius = 6_371_008.8;
  const theta = bearing * Math.PI / 180;
  const lat1 = start.lat * Math.PI / 180;
  const lon1 = start.lon * Math.PI / 180;
  for (let meters = 0; meters <= km * 1000; meters += 100) {
    const delta = meters / radius;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta));
    const lon2 = lon1 + Math.atan2(Math.sin(theta) * Math.sin(delta) * Math.cos(lat1), Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2));
    points.push({ lat: lat2 * 180 / Math.PI, lon: lon2 * 180 / Math.PI });
  }
  return points;
}

const sun = solarPositionAt(START, LOW_SUN_MS)!;

describe("sun glare geometry", () => {
  it("measures headings and angles the way a compass does", () => {
    expect(Math.round(headingDegrees(START, { lon: START.lon, lat: START.lat + 0.1 }))).toBe(0);
    expect(Math.round(headingDegrees(START, { lon: START.lon - 0.1, lat: START.lat }))).toBe(270);
    expect(angleBetween(350, 10)).toBe(20);
    expect(angleBetween(90, 270)).toBe(180);
    expect(compassWord(268)).toBe("west");
    expect(compassWord(226)).toBe("southwest");
  });

  it("the test sun really is low in the southwest", () => {
    expect(sun.altitude).toBeGreaterThan(2);
    expect(sun.altitude).toBeLessThan(12);
    expect(sun.azimuth).toBeGreaterThan(220);
    expect(sun.azimuth).toBeLessThan(245);
  });
});

describe("low sun along a ride", () => {
  it("finds the whole stretch when the road points at a low sun", () => {
    // 15 km at 45 km/h = 20 minutes straight into the sun.
    const glare = sunGlareAlong({ line: line(START, sun.azimuth, 15), departureMs: LOW_SUN_MS, durationSeconds: 1200 })!;
    expect(glare.ahead).toHaveLength(1);
    expect(glare.behind).toHaveLength(0);
    expect(glare.aheadSeconds).toBeGreaterThan(1100);
    expect(glare.ahead[0]!.fromMeters).toBe(0);
  });

  it("calls the same road ridden the other way 'behind you'", () => {
    const glare = sunGlareAlong({ line: line(START, (sun.azimuth + 180) % 360, 15), departureMs: LOW_SUN_MS, durationSeconds: 1200 })!;
    expect(glare.ahead).toHaveLength(0);
    expect(glare.behind).toHaveLength(1);
  });

  it("says nothing for a road heading across the sun", () => {
    const glare = sunGlareAlong({ line: line(START, (sun.azimuth + 90) % 360, 15), departureMs: LOW_SUN_MS, durationSeconds: 1200 })!;
    expect(glare.ahead).toHaveLength(0);
    expect(glare.behind).toHaveLength(0);
  });

  it("a December noon sun is too high to blind, and a night ride has no sun", () => {
    const toward = (ms: number) => solarPositionAt(START, ms)!.azimuth;
    expect(sunGlareAlong({ line: line(START, toward(NOON_MS), 15), departureMs: NOON_MS, durationSeconds: 1200 })!.ahead).toHaveLength(0);
    expect(sunGlareAlong({ line: line(START, 240, 15), departureMs: NIGHT_MS, durationSeconds: 1200 })!.ahead).toHaveLength(0);
  });

  it("starts glare only where the road turns into the sun", () => {
    const north = line(START, 0, 5);
    const toward = line(north.at(-1)!, sun.azimuth, 5).slice(1);
    // 10 km in 10 minutes: the second half points at the sun.
    const glare = sunGlareAlong({ line: [...north, ...toward], departureMs: LOW_SUN_MS, durationSeconds: 600 })!;
    expect(glare.ahead).toHaveLength(1);
    expect(glare.ahead[0]!.fromMeters).toBeGreaterThanOrEqual(4800);
    expect(glare.ahead[0]!.vertexIndex).toBeGreaterThanOrEqual(48);
  });

  it("cannot place a time without a duration or a line", () => {
    expect(sunGlareAlong({ line: [START], departureMs: LOW_SUN_MS, durationSeconds: 600 })).toBeNull();
    expect(sunGlareAlong({ line: line(START, 0, 2), departureMs: LOW_SUN_MS, durationSeconds: 0 })).toBeNull();
    expect(sunGlareAlong({ line: line(START, 0, 2), departureMs: Number.NaN, durationSeconds: 600 })).toBeNull();
  });
});

describe("sun glare words", () => {
  it("names the minutes, the mile, the clock and the road", () => {
    const north = line(START, 0, 5);
    const toward = line(north.at(-1)!, sun.azimuth, 5).slice(1);
    const glare = sunGlareAlong({ line: [...north, ...toward], departureMs: LOW_SUN_MS, durationSeconds: 600 });
    const words = sunGlareWords(glare, "America/New_York", (index) => (index >= 48 ? "PA 895" : "Hawk Mountain Road"));
    expect(words).toMatchObject({ kind: "ahead", title: "Low sun in your eyes", detail: "5 min from mile 3 (4:00 pm) on PA 895" });
    expect(words!.atMs).toBeCloseTo(LOW_SUN_MS + 5 * 60_000, -3);
  });

  it("never names a clock time without a time zone", () => {
    const glare = sunGlareAlong({ line: line(START, sun.azimuth, 15), departureMs: LOW_SUN_MS, durationSeconds: 1200 });
    expect(sunGlareWords(glare, null)?.detail).toBe("20 min at the start");
  });

  it("warns that oncoming drivers face a sun behind the rider", () => {
    const glare = sunGlareAlong({ line: line(START, (sun.azimuth + 180) % 360, 15), departureMs: LOW_SUN_MS, durationSeconds: 1200 });
    const words = sunGlareWords(glare, null)!;
    expect(words.kind).toBe("behind");
    expect(words.title).toBe("Low sun behind you");
    expect(words.detail).toMatch(/Drivers coming toward you look into it\.$/);
  });

  it("knows which skies hide a low sun", () => {
    for (const sky of ["Cloudy", "Mostly Cloudy", "Light Rain", "Chance Rain Showers", "Patchy Fog", "Partly Sunny then Slight Chance Rain"]) expect(skyHidesSun(sky)).toBe(true);
    for (const sky of ["Sunny", "Mostly Sunny", "Partly Cloudy", "Clear", "Mostly Clear", null, ""]) expect(skyHidesSun(sky)).toBe(false);
  });

  it("is silent when there is nothing to say", () => {
    expect(sunGlareWords(null, "America/New_York")).toBeNull();
    expect(sunGlareWords({ ahead: [], behind: [], aheadSeconds: 0, behindSeconds: 0 }, "America/New_York")).toBeNull();
  });
});
