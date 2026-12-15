import { describe, expect, it } from "vitest";

import type { WeatherForecastPeriod } from "@/application/preparation/providers";
import {
  bestRideWindows,
  candidateNear,
  departureInWindow,
  rideCandidate,
  rideWindowWhen,
  rideWindowWhy,
  type RideWindowInput,
  type RideWindowPoint,
  worthMovingFor,
} from "@/application/weather/ride-window";
import type { Coordinate } from "@/domain/ride/types";

const ZONE = "America/New_York";
const HOUR = 3_600_000;
// Friday 12 June 2026, 8:00 am in Pennsylvania (12:00Z).
const NOW = Date.parse("2026-06-12T12:00:00Z");

/** A line from `from` heading `bearing` degrees for `km`, in 20 steps. */
function line(from: Coordinate, bearing: number, km: number): Coordinate[] {
  const points: Coordinate[] = [];
  for (let step = 0; step <= 20; step += 1) {
    const d = (km * step) / 20;
    const rad = (bearing * Math.PI) / 180;
    points.push({
      lat: from.lat + (d / 111.2) * Math.cos(rad),
      lon: from.lon + (d / (111.2 * Math.cos((from.lat * Math.PI) / 180))) * Math.sin(rad),
    });
  }
  return points;
}

type Hour = { temp: number; rain: number; wind?: number; words?: string };

/** Hourly periods for four days from NOW, shaped by `at`. */
function periods(at: (ms: number) => Hour): WeatherForecastPeriod[] {
  const list: WeatherForecastPeriod[] = [];
  for (let start = NOW - 2 * HOUR; start < NOW + 100 * HOUR; start += HOUR) {
    const hour = at(start);
    list.push({
      name: "",
      startTime: new Date(start).toISOString(),
      endTime: new Date(start + HOUR).toISOString(),
      temperatureF: hour.temp,
      precipChance: hour.rain,
      windMph: hour.wind ?? 5,
      shortForecast: hour.words ?? "Sunny",
    });
  }
  return list;
}

const LOOP = line({ lat: 40.634, lon: -75.99 }, 0, 40); // north, 40 km

function input(at: (ms: number) => Hour, extra: Partial<RideWindowInput> = {}): RideWindowInput {
  const forecast = periods(at);
  const points: RideWindowPoint[] = [0, 0.5, 1].map((share, index) => ({
    coordinate: LOOP[Math.round(share * (LOOP.length - 1))]!,
    elapsedSeconds: share * 3600,
    periods: index === -1 ? null : forecast,
  }));
  return { line: LOOP, durationSeconds: 3600, points, speedMph: 45, nowMs: NOW, ...extra };
}

/** Local hour in Pennsylvania (EDT, UTC−4). */
const localHour = (ms: number) => (new Date(ms).getUTCHours() + 20) % 24;
const localDay = (ms: number) => new Date(ms - 4 * HOUR).getUTCDate();

