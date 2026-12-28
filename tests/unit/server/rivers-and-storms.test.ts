import { beforeEach, describe, expect, it, vi } from "vitest";

import { INFO_LAYER_IDS, infoLayerSpecs } from "@/infrastructure/map/maplibre/info-layers";
import { DEFAULT_MAP_PALETTE } from "@/infrastructure/map/maplibre/style";
import { parseStormOutlook, riversProvider } from "@/server/map-layers/rivers-and-storms";
import { clearRiverCache, flowLevel, riverName } from "@/server/rivers/gauges";

const NOW = Date.UTC(2026, 11, 27, 23);
const bounds = { west: -78, south: 41, east: -77, north: 42 };
const ring = [[-78, 41], [-77, 41], [-77, 42], [-78, 41]];
const area = (LABEL: string, geometry: unknown, EXPIRE_ISO = "2026-12-28T12:00:00+00:00") => ({ properties: { LABEL, EXPIRE_ISO }, geometry });

beforeEach(clearRiverCache);

describe("river levels on the map", () => {
  const gauge = (nth: number) => ({ geometry: { coordinates: [-77.5 + nth / 1000, 41.5] }, properties: { monitoring_location_id: `USGS-${nth}`, value: "300", time: "2026-12-27T22:00:00Z" } });
  const usual = (id: string) => ({ properties: { monitoring_location_id: id, monitoring_location_name: "PINE CREEK AT MILLS, PA", data: [{ values: [{ computation: "percentile", percentiles: ["10", "25", "75", "90"], values: ["10", "20", "80", "200"] }] }] } });

  it("asks for what is usual in batches, once a day, and colours by level", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      return Response.json({ features: url.pathname.includes("latest") ? Array.from({ length: 70 }, (_, nth) => gauge(nth + 1)) : url.searchParams.getAll("monitoring_location_id").map(usual) });
    });
    const context = { env: {}, now: () => NOW, fetch: fetcher as unknown as typeof fetch };
    const features = await riversProvider.load(bounds, ["river-levels"], context);
    expect(features).toHaveLength(70);
    expect(features[0]).toMatchObject({ name: "Pine Creek at Mills", detail: "Very high for the time of year", color: "#8e2f8a" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await riversProvider.load(bounds, ["river-levels"], context);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("fails out loud instead of showing no rivers", async () => {
    for (const answer of [() => new Response("busy", { status: 503 }), () => Response.json({ code: "error" })]) {
      await expect(riversProvider.load(bounds, ["river-levels"], { env: {}, now: () => NOW, fetch: (async () => answer()) as unknown as typeof fetch })).rejects.toThrow();
    }
  });

  it("levels a flow only with enough years behind it", () => {
    const usualFlow = [[10, 10], [25, 20], [75, 80], [90, 200]] as const;
    expect([5, 15, 50, 100, 200].map((flow) => flowLevel(flow, usualFlow))).toEqual(["very-low", "low", "normal", "high", "very-high"]);
    expect(flowLevel(5, [[10, 1]])).toBeNull();
    expect(flowLevel(0, [[10, 0], [25, 0], [75, 0], [90, 0]])).toBe("normal");
    expect(riverName("Pine Creek at Cedar Run, PA")).toBe("Pine Creek at Cedar Run");
  });
});

describe("severe storm risk", () => {
  it("draws each risk area, with NOAA's step in words", () => {
    const features = parseStormOutlook({ features: [area("TSTM", { type: "Polygon", coordinates: [ring] }), area("ENH", { type: "MultiPolygon", coordinates: [[ring], [ring]] })] }, NOW);
    expect(features.map(({ name }) => name)).toEqual(["Thunderstorms possible", "Severe storms: enhanced risk", "Severe storms: enhanced risk"]);
    expect(new Set(features.map(({ id }) => id)).size).toBe(3);
  });

  it("refuses an outlook that has run out or is not one; an empty one is a quiet day", () => {
    expect(() => parseStormOutlook({ features: [area("TSTM", { type: "Polygon", coordinates: [ring] }, "2026-12-27T12:00:00+00:00")] }, NOW)).toThrow();
    expect(() => parseStormOutlook({}, NOW)).toThrow();
    expect(parseStormOutlook({ features: [] }, NOW)).toEqual([]);
  });
});

it("puts the tapped mark on points only, never on the corners of a tapped area", () => {
  const spec = infoLayerSpecs(DEFAULT_MAP_PALETTE).find(({ id }) => id === INFO_LAYER_IDS.pointSelected);
  expect(JSON.stringify(spec?.filter)).toContain('["==",["geometry-type"],"Point"]');
});
