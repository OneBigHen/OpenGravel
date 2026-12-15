/**
 * The rider's map layers on the server (UX rework phase 8): provider payloads
 * become InfoFeatures, a failing provider is named instead of looking empty,
 * views are validated and clipped, and answers are cached per view.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearMapLayersCache,
  defaultProviders,
  handleMapLayersRequest,
  parseBounds,
  parseLayers,
  trafficTileUpstream,
} from "@/server/map-layers/handler";
import {
  knownRoadsProvider,
  nwsAlertsProvider,
  overpassQuery,
  parseNwsAlerts,
  parseOverpass,
  parseTomTomIncidents,
  parseTomTomStops,
  type LayerProvider,
} from "@/server/map-layers/providers";

const VIEW = { west: -75.6, south: 39.9, east: -75.0, north: 40.3 };

beforeEach(() => clearMapLayersCache());

describe("provider payloads", () => {
  it("reads TomTom stops inside the view with brand, street and phone", () => {
    const features = parseTomTomStops({
      results: [
        {
          id: "a1",
          poi: { name: "Wawa", brands: [{ name: "Wawa" }], categories: ["petrol station"], phone: "+1 610-555-0100" },
          address: { streetName: "Dekalb Pike", municipality: "King of Prussia" },
          position: { lat: 40.09, lon: -75.39 },
        },
        { id: "far", poi: { name: "Outside" }, position: { lat: 41.5, lon: -75.39 } },
      ],
    }, "fuel", VIEW);
    expect(features).toHaveLength(1);
    expect(features[0]).toMatchObject({
      id: "tomtom:a1",
      layerId: "fuel",
      name: "Wawa",
      detail: "Dekalb Pike, King of Prussia · +1 610-555-0100",
      brand: "Wawa",
      kinds: ["petrol station"],
      geometry: { type: "Point", coordinates: [-75.39, 40.09] },
    });
  });

  it("names TomTom incidents the way a rider says them, with delay and extent", () => {
    const [closure] = parseTomTomIncidents({
      incidents: [{
        type: "Feature",
        properties: { id: "t1", iconCategory: 8, magnitudeOfDelay: 4, events: [{ description: "Closed" }], from: "Main St", to: "Oak Ave", delay: 600 },
        geometry: { type: "LineString", coordinates: [[-75.5, 40.1], [-75.49, 40.1]] },
      }],
    });
    expect(closure).toMatchObject({ layerId: "live-traffic", name: "Road closed", detail: "Closed · +10 min · Main St → Oak Ave", weight: 4 });
    expect(closure?.geometry.type).toBe("LineString");
  });

  it("uses the configured NWS identity and checks the viewport center", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.weather.gov/alerts/active?point=40.1000,-75.3000");
      expect(new Headers(init?.headers).get("user-agent")).toBe("OpenGravel/1.0 (ops@example.com)");
      return Response.json({ type: "FeatureCollection", features: [] });
    });

    const features = await nwsAlertsProvider.load(VIEW, ["weather"], {
      fetch: fetcher as typeof fetch,
      env: { NWS_USER_AGENT: "OpenGravel/1.0 (ops@example.com)" },
    });

    expect(features).toEqual([]);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("turns NWS multipolygons into one alert area per part", () => {
    const ring = [[-75.5, 40], [-75.4, 40], [-75.4, 40.1], [-75.5, 40]];
    const features = parseNwsAlerts({
      features: [{ id: "w1", properties: { event: "Flood Watch", severity: "Moderate" }, geometry: { type: "MultiPolygon", coordinates: [[ring], [ring]] } }],
    });
    expect(features).toHaveLength(2);
    expect(features[0]).toMatchObject({ layerId: "weather", name: "Flood Watch" });
  });

  it("asks Overpass only for the public-land fallback and keeps other OSM tags out", () => {
    expect(overpassQuery(VIEW, ["fuel"])).toBeNull();
    const query = overpassQuery(VIEW, ["public-land"]);
    expect(query).toContain("out center");
    expect(query).not.toContain("out geom");
    const features = parseOverpass({
      elements: [
        { type: "way", id: 1, center: { lat: 40.05, lon: -75.3 }, tags: { boundary: "protected_area", name: "State Game Lands", operator: "PA Game Commission" } },
        { type: "way", id: 2, center: { lat: 40.06, lon: -75.4 }, tags: { highway: "track", ref: "FS 123", surface: "gravel" } },
      ],
    }, ["public-land"]);
    expect(features.map((feature) => [feature.layerId, feature.name, feature.detail])).toEqual([
      ["public-land", "State Game Lands", "PA Game Commission"],
    ]);
    expect(features[0]?.geometry).toEqual({ type: "Point", coordinates: [-75.3, 40.05] });
  });

  it("serves great roads twistiest first from the local catalogue", async () => {
    const provider = knownRoadsProvider({
      curvyRoadsNear: () => [
        { id: "a", name: "", rating: 1200, line: [{ lon: -75.5, lat: 40 }, { lon: -75.4, lat: 40 }] },
        { id: "b", name: "Decker Road", rating: 5200, line: [{ lon: -75.5, lat: 40.1 }, { lon: -75.4, lat: 40.1 }] },
      ],
      gravelCorridorsNear: () => [],
    });
    const features = await provider.load(VIEW, ["great-roads"], { fetch, env: {} });
    expect(features.map((feature) => feature.name)).toEqual(["Decker Road", "Twisty road"]);
  });

  it("draws gravel from the routing Gravel Atlas when it is installed", async () => {
    const corridor = (id: string, kind: "dirt" | "backroad", quality: number) => ({
      id, kind, quality, geometry: [{ lon: -75.5, lat: 40 }, { lon: -75.4, lat: 40 }],
      lengthMeters: 4_000, longestDirtRunMeters: 3_219, bendShare: 0.3, francoScore: 0, curvaturePerKm: 1.2,
      reversible: false, gradeMix: {}, maxTrackGrade: null, legalConfidence: 1,
      access: { legal: true, unknownRestrictionFlags: [], sandShare: 0 },
      seasonal: { closed: false, seasonalClosed: false, flags: [] },
      sourceIds: [], areaHints: [], entryLinks: 1, exitLinks: 1,
    });
    const old = vi.fn(() => []);
    const provider = knownRoadsProvider(
      { curvyRoadsNear: () => [], gravelCorridorsNear: old },
      {
        availability: () => ({ available: true, path: "x", schemaVersion: 3, corridorCount: 2 }),
        corridorsNear: (_bounds: unknown, kind: string) => kind === "dirt" ? [corridor("d", "dirt", 0.4)] : [corridor("b", "backroad", 0.9)],
      } as never,
    );
    const features = await provider.load(VIEW, ["gravel"], { fetch, env: {} });
    expect(features.map((feature) => [feature.name, feature.detail])).toEqual([
      ["Dirt road", "2.5 mi of dirt · twisty"],
    ]);
    expect(old).not.toHaveBeenCalled();
  });
});

describe("handleMapLayersRequest", () => {
  const url = (query: string): URL => new URL(`http://x/api/map-layers?${query}`);

  it("validates the view and the layers", () => {
    expect(parseBounds(null)).toBeTypeOf("string");
    expect(parseBounds("-75,40,-76,41")).toBeTypeOf("string");
    expect(parseLayers("fuel,nonsense")).toBeTypeOf("string");
    expect(parseLayers("traffic-flow")).toBeTypeOf("string");
    expect(parseLayers("fuel,traffic-flow,fuel")).toEqual(["fuel"]);
    expect(parseLayers("fuel,cell-towers,road-surface")).toEqual(["fuel"]);
  });

  it("clips a huge view to the served span around its centre", () => {
    const bounds = parseBounds("-80,35,-70,45");
    expect(bounds).toEqual({ west: -75.8, south: 39.5, east: -74.2, north: 40.5 });
  });

  it("names a failing provider and still serves the others, then caches per view", async () => {
    const good: LayerProvider = {
      id: "roads",
      layers: ["great-roads"],
      ttlMs: 60_000,
      load: vi.fn(async () => [{ id: "r", layerId: "great-roads", name: "Road", detail: null, weight: 1, geometry: { type: "LineString", coordinates: [[-75.5, 40], [-75.4, 40]] } }] as const),
    };
    const bad: LayerProvider = { id: "tomtom", layers: ["fuel"], ttlMs: 60_000, load: vi.fn(async () => { throw new Error("down"); }) };
    const deps = { env: {}, providers: [good, bad], now: () => 1_000 };
    const first = await handleMapLayersRequest(url("bbox=-75.6,39.9,-75.0,40.3&layers=great-roads,fuel"), deps);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ unavailable: ["tomtom"] });
    expect("features" in first.body && first.body.features).toHaveLength(1);
    await handleMapLayersRequest(url("bbox=-75.6,39.9,-75.0,40.3&layers=great-roads,fuel"), deps);
    expect(good.load).toHaveBeenCalledTimes(1);
    expect(bad.load).toHaveBeenCalledTimes(2);
  });

  it("answers from the fixture when asked", async () => {
    const result = await handleMapLayersRequest(url("bbox=-75.6,39.9,-75.0,40.3&layers=fuel,gravel"), { env: { OGV_MAP_LAYERS_FIXTURE: "1" } });
    expect("features" in result.body && result.body.features.map((feature) => feature.layerId)).toEqual(["fuel", "gravel"]);
  });

  it("serves rider-picked rides from one process-wide provider", () => {
    const first = defaultProviders({}).find((provider) => provider.layers.includes("rider-picked"));
    const second = defaultProviders({}).find((provider) => provider.layers.includes("rider-picked"));
    expect(first).toBeDefined();
    expect(first?.id).toBe("catalog");
    // Its simplified catalog must survive between requests, so the provider is
    // the same object every time, not a fresh cache per request.
    expect(second).toBe(first);
  });

  it("builds a keyed traffic tile URL only for a valid tile and a configured key", () => {
    expect(trafficTileUpstream(10, 1, 1, {})).toBeNull();
    expect(trafficTileUpstream(10, 2000, 1, { TOMTOM_API_KEY: "k" })).toBeNull();
    expect(trafficTileUpstream(10, 300, 380, { TOMTOM_API_KEY: "k" })).toContain("/flow/relative0/10/300/380.png?key=k&tileSize=512");
  });
});

describe("stops along a route", () => {
  it("samples the route, keeps stations within a mile, in route order, and measures the gaps", async () => {
    const { handleStopsAlong } = await import("@/server/map-layers/along");
    const { gapSummary } = await import("@/application/map-layers");
    // A straight 30-mile route east along 40°N.
    const line = [[-75.6, 40], [-75.03, 40]];
    const fetcher = vi.fn(async (url: string) => {
      const lon = Number(new URL(url).searchParams.get("lon"));
      expect(new URL(url).searchParams.get("openingHours")).toBe("nextSevenDays");
      expect(new URL(url).searchParams.get("timeZone")).toBe("iana");
      return new Response(JSON.stringify({
        results: [
          { id: `near-${lon.toFixed(1)}`, poi: { name: "Near", timeZone: { ianaId: "America/New_York" }, openingHours: {
            mode: "nextSevenDays", timeRanges: [{
              startTime: { date: "2026-12-12", hour: 7, minute: 0 },
              endTime: { date: "2026-12-12", hour: 21, minute: 30 },
            }],
          } }, position: { lat: 40.001, lon: Number(lon.toFixed(1)) } },
          { id: "far", poi: { name: "Far" }, position: { lat: 40.2, lon } },
        ],
      }));
    });
    const result = await handleStopsAlong({ line, layer: "fuel" }, { env: { TOMTOM_API_KEY: "k" }, fetch: fetcher as unknown as typeof fetch });
    expect(result.status).toBe(200);
    if (!("stops" in result.body)) throw new Error("expected stops");
    expect(result.body.available).toBe(true);
    expect(result.body.stops.every((stop) => stop.feature.name === "Near")).toBe(true);
    expect(result.body.stops[0]?.feature).toMatchObject({
      hours: { zone: "America/New_York", ranges: [["2026-12-12T07:00", "2026-12-12T21:30"]] },
    });
    const along = result.body.stops.map((stop) => stop.alongMeters);
    expect([...along].sort((a, b) => a - b)).toEqual(along);
    const summary = gapSummary(result.body.stops, 48_500, 20_000);
    expect(summary.longestGapMeters).toBeGreaterThan(0);
  });

  it("refuses a non-stop layer and answers unavailable without a key", async () => {
    const { handleStopsAlong } = await import("@/server/map-layers/along");
    const line = [[-75.6, 40], [-75.5, 40]];
    expect((await handleStopsAlong({ line, layer: "weather" }, { env: { TOMTOM_API_KEY: "k" } })).status).toBe(400);
    expect((await handleStopsAlong({ line, layer: "fuel" }, { env: {} })).body).toEqual({ stops: [], available: false });
  });
});

describe("layer snapshot freshness and concurrent requests", () => {
  it("coalesces simultaneous requests for the same provider view", async () => {
    let finish: ((features: readonly never[]) => void) | undefined;
    const load = vi.fn(() => new Promise<readonly never[]>((resolve) => { finish = resolve; }));
    const provider: LayerProvider = { id: "firms", layers: ["active-fire"], ttlMs: 600_000, load };
    const url = new URL("http://x/api/map-layers?bbox=-75.6,39.9,-75,40.3&layers=active-fire");
    const first = handleMapLayersRequest(url, { providers: [provider], env: {} });
    const second = handleMapLayersRequest(url, { providers: [provider], env: {} });
    expect(load).toHaveBeenCalledTimes(1);
    finish?.([]);
    await Promise.all([first, second]);
  });
  it("flags a cached frame when its observation ages past the stale threshold", async () => {
    let clock = 100_000;
    const provider: LayerProvider = { id: "firms", layers: ["active-fire"], ttlMs: 600_000, load: async () => [], snapshot: async () => ({ features: [], freshness: [{ layerId: "active-fire", source: "NASA FIRMS", fetchedAt: new Date(clock).toISOString(), observedAt: new Date(clock).toISOString(), stale: false, staleAfterMs: 60_000, note: "Coverage gaps unknown" }] }) };
    const url = new URL("http://x/api/map-layers?bbox=-75.6,39.9,-75,40.3&layers=active-fire");
    await handleMapLayersRequest(url, { providers: [provider], env: {}, now: () => clock });
    clock += 61_000;
    const result = await handleMapLayersRequest(url, { providers: [provider], env: {}, now: () => clock });
    expect("freshness" in result.body && result.body.freshness?.[0]?.stale).toBe(true);
  });
});
it("isolates shared provider work from the first caller cancelling its viewport", async () => {
  const controller = new AbortController();
  let finish: (() => void) | undefined;
  const provider: LayerProvider = { id: "firms", layers: ["active-fire"], ttlMs: 60_000, load: (_bounds, _layers, context) => new Promise((resolve, reject) => {
    context.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    finish = () => resolve([]);
  }) };
  const url = new URL("http://x/api/map-layers?bbox=-75.6,39.9,-75,40.3&layers=active-fire");
  const first = handleMapLayersRequest(url, { env: {}, providers: [provider] }, controller.signal);
  const second = handleMapLayersRequest(url, { env: {}, providers: [provider] });
  controller.abort();
  finish?.();
  const answer = await second;
  expect("unavailable" in answer.body && answer.body.unavailable).toEqual([]);
  await first;
});