describe("best time to ride", () => {
  it("names the dry hours and keeps away from the rain", () => {
    // Friday wet all day; Saturday dry until 1 pm, then storms.
    const answer = bestRideWindows(input((ms) => {
      if (localDay(ms) === 12) return { temp: 70, rain: 70, words: "Rain" };
      if (localDay(ms) === 13) return localHour(ms) < 13 ? { temp: 68, rain: 5 } : { temp: 75, rain: 60, words: "Showers And Thunderstorms" };
      return { temp: 70, rain: 50, words: "Chance Rain" };
    }), ZONE);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(localDay(answer.best.fromMs)).toBe(13);
    // The ride takes an hour: leaving at noon still finishes before the 1 pm rain.
    expect(localHour(answer.best.toMs)).toBe(11);
    expect(answer.best.best.wet).toBe(false);
    expect(answer.other).toBeNull();
    // The planned departure (Friday 10 am, wet) is worth moving; the best hour itself is not.
    const friday = candidateNear(answer.candidates, NOW + 2 * HOUR + 10 * 60_000);
    expect(friday?.wet).toBe(true);
    expect(worthMovingFor(friday, answer.best.best)).toBe(true);
    expect(worthMovingFor(answer.best.best, answer.best.best)).toBe(false);
    // 3 am is dark: nothing scored to compare.
    expect(candidateNear(answer.candidates, Date.parse("2026-06-13T07:00:00Z"))).toBeNull();
  });

  it("prefers the warmer day when both are dry, and offers the other as a second choice", () => {
    const answer = bestRideWindows(input((ms) => ({ temp: localDay(ms) === 14 ? 72 : 44, rain: 0 })), ZONE);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(localDay(answer.best.best.departureMs)).toBe(14);
    expect(answer.best.best.feelsF).toBe(72);
    expect(answer.other).not.toBeNull();
    expect(localDay(answer.other!.best.departureMs)).not.toBe(14);
  });

  it("only offers rides that start after sunrise and finish before sunset", () => {
    const answer = bestRideWindows(input(() => ({ temp: 70, rain: 0 })), ZONE);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    for (const window of [answer.best, answer.other!]) {
      // June in Pennsylvania: sunrise ~5:30 am, sunset ~8:30 pm; a one-hour ride.
      expect(localHour(window.fromMs)).toBeGreaterThanOrEqual(6);
      expect(localHour(window.toMs)).toBeLessThanOrEqual(19);
    }
  });

  it("says wet when no daylight hour is dry, and unknown when the forecast is missing", () => {
    expect(bestRideWindows(input(() => ({ temp: 60, rain: 80, words: "Rain" })), ZONE)).toMatchObject({ status: "none", reason: "wet" });
    const missing = input(() => ({ temp: 60, rain: 0 }));
    const blind = { ...missing, points: missing.points.map((point, index) => (index === 1 ? { ...point, periods: null } : point)) };
    expect(bestRideWindows(blind, ZONE)).toMatchObject({ status: "none", reason: "unknown" });
  });

  it("says unknown, not wet, when some daylight hours could not be read", () => {
    // Rain every hour we know about, but the forecast ends on Saturday evening.
    const short = input(() => ({ temp: 60, rain: 80, words: "Rain" }));
    const end = Date.parse("2026-06-13T22:00:00Z");
    const cut = { ...short, points: short.points.map((point) => ({ ...point, periods: point.periods!.filter((period) => Date.parse(period.startTime) < end) })) };
    expect(bestRideWindows(cut, ZONE)).toMatchObject({ status: "none", reason: "unknown" });
  });

  it("scores the current hour, so leaving ten minutes past it can be compared", () => {
    // 10:10 am: leaving now is wet; from 1 pm it is dry.
    const tenPast = NOW + 2 * HOUR + 10 * 60_000;
    const answer = bestRideWindows(input((ms) => (localDay(ms) === 12 && localHour(ms) < 13 ? { temp: 66, rain: 70, words: "Rain" } : { temp: 68, rain: 5 }), { nowMs: tenPast }), ZONE);
    if (answer.status !== "ok") throw new Error("expected a window");
    expect(answer.candidates[0]!.departureMs).toBe(NOW + 2 * HOUR);
    const leavingNow = candidateNear(answer.candidates, tenPast);
    expect(leavingNow?.wet).toBe(true);
    expect(worthMovingFor(leavingNow, answer.best.best)).toBe(true);
  });

  it("weighs a slight chance of rain against the cold, and never offers likely rain", () => {
    // Friday: 22% at 54°F. Saturday: dry but 39°F (feels ~29°F at 45 mph). Sunday: 45%, warm.
    const answer = bestRideWindows(input((ms) => {
      if (localDay(ms) === 12) return { temp: 54, rain: 22, words: "Slight Chance Rain Showers" };
      if (localDay(ms) === 13) return { temp: 39, rain: 0 };
      return { temp: 70, rain: 45, words: "Chance Rain Showers" };
    }), ZONE);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(localDay(answer.best.best.departureMs)).toBe(12);
    expect(answer.best.best.rainPct).toBe(22);
    expect(localDay(answer.other!.best.departureMs)).toBe(13);
    expect(answer.candidates.filter((candidate) => localDay(candidate.departureMs) === 14).every((candidate) => candidate.wet)).toBe(true);
  });

  it("never offers freezing air or a bitter wind chill, and says so when that is all there is", () => {
    // Friday rains; Saturday is dry at 33°F air (feels ~18°F at 45 mph); Sunday dry at 30°F.
    const frozen = bestRideWindows(input((ms) => {
      if (localDay(ms) === 12) return { temp: 50, rain: 70, words: "Rain" };
      if (localDay(ms) === 13) return { temp: 33, rain: 0 };
      return { temp: 30, rain: 0 };
    }), ZONE);
    expect(frozen).toMatchObject({ status: "none", reason: "cold" });
    const saturday = rideCandidate(input(() => ({ temp: 33, rain: 0 })), NOW + 26 * HOUR)!;
    expect(saturday).toMatchObject({ wet: false, cold: true, coldestF: 33 });
    expect(saturday.feelsF).toBeLessThanOrEqual(20);
    // A cold plan is worth moving off a dry, mild window.
    const mild = rideCandidate(input(() => ({ temp: 58, rain: 0 })), NOW + 26 * HOUR)!;
    expect(worthMovingFor(saturday, mild)).toBe(true);
  });

  it("treats thunder or snow as wet even at a low rain chance", () => {
    const stormy = rideCandidate(input(() => ({ temp: 80, rain: 10, words: "Isolated Thunderstorms" })), NOW + 4 * HOUR);
    expect(stormy?.wet).toBe(true);
  });

  it("counts a low sun in the rider's eyes, unless the sky at that hour hides it", () => {
    // West-northwest at 7 pm in June: straight into the setting sun.
    const west = line({ lat: 40.634, lon: -75.99 }, 295, 30);
    const at = Date.parse("2026-06-12T23:00:00Z");
    const make = (words: string): RideWindowInput => {
      const forecast = periods(() => ({ temp: 72, rain: 0, words }));
      return {
        line: west, durationSeconds: 1800, speedMph: 45, nowMs: NOW,
        points: [{ coordinate: west[0]!, elapsedSeconds: 0, periods: forecast }, { coordinate: west.at(-1)!, elapsedSeconds: 1800, periods: forecast }],
      };
    };
    const clear = rideCandidate(make("Sunny"), at)!;
    const cloudy = rideCandidate(make("Cloudy"), at)!;
    expect(clear.glareSeconds).toBeGreaterThan(600);
    expect(cloudy.glareSeconds).toBe(0);
    expect(clear.score).toBeGreaterThan(cloudy.score);
  });
});

