import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createPlacesApiSource, parsePlaceFeature, parsePlacesCollection } from "@/infrastructure/places";

const FIXTURE = JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/places/ride-ahead.json"), "utf8")) as {
  features: { properties: Record<string, unknown> }[];
};
const byName = (name: string) => FIXTURE.features.find((feature) => feature.properties["name"] === name)!;
const MARKET = "Winter Doylestown Farmers Market";

describe("places contract: ride-ahead fields", () => {
  it("reads the new fields and the brewery and sight kinds", () => {
    const parsed = parsePlacesCollection(FIXTURE);
    expect(parsed.dropped).toBe(0);
    expect(parsed.places.find((p) => p.name === MARKET)).toMatchObject({
      pick: { score: 0.7361, chore: false, lead: true, kind: "market" },
      onArrival: { state: "on", text: "On until 1 PM" },
      timeZone: "America/New_York",
      aheadMiles: 11.4,
      etaMinutes: 19,
      tags: [],
    });
    expect(parsed.places.find((p) => p.kind === "sight")).toMatchObject({ category: "museum", imageSourceUrl: expect.stringContaining("wikipedia") });
    expect(parsed.places.find((p) => p.kind === "sight")?.hours).toContain("We-Sa");
    expect(parsed.places.find((p) => p.kind === "brewery")).toMatchObject({ reviewCount: 120, status: "day" });
  });

  it("adds nothing when the fields are missing", () => {
    const feature = byName(MARKET);
    const bare = { ...feature.properties };
    for (const key of ["pick", "on_arrival", "arrive_at", "eta_min", "ahead_mi"]) delete bare[key];
    const place = parsePlaceFeature({ ...feature, properties: bare });
    expect(place).not.toBeNull();
    for (const key of ["pick", "onArrival", "arriveAt", "etaMinutes", "aheadMiles"]) expect(place).not.toHaveProperty(key);
  });

  it.each([
    ["an arrival state nobody knows", { on_arrival: { state: "probably", text: "Open" } }],
    ["an arrival with no words", { on_arrival: { state: "on" } }],
    ["a pick with no score", { pick: { chore: false } }],
    ["a pick that is not an object", { pick: "good" }],
  ])("drops a feature with %s rather than half-map it", (_label, broken) => {
    const feature = byName(MARKET);
    expect(parsePlaceFeature({ ...feature, properties: { ...feature.properties, ...broken } })).toBeNull();
  });

  it("asks the provider for stops ahead with the key and nothing about the rider", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json(FIXTURE));
    const source = createPlacesApiSource({ baseUrl: "https://provider.example", apiKey: "k", fetch });
    const result = await source.rideAhead!({ position: { lon: -75.1, lat: 40.3 }, headingDegrees: 90, speedMph: 40 });
    expect(result).toMatchObject({ availability: "available", askAgain: { afterMiles: 5, afterSeconds: 45 } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://provider.example/api/v1/ride/ahead");
    expect(init!.headers).toEqual({ "content-type": "application/json", authorization: "Bearer k", accept: "application/json" });
    expect(JSON.parse(init!.body as string)).toEqual({ position: [-75.1, 40.3], heading: 90, speed_mph: 40 });
  });

  it("is unavailable, not empty, when the provider fails", async () => {
    for (const fetch of [async () => new Response("", { status: 500 }), async () => Response.json({ nope: true }), async () => { throw new Error("timeout"); }]) {
      const source = createPlacesApiSource({ baseUrl: "https://provider.example", fetch });
      expect(await source.rideAhead!({ position: { lon: -75, lat: 40 } })).toMatchObject({ availability: "unavailable", places: [] });
    }
  });
});
