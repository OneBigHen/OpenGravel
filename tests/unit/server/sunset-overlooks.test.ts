import { beforeEach, describe, expect, it, vi } from "vitest";

import { HORIZON_DIRECTIONS } from "@/application/discover/sunset-view";
import type { WeatherForecastPeriod } from "@/application/preparation/providers";
import { clearFoodRunCache, handleFoodRunRequest } from "@/server/places/food-runs";
import {
  clearOverlookCache,
  HORIZONS_FILE,
  loadOverlookSpots,
  overlookSpotsFrom,
  skyAtSunset,
  sunriseCandidates,
  sunsetCandidates,
  type OverlookSpot,
} from "@/server/places/sunset-overlooks";
import type { HourlyForecastSource } from "@/server/weather/forecast-source";

const AT = { lat: 40.634, lon: -75.99 };
// Tuesday 15 December 2026, 1:00 pm in Pennsylvania.
const NOW = Date.parse("2026-12-15T18:00:00Z");
const all = (value: number) => Array<number>(HORIZON_DIRECTIONS).fill(value);

/** A rim and valley toward `bearing` (±30°), level elsewhere. */
function facing(bearing: number) {
  const toward = (value: number) => Array.from({ length: HORIZON_DIRECTIONS }, (_, index) =>
    Math.abs((((index * 5 - bearing) % 360) + 540) % 360 - 180) <= 30 ? value : 0);
  return { h: all(-2), n: toward(60), f: toward(200) };
}

const INDEX = {
  version: 3,
  places: [
    { id: "osm:n1", name: "West Rim", c: ["viewpoint"], at: [-75.99, 40.92] },
    { id: "osm:w9", name: "West  Rim", c: ["viewpoint"], at: [-75.991, 40.921] },
    { id: "osm:n2", name: "Sunrise Rock", c: ["viewpoint"], at: [-75.99, 40.35] },
    { id: "osm:n3", name: "Unmeasured Vista", c: ["viewpoint"], at: [-75.7, 40.634] },
    { id: "osm:n4", name: "Pine Creek Diner", c: ["food"], at: [-75.8, 40.7] },
    { id: "osm:n5", name: "Tagged East", c: ["viewpoint"], at: [-76.3, 40.634] },
    { id: "osm:n6", name: "Far Away Knob", c: ["viewpoint"], at: [-79.9, 40.634] },
  ],
};
const HORIZONS = {
  version: 1,
  places: {
    "osm:n1": facing(240),
    "osm:w9": facing(240),
    "osm:n2": facing(100),
    "osm:n5": { ...facing(240), dir: [90] },
    "osm:n6": facing(240),
    "osm:n4": facing(240),
  },
};

beforeEach(() => {
  clearOverlookCache();
  clearFoodRunCache();
});

describe("overlook spots", () => {
  it("keeps viewpoints with a measured horizon, once each", () => {
    const spots = overlookSpotsFrom(INDEX, HORIZONS);
    expect(spots.map((spot) => spot.id)).toEqual(["osm:n1", "osm:n2", "osm:n5", "osm:n6"]);
    expect(spots[2]!.horizon.dir).toEqual([90]);
  });

  it("places a bare name by the nearest landmark, never by a roadside oddity or a far one", () => {
    const index = { places: [
      { id: "osm:a", name: "North Lookout", c: ["viewpoint"], at: [-75.99, 40.64] },
      { id: "osm:b", name: "Owl Totem Pole", c: ["public-art"], at: [-75.9901, 40.6401] },
      { id: "osm:g", name: "Sunoco", c: ["fuel"], at: [-75.9902, 40.6402] },
      { id: "osm:c", name: "Hawk Mountain Sanctuary", c: ["nature"], at: [-75.99, 40.645] },
      { id: "osm:d", name: "Observation Deck", c: ["viewpoint"], at: [-76.5, 40.64] },
      { id: "osm:e", name: "Far Park", c: ["nature"], at: [-76.5, 40.66] },
      { id: "osm:f", name: "Pulpit Rock", c: ["viewpoint"], at: [-75.99, 40.646] },
    ] };
    const horizons = { places: { "osm:a": facing(240), "osm:d": facing(240), "osm:f": facing(240) } };
    expect(overlookSpotsFrom(index, horizons).map((spot) => spot.name))
      .toEqual(["North Lookout, Hawk Mountain Sanctuary", "Observation Deck", "Pulpit Rock"]);
  });

  it("refuses a broken horizon rather than guess", () => {
    expect(overlookSpotsFrom(INDEX, { places: { "osm:n1": { h: [1], n: [], f: [] } } })).toEqual([]);
    expect(overlookSpotsFrom(null, HORIZONS)).toEqual([]);
  });

  it("reads the horizons beside the index, and says so when they are missing", async () => {
    const read = vi.fn(async (path: string) => {
      if (path === "/data/discover/osm-places.json") return JSON.stringify(INDEX);
      if (path === `/data/discover/${HORIZONS_FILE}`) return JSON.stringify(HORIZONS);
      throw new Error("ENOENT");
    });
    const env = { OGV_DISCOVER_OSM_PLACES: "/data/discover/osm-places.json" };
    expect(await loadOverlookSpots({ env, read, now: () => NOW })).toMatchObject({ status: "ok" });
    clearOverlookCache();
    expect(await loadOverlookSpots({ env: { OGV_DISCOVER_OSM_PLACES: "/elsewhere/osm-places.json" }, read, now: () => NOW }))
      .toEqual({ status: "unavailable", reason: "Overlooks aren't set up on this server." });
    clearOverlookCache();
    expect(await loadOverlookSpots({ env: {}, read, now: () => NOW })).toMatchObject({ status: "unavailable" });
  });
});

