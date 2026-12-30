import { afterEach, describe, expect, it, vi } from "vitest";

import { encodePolyline, staticPointsMapUrl, staticAreaMap, staticRouteMapUrl } from "@/application/map/static-map";

describe("static route map", () => {
  it("encodes the polyline the way the API reads it", () => {
    // Google's documented example.
    expect(encodePolyline([
      { lat: 38.5, lon: -120.2 },
      { lat: 40.7, lon: -120.95 },
      { lat: 43.252, lon: -126.453 },
    ])).toBe("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  });

  it("builds a bounded Outdoors image URL with the route over a casing", () => {
    const line = Array.from({ length: 500 }, (_, index) => ({ lon: -75 + index / 1000, lat: 40 + Math.sin(index / 50) / 100 }));
    const url = staticRouteMapUrl(line, { token: "pk.test-token-123", width: 192, height: 128 });
    expect(url).toMatch(/^https:\/\/api\.mapbox\.com\/styles\/v1\/mapbox\/outdoors-v12\/static\/path-8\+ffffff/);
    expect(url).toContain("/auto/192x128@2x?");
    expect(url).toContain("access_token=pk.test-token-123");
    expect(url!.length).toBeLessThan(8000);
    expect(staticRouteMapUrl([], { token: "pk.x", width: 10, height: 10 })).toBeNull();
  });

  it("draws a Night list on the dark style, with a dark casing", () => {
    const line = [{ lon: -75.5, lat: 40.5 }, { lon: -75.2, lat: 40.7 }];
    const url = staticRouteMapUrl(line, { token: "pk.test-token-123", width: 256, height: 256, night: true });
    expect(url).toContain("/styles/v1/mapbox/dark-v11/static/path-8+1b2421");
    const points = staticPointsMapUrl(line, { token: "pk.test-token-123", width: 400, height: 225, night: true });
    expect(points).toContain("/styles/v1/mapbox/dark-v11/static/");
    // Day is unchanged.
    expect(staticPointsMapUrl(line, { token: "pk.test-token-123", width: 400, height: 225 }))
      .toContain("/styles/v1/mapbox/outdoors-v12/static/");
  });

  it("pins a planned ride's points, start blue and finish ember", () => {
    const url = staticPointsMapUrl([{ lon: -75.28, lat: 40.24 }, { lon: -75.13, lat: 40.31 }], { token: "pk.t", width: 400, height: 170 });
    expect(url).toContain("pin-s+397c96(-75.28000,40.24000),pin-s+d65a36(-75.13000,40.31000)/auto/400x170@2x");
    // One point: a town-level view around it.
    expect(staticPointsMapUrl([{ lon: -75.28, lat: 40.24 }], { token: "pk.t", width: 400, height: 170 })).toContain("/-75.28000,40.24000,11/");
    expect(staticPointsMapUrl([], { token: "pk.t", width: 400, height: 170 })).toBeNull();
  });
});

describe("the map around a ride's own line", () => {
  const line = [{ lon: -75.2, lat: 40.1 }, { lon: -74.8, lat: 40.2 }, { lon: -74.9, lat: 40.4 }];
  const box = { width: 540, height: 270, padding: 30 };

  it("fits the whole line inside the padding, as large as it goes", () => {
    const area = staticAreaMap(line, { token: "pk.x", ...box })!;
    const at = line.map(area.project);
    for (const { x, y } of at) {
      expect(x).toBeGreaterThanOrEqual(30); expect(x).toBeLessThanOrEqual(510);
      expect(y).toBeGreaterThanOrEqual(29.9); expect(y).toBeLessThanOrEqual(240.1);
    }
    expect(Math.max(...at.map(({ y }) => y)) - Math.min(...at.map(({ y }) => y))).toBeGreaterThan(205);
    // North is up, east is right.
    expect(at[2]!.y).toBeLessThan(at[0]!.y);
    expect(at[1]!.x).toBeGreaterThan(at[0]!.x);
  });

  it("asks Mapbox for a place, never for the ride", () => {
    const { url } = staticAreaMap(line, { token: "pk.x", night: true, ...box })!;
    expect(url).toMatch(/dark-v11\/static\/-75\.00000,40\.250\d+,[\d.]+\/540x270@2x\?/);
    expect(url).not.toContain("path-");
  });

  it("still places the line without a token, and keeps a tiny ride at street level", () => {
    const area = staticAreaMap([{ lon: -75, lat: 40 }, { lon: -75, lat: 40 }], { token: undefined, ...box })!;
    expect(area.url).toBeNull();
    expect(area.project({ lon: -75, lat: 40 })).toEqual({ x: 270, y: 135 });
    expect(staticAreaMap([{ lon: -75, lat: 40 }], { token: "pk.x", ...box })).toBeNull();
  });
});

describe("NEXT_PUBLIC_OGV_ROUTE_PICTURES=none", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("asks Mapbox for no still picture of any kind", () => {
    vi.stubEnv("NEXT_PUBLIC_OGV_ROUTE_PICTURES", " None ");
    const line = [{ lat: 40.87, lon: -75.73 }, { lat: 40.9, lon: -75.7 }];
    const options = { token: "pk.test-public-token-123456", width: 320, height: 200 };
    expect(staticRouteMapUrl(line, options)).toBeNull();
    expect(staticPointsMapUrl(line, options)).toBeNull();
    // The ride's own line is still placed, on no background.
    expect(staticAreaMap(line, { ...options, padding: 8 })?.url).toBeNull();
  });
});