describe("the words", () => {
  it("names the window the way a rider says it", () => {
    const sat10 = Date.parse("2026-06-13T14:00:00Z");
    expect(rideWindowWhen({ fromMs: sat10, toMs: sat10 + 3 * HOUR }, NOW, ZONE)).toBe("tomorrow 10 am – 1 pm");
    expect(rideWindowWhen({ fromMs: sat10 + 24 * HOUR, toMs: sat10 + 24 * HOUR }, NOW, ZONE)).toBe("Sun 10 am");
    expect(rideWindowWhen({ fromMs: sat10 + 27 * HOUR, toMs: sat10 + 29 * HOUR }, NOW, ZONE)).toBe("Sun 1 – 3 pm");
    expect(rideWindowWhen({ fromMs: NOW + 2 * HOUR, toMs: NOW + 4 * HOUR }, NOW, ZONE)).toBe("today 10 am – 12 pm");
    // A window that has already opened starts now.
    expect(rideWindowWhen({ fromMs: NOW, toMs: NOW + 3 * HOUR }, NOW + 10 * 60_000, ZONE)).toBe("now – 11 am");
    expect(rideWindowWhen({ fromMs: NOW, toMs: NOW }, NOW + 10 * 60_000, ZONE)).toBe("now");
  });

  it("says why in rider terms", () => {
    const candidate = { departureMs: NOW, rainPct: 5, feelsF: 52, warmestF: 61, coldestF: 58, windMph: 8, glareSeconds: 0, wet: false, cold: false, score: 3 };
    expect(rideWindowWhy(candidate, 45)).toBe("dry · feels 52°F at 45 mph · light wind · no low sun in your eyes");
    expect(rideWindowWhy({ ...candidate, rainPct: 15, feelsF: 70, warmestF: 78, windMph: 18, glareSeconds: 420 }, 45))
      .toBe("rain chance 15% · up to 78°F · wind up to 18 mph · low sun ahead 7 min");
  });

  it("knows when the planned departure is already in the window", () => {
    const window = { fromMs: NOW, toMs: NOW + 3 * HOUR };
    expect(departureInWindow(window, NOW + 2 * HOUR + 10 * 60_000)).toBe(true);
    expect(departureInWindow(window, NOW + 5 * HOUR)).toBe(false);
  });
});
