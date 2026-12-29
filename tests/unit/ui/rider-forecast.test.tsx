import { describe, expect, it } from "vitest";

import type { RouteWeatherSample } from "@/application/weather/route-weather";
import { roadNameLookup, underTheSky, type SunGlareReading } from "@/ui/weather/RiderForecast";

const reading: SunGlareReading = {
  prominent: true,
  words: { kind: "ahead", title: "Low sun in your eyes", detail: "9 min from mile 31 (4:32 pm) on PA 183", atMs: Date.parse("2026-12-15T21:32:00Z") },
};

function sample(eta: string, shortForecast: string | null): RouteWeatherSample {
  return { coordinate: { lon: -76, lat: 40.6 }, alongMeters: 0, mile: 0, elapsedSeconds: 0, eta, tempF: 40, rainChancePct: 10, windMph: 5, shortForecast };
}

describe("low sun under the forecast sky", () => {
  it("keeps the warning loud under a clear sky", () => {
    expect(underTheSky(reading, [sample("2026-12-15T20:00:00Z", "Cloudy"), sample("2026-12-15T21:30:00Z", "Mostly Sunny")])).toBe(reading);
  });

  it("says nothing when the sky at that hour is overcast or wet", () => {
    expect(underTheSky(reading, [sample("2026-12-15T21:00:00Z", "Mostly Sunny"), sample("2026-12-15T21:40:00Z", "Light Rain")])).toBeNull();
    expect(underTheSky(reading, [sample("2026-12-15T21:30:00Z", "Mostly Cloudy")])).toBeNull();
  });

  it("without a forecast, hedges a sun behind the rider before the note about oncoming drivers", () => {
    const behind: SunGlareReading = { prominent: false, words: { ...reading.words, kind: "behind", title: "Low sun behind you", detail: "9 min from mile 31 (4:32 pm) on PA 183. Drivers coming toward you look into it." } };
    const quiet = underTheSky(behind, [sample("2026-12-15T21:30:00Z", null)]);
    expect(quiet?.words.detail).toBe("9 min from mile 31 (4:32 pm) on PA 183, if the sky is clear. Drivers coming toward you look into it.");
  });

  it("keeps it in the card, with what it depends on, until a forecast answers", () => {
    expect(underTheSky(reading, null)).toEqual({ prominent: false, words: { ...reading.words, detail: "9 min from mile 31 (4:32 pm) on PA 183, if the sky is clear" } });
    expect(underTheSky(null, [sample("2026-12-15T21:30:00Z", "Cloudy")])).toBeNull();
  });
});

describe("road names along the line", () => {
  it("names the road the rider is on at a vertex, and nothing past the line's end", () => {
    const lookup = roadNameLookup([
      { text: "Head west", distanceMeters: 100, durationSeconds: 10, type: "depart", geometryIndex: 0, roadName: "Hawk Mountain Road" },
      { text: "Turn left", distanceMeters: 100, durationSeconds: 10, type: "turn", geometryIndex: 40, roadName: "PA 895" },
      { text: "Turn right", distanceMeters: 100, durationSeconds: 10, type: "turn", geometryIndex: 70 },
      { text: "Stray", distanceMeters: 100, durationSeconds: 10, type: "turn", geometryIndex: 500, roadName: "Elsewhere" },
    ], 100);
    expect(lookup(10)).toBe("Hawk Mountain Road");
    expect(lookup(40)).toBe("PA 895");
    expect(lookup(80)).toBeNull();
    expect(lookup(99)).toBeNull();
    expect(roadNameLookup(undefined, 100)(5)).toBeNull();
  });
});
