import { beforeEach, describe, expect, it } from "vitest";

import { HORIZON_DIRECTIONS } from "@/application/discover/sunset-view";
import type { NightFacts } from "@/application/places/dark-sky-run";
import type { TownLight } from "@/application/sky/sky-glow";
import { clearTownLightsCache, darkSkyCandidates, loadTownLights, TOWN_LIGHTS_FILE } from "@/server/places/dark-sky";
import { clearFoodRunCache, handleFoodRunRequest } from "@/server/places/food-runs";
import { overlookSpotsFrom } from "@/server/places/sunset-overlooks";
import type { HourlyForecastSource } from "@/server/weather/forecast-source";

const AT = { lat: 40.04, lon: -76.31 };
// Tuesday 15 December 2026, 1 pm in Pennsylvania.
const NOW = Date.parse("2026-12-15T18:00:00Z");
const level = { h: Array<number>(HORIZON_DIRECTIONS).fill(-2), n: Array<number>(HORIZON_DIRECTIONS).fill(50), f: Array<number>(HORIZON_DIRECTIONS).fill(150) };
const INDEX = {
  version: 3,
  places: [
    { id: "osm:city", name: "City Lookout", c: ["viewpoint"], at: [-76.31, 40.33] },
    { id: "osm:wild", name: "Wild Knob", c: ["viewpoint"], at: [-76.31, 40.75] },
    { id: "osm:near", name: "Backyard Rock", c: ["viewpoint"], at: [-76.31, 40.06] },
    { id: "osm:far", name: "Too Far Ridge", c: ["viewpoint"], at: [-76.31, 41.2] },
  ],
};
const HORIZONS = { version: 1, places: { "osm:city": level, "osm:wild": level, "osm:near": level, "osm:far": level } };
/** A big town 15 km west of City Lookout. */
const TOWNS: TownLight[] = [["Harrisburg city", 40.33, -76.486, 300_000, 5]];
const spots = () => overlookSpotsFrom(INDEX, HORIZONS);

beforeEach(() => {
  clearTownLightsCache();
  clearFoodRunCache();
});

describe("dark-sky overlooks", () => {
  it("ranks the overlooks a ride away by their sky, darkest first", () => {
    const places = darkSkyCandidates(spots(), TOWNS, AT);
    expect(places.map((entry) => [entry.place.name, entry.dark?.words])).toEqual([["Wild Knob", "Truly dark sky"], ["City Lookout", "Fairly dark sky"]]);
    expect(places[1]!.dark?.glowFrom?.name).toBe("Harrisburg");
  });

  it("reads the town lights beside the Discover index", async () => {
    const files = new Map([[`/data/discover/${TOWN_LIGHTS_FILE}`, JSON.stringify({ towns: [...TOWNS, ["broken", 1]] })]]);
    const read = async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error("missing"); return text; };
    expect(await loadTownLights({ env: { OGV_DISCOVER_OSM_PLACES: "/data/discover/osm-places.json" }, read })).toEqual({ status: "ok", towns: TOWNS });
    clearTownLightsCache();
    expect(await loadTownLights({ env: { OGV_DISCOVER_OSM_PLACES: "/elsewhere/osm-places.json" }, read })).toMatchObject({ status: "unavailable" });
  });
});

describe("GET /api/places/runs?kind=dark-sky", () => {
  const url = (nth = "") => new URL(`http://localhost/api/places/runs?kind=dark-sky&lat=${AT.lat}&lon=${AT.lon}${nth}`);
  const overlooks = async () => ({ status: "ok" as const, spots: spots() });
  const townLights = async () => ({ status: "ok" as const, towns: TOWNS });
  const forecast: HourlyForecastSource = {
    forecast: async () => Array.from({ length: 7 * 24 }, (_, hour) => {
      const start = NOW + hour * 3_600_000;
      return { name: "", startTime: new Date(start).toISOString(), endTime: new Date(start + 3_600_000).toISOString(), shortForecast: "Mostly Clear", temperatureF: 30 };
    }),
  };

  it("answers the overlooks with the week's nights, their moon and the sky at full dark", async () => {
    const body = (await handleFoodRunRequest(url(), { overlooks, townLights, forecast, now: () => NOW })).body as unknown as { status: string; nth: number; places: unknown[]; nights: NightFacts[] };
    expect(body).toMatchObject({ status: "ok", nth: 0 });
    expect(body.places).toHaveLength(2);
    expect(body.nights).toHaveLength(7);
    // Tonight in Lancaster: full dark about 6:20 pm.
    expect(body.nights[0]!.duskUtc).toMatch(/^2026-12-15T23:/);
    expect(body.nights[0]!.sky).toMatchObject({ forecast: "Mostly Clear", temperatureF: 30 });
    expect(body.nights[0]!.moon.percent).toBeGreaterThanOrEqual(0);
  });

  it("is still tonight after midnight, while it is dark", async () => {
    const late = Date.parse("2026-12-16T06:00:00Z");
    const body = (await handleFoodRunRequest(url(), { overlooks, townLights, now: () => late })).body as unknown as { nights: NightFacts[] };
    expect(Date.parse(body.nights[0]!.duskUtc)).toBeLessThan(late);
    // At 4:30 am, with an hour of dark left, tonight is tomorrow night.
    const dawn = Date.parse("2026-12-16T09:30:00Z");
    const next = (await handleFoodRunRequest(url(), { overlooks, townLights, now: () => dawn })).body as unknown as { nights: NightFacts[] };
    expect(Date.parse(next.nights[0]!.duskUtc)).toBeGreaterThan(dawn);
  });

  it("is unavailable, with the reason, without overlooks or town lights", async () => {
    expect((await handleFoodRunRequest(url(), { overlooks, now: () => NOW })).body).toEqual({ status: "unavailable", kind: "dark-sky", reason: "Dark-sky estimates aren't set up on this server." });
    expect((await handleFoodRunRequest(url(), { townLights, now: () => NOW })).body).toMatchObject({ status: "unavailable", reason: "Overlooks aren't set up on this server." });
    expect((await handleFoodRunRequest(url("&nth=9"), { overlooks, townLights, now: () => NOW })).status).toBe(400);
  });
});
