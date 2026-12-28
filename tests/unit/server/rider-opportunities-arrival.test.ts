import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { rankThingEvents } from "@/application/discover/things";
import { parsePlacesCollection } from "@/infrastructure/places";
import { handleRiderOpportunitiesRoute } from "@/server/rider-opportunities/handler";

const fixture = JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/places/ride-ahead.json"), "utf8")) as {
  features: { properties: Record<string, unknown> }[];
};
const withArrival = (name: string, on_arrival: { state: string; text: string }) => {
  const feature = fixture.features.find((f) => f.properties["name"] === name)!;
  return { ...feature, properties: { ...feature.properties, on_arrival, route_mile: 10, off_route_mi: 0.2 } };
};

afterEach(() => vi.unstubAllGlobals());

describe("along the route, judged for the minute of arrival", () => {
  it("asks with the riding time, drops over and closed, and words the reason", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({
      type: "FeatureCollection",
      meta: {},
      features: [
        withArrival("Winter Doylestown Farmers Market", { state: "on", text: "On until 1 PM" }),
        withArrival("James A. Michener Art Museum", { state: "closed", text: "Closed when you get there" }),
        withArrival("Revere Restaurant", { state: "over", text: "Happy hour is over by then" }),
        withArrival("Sample Brewing", { state: "unknown", text: "Hours not known" }),
      ],
    }));
    vi.stubGlobal("fetch", fetch);
    const response = await handleRiderOpportunitiesRoute(
      new Request("http://x", {
        method: "POST",
        body: JSON.stringify({ line: [{ lon: -75.2, lat: 40.3 }, { lon: -75.1, lat: 40.31 }], routeDurationSeconds: 3_600, routeDistanceMeters: 50_000, departAt: "2027-01-02T15:00:00Z" }),
      }),
      {
        env: { OGV_PLACES_API_URL: "https://provider.example" },
        discoverCoordinator: { discover: async () => ({ places: [], sources: [] }) } as never,
      },
    );
    const call = fetch.mock.calls.find(([url]) => String(url).endsWith("/places/along"))!;
    expect(JSON.parse(call[1]!.body as string)).toMatchObject({
      depart_at: "2027-01-02T15:00:00.000Z", duration_min: 60, picks: true, kinds: ["event", "happy_hour", "brewery"],
    });
    const body = await response.json();
    expect(body.opportunities.map((item: { name: string; reason: string }) => [item.name, item.reason]).sort()).toEqual([
      ["Sample Brewing", "Hours not known"],
      ["Winter Doylestown Farmers Market", "On until 1 PM"],
    ]);
    expect(body.opportunities.find((item: { name: string }) => item.name === "Sample Brewing")).toMatchObject({ kind: "place", category: "brewery", timingFit: "unknown" });
  });

  it("leaves chores out of the near-me events and lets the pick score settle ties", () => {
    const market = parsePlacesCollection(fixture).places[0]!;
    const context = { now: "2027-01-01T00:00:00Z", center: { lon: -75.2, lat: 40.3 } };
    const twin = (id: string, name: string, score: number, chore = false) =>
      ({ ...market, id: id as typeof market.id, name, venue: name, pick: { ...market.pick!, score, chore } });
    const ranked = rankThingEvents([twin("ev:low", "Apple Market", 0.1), twin("ev:high", "Zebra Market", 0.9), twin("ev:chore", "Chore Market", 1, true)], context);
    expect(ranked.map((item) => item.id).sort()).toEqual(["place:ev:high", "place:ev:low"]);
    expect(ranked.find((item) => item.id === "place:ev:high")!.score).toBeGreaterThan(ranked.find((item) => item.id === "place:ev:low")!.score - 0.45);
  });
});