describe("sunset candidates", () => {
  it("keeps the overlooks in reach that face the sunset; a mapper's direction away wins", () => {
    const spots: readonly OverlookSpot[] = overlookSpotsFrom(INDEX, HORIZONS);
    const candidates = sunsetCandidates(spots, AT, NOW);
    expect(candidates.map((candidate) => candidate.place.name)).toEqual(["West Rim"]);
    const facts = candidates[0]!.sunset!;
    expect(facts.evidence).toBe("terrain");
    expect(facts.valleyMeters).toBe(200);
    expect(facts.azimuth).toBeGreaterThan(232);
    expect(facts.azimuth).toBeLessThan(244);
    // Today's sunset, about 4:40 pm.
    expect(Date.parse(facts.lastSunUtc)).toBeGreaterThan(Date.parse("2026-12-15T21:30:00Z"));
    expect(Date.parse(facts.lastSunUtc)).toBeLessThan(Date.parse("2026-12-15T21:50:00Z"));
  });
});

describe("sunrise candidates", () => {
  it("keeps the overlooks in reach that face the sunrise, with first light", () => {
    const candidates = sunriseCandidates(overlookSpotsFrom(INDEX, HORIZONS), AT, NOW);
    // Sunrise Rock's land falls away east-southeast; Tagged East's mapper looked east; West Rim looks the wrong way.
    expect(candidates.map((candidate) => candidate.place.name)).toEqual(["Sunrise Rock", "Tagged East"]);
    const rock = candidates[0]!.sunrise!;
    expect(rock.evidence).toBe("terrain");
    expect(rock.azimuth).toBeGreaterThan(112);
    expect(rock.azimuth).toBeLessThan(125);
    // Tomorrow's sunrise, about 7:20 am, with civil dawn about half an hour before.
    expect(Date.parse(rock.firstSunUtc)).toBeGreaterThan(Date.parse("2026-12-16T12:10:00Z"));
    expect(Date.parse(rock.firstSunUtc)).toBeLessThan(Date.parse("2026-12-16T12:30:00Z"));
    expect(Date.parse(rock.firstSunUtc)).toBeGreaterThanOrEqual(Date.parse(rock.sunriseUtc));
    const dawnBefore = (Date.parse(rock.sunriseUtc) - Date.parse(rock.dawnUtc!)) / 60_000;
    expect(dawnBefore).toBeGreaterThan(25);
    expect(dawnBefore).toBeLessThan(35);
    expect(candidates[1]!.sunrise).toMatchObject({ evidence: "tagged", mappedToward: 90 });
  });

  it("holds the first sun back behind a ridge toward the sunrise", () => {
    const ridge = { ...facing(100), h: all(-2).map((value, index) => (index * 5 >= 100 && index * 5 <= 140 ? 30 : value)) };
    const spots = overlookSpotsFrom({ places: [{ id: "osm:r", name: "Ridge Rock", c: ["viewpoint"], at: [-75.99, 40.35] }] }, { places: { "osm:r": ridge } });
    const [candidate] = sunriseCandidates(spots, AT, NOW);
    // A skyline 3° up holds the sun back about 20 minutes in December.
    expect(candidate!.sunrise!.ridgeMinutes).toBeGreaterThan(12);
    expect(candidate!.sunrise!.ridgeMinutes).toBeLessThan(30);
  });
});

