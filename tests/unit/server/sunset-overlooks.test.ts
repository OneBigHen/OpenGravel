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
      .toEqual({ status: "unavailable", reason: "Sunset overlooks aren't set up on this server." });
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
    expect((await handleFoodRunRequest(url, {})).body).toEqual({ status: "unavailable", kind: "sunset", reason: "Sunset overlooks aren't set up on this server." });
    const broken = async () => { throw new Error("disk"); };
    expect((await handleFoodRunRequest(url, { overlooks: broken })).body).toMatchObject({ status: "unavailable", reason: "Sunset overlooks are unavailable right now." });
  });
});