describe("sky at sunset", () => {
  const period = (start: string, end: string, shortForecast: string, precipChance?: number): WeatherForecastPeriod =>
    ({ name: "", startTime: start, endTime: end, shortForecast, ...(precipChance === undefined ? {} : { precipChance }) });

  it("reads the hour the sun sets in", async () => {
    const source: HourlyForecastSource = { forecast: vi.fn(async () => [
      period("2026-12-15T20:00:00Z", "2026-12-15T21:00:00Z", "Sunny"),
      period("2026-12-15T21:00:00Z", "2026-12-15T22:00:00Z", "Partly Cloudy", 10),
    ]) };
    expect(await skyAtSunset(source, AT, NOW)).toMatchObject({ forecast: "Partly Cloudy", precipChance: 10 });
  });

  it("reads the hour the sun rises in, for a sunrise run", async () => {
    const source: HourlyForecastSource = { forecast: vi.fn(async () => [
      period("2026-12-15T21:00:00Z", "2026-12-15T22:00:00Z", "Partly Cloudy"),
      period("2026-12-16T12:00:00Z", "2026-12-16T13:00:00Z", "Mostly Clear", 5),
    ]) };
    const sky = await skyAtSunset(source, AT, NOW, undefined, "sunrise");
    expect(sky).toMatchObject({ forecast: "Mostly Clear", precipChance: 5 });
    expect(Date.parse(sky!.atUtc)).toBeGreaterThan(Date.parse("2026-12-16T12:10:00Z"));
  });

  it("says nothing when the forecast cannot", async () => {
    expect(await skyAtSunset({ forecast: async () => [] }, AT, NOW)).toBeNull();
    expect(await skyAtSunset({ forecast: async () => { throw new Error("down"); } }, AT, NOW)).toBeNull();
  });
});

describe("GET /api/places/runs?kind=sunset", () => {
  const url = new URL(`http://localhost/api/places/runs?kind=sunset&lat=${AT.lat}&lon=${AT.lon}`);

  it("answers the facing overlooks with the sky, never cached", async () => {
    const overlooks = vi.fn(async () => ({ status: "ok" as const, spots: overlookSpotsFrom(INDEX, HORIZONS) }));
    const forecast: HourlyForecastSource = { forecast: async () => [] };
    const result = await handleFoodRunRequest(url, { overlooks, forecast, now: () => NOW });
    expect(result.body).toMatchObject({ status: "ok", kind: "sunset", sky: null });
    expect((result.body as unknown as { places: unknown[] }).places).toHaveLength(1);
    await handleFoodRunRequest(url, { overlooks, forecast, now: () => NOW });
    expect(overlooks).toHaveBeenCalledTimes(2);
  });

  it("is unavailable, with the reason, without measured overlooks", async () => {
    expect((await handleFoodRunRequest(url, {})).body).toEqual({ status: "unavailable", kind: "sunset", reason: "Overlooks aren't set up on this server." });
    const broken = async () => { throw new Error("disk"); };
    expect((await handleFoodRunRequest(url, { overlooks: broken })).body).toMatchObject({ status: "unavailable", reason: "Overlooks are unavailable right now." });
  });
});

describe("GET /api/places/runs?kind=sunrise", () => {
  it("answers the overlooks facing the next sunrise, never cached", async () => {
    const url = new URL(`http://localhost/api/places/runs?kind=sunrise&lat=${AT.lat}&lon=${AT.lon}`);
    const overlooks = vi.fn(async () => ({ status: "ok" as const, spots: overlookSpotsFrom(INDEX, HORIZONS) }));
    const result = await handleFoodRunRequest(url, { overlooks, now: () => NOW });
    expect(result.body).toMatchObject({ status: "ok", kind: "sunrise", sky: null });
    expect((result.body as unknown as { places: { place: { name: string } }[] }).places.map((entry) => entry.place.name)).toEqual(["Sunrise Rock", "Tagged East"]);
    await handleFoodRunRequest(url, { overlooks, now: () => NOW });
    expect(overlooks).toHaveBeenCalledTimes(2);
  });

  it("plans for tomorrow's sun when today's is too close to reach", async () => {
    const url = new URL(`http://localhost/api/places/runs?kind=sunset&lat=${AT.lat}&lon=${AT.lon}`);
    const overlooks = async () => ({ status: "ok" as const, spots: overlookSpotsFrom(INDEX, HORIZONS) });
    // 4:25 pm, a quarter hour before sunset: no overlook 8 mi or more away can be reached.
    const late = Date.parse("2026-12-15T21:25:00Z");
    const body = (await handleFoodRunRequest(url, { overlooks, now: () => late })).body as unknown as { places: { sunset: { lastSunUtc: string } }[] };
    expect(Date.parse(body.places[0]!.sunset.lastSunUtc)).toBeGreaterThan(Date.parse("2026-12-16T21:30:00Z"));
    // An hour before, today's is still the one.
    const early = (await handleFoodRunRequest(url, { overlooks, now: () => late - 3_600_000 })).body as unknown as { places: { sunset: { lastSunUtc: string } }[] };
    expect(Date.parse(early.places[0]!.sunset.lastSunUtc)).toBeLessThan(Date.parse("2026-12-15T22:00:00Z"));
  });
});

describe("a sun run's week", () => {
  const url = (nth?: string) => new URL(`http://localhost/api/places/runs?kind=sunset&lat=${AT.lat}&lon=${AT.lon}${nth === undefined ? "" : `&nth=${nth}`}`);
  const overlooks = async () => ({ status: "ok" as const, spots: overlookSpotsFrom(INDEX, HORIZONS) });
  /** An hourly forecast across the week: grey this evening, clear on Thursday's. */
  const forecast: HourlyForecastSource = {
    forecast: async () => Array.from({ length: 7 * 24 }, (_, hour) => {
      const start = Date.parse("2026-12-15T18:00:00Z") + hour * 3_600_000;
      const day = Math.floor((start - Date.parse("2026-12-15T05:00:00Z")) / 86_400_000);
      return {
        name: "",
        startTime: new Date(start).toISOString(),
        endTime: new Date(start + 3_600_000).toISOString(),
        shortForecast: day === 2 ? "Mostly Sunny" : "Rain Showers Likely",
        precipChance: day === 2 ? 5 : 70,
        temperatureF: 44,
      };
    }),
  };

  it("gives the sky at each sunset the forecast covers, and plans for the one asked", async () => {
    const today = (await handleFoodRunRequest(url(), { overlooks, forecast, now: () => NOW })).body as unknown as {
      nth: number; sky: { forecast: string }; outlook: { nth: number; atUtc: string; forecast: string }[]; places: { sunset: { lastSunUtc: string } }[];
    };
    expect(today.nth).toBe(0);
    expect(today.sky.forecast).toBe("Rain Showers Likely");
    expect(today.outlook.map((entry) => entry.nth)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(today.outlook[2]).toMatchObject({ forecast: "Mostly Sunny", precipChance: 5, temperatureF: 44 });

    // Thursday's: the overlooks measured for Thursday's sunset, with its sky.
    const thursday = (await handleFoodRunRequest(url("2"), { overlooks, forecast, now: () => NOW })).body as unknown as typeof today;
    expect(thursday.nth).toBe(2);
    expect(thursday.sky.forecast).toBe("Mostly Sunny");
    const lastSun = Date.parse(thursday.places[0]!.sunset.lastSunUtc);
    expect(lastSun).toBeGreaterThan(Date.parse("2026-12-17T21:30:00Z"));
    expect(lastSun).toBeLessThan(Date.parse("2026-12-17T21:50:00Z"));
  });

  it("refuses a day it cannot plan for", async () => {
    for (const nth of ["7", "-1", "1.5", "soon"]) {
      expect((await handleFoodRunRequest(url(nth), { overlooks, now: () => NOW })).status).toBe(400);
    }
  });
});
