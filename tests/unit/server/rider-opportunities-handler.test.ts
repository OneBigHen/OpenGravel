import { beforeEach, describe, expect, it, vi } from "vitest";

import { createDiscoverCoordinator } from "@/application/discover";
import type { RiderOpportunitiesBody } from "@/application/discover/rider-opportunities-contract";
import {
  clearRiderOpportunitiesCache,
  handleRiderOpportunitiesNear,
  handleRiderOpportunitiesRoute,
} from "@/server/rider-opportunities/handler";

const NOW = Date.parse("2026-09-24T16:00:00.000Z");

describe("rider opportunities handler", () => {
  beforeEach(() => clearRiderOpportunitiesCache());

  it("answers each part on its own and leaves happy hours and unrecognised events out", async () => {
    const ask = async (part: string) => {
      const response = await handleRiderOpportunitiesNear(
        new Request(`http://localhost/api/rider-opportunities?lat=40.136&lon=-75.435&radiusMiles=100&part=${part}`),
        { env: { OGV_PLACES_FIXTURE: "1" }, now: () => NOW },
      );
      expect(response.status).toBe(200);
      return (await response.json()) as RiderOpportunitiesBody;
    };
    const events = await ask("events");
    expect(events.mode).toBe("near");
    expect(events.searchedRadiusMiles).toBe(100);
    expect(events.sources.map((source) => source.id)).toEqual(["events.henning.rodeo"]);
    expect(events.opportunities).toEqual([]);
    const places = await ask("places");
    expect(places.sources.map((source) => source.id)).toEqual(["osm-rider-places"]);
  });

  function collection(features: readonly unknown[], meta: Record<string, unknown> = {}) {
    return Response.json({ type: "FeatureCollection", features, meta: { contract: "1.0", ...meta } });
  }

  function feature(id: string, name: string, start: string, extra: Record<string, unknown> = {}) {
    return {
      type: "Feature",
      id: `ev:${id}`,
      geometry: { type: "Point", coordinates: [-75.43, 40.14] },
      properties: { kind: "event", name, status: "upcoming", url: `https://events.example/${id}`, start_utc: start, ...extra },
    };
  }

  const ENV = { OGV_EVENTS_API_URL: "https://events.example" };
  const WINDOW = "from=2026-10-02T22:00:00.000Z&to=2026-10-05T04:00:00.000Z";
  const URL_EVENTS = `http://localhost/api/rider-opportunities?lat=40.136&lon=-75.435&radiusMiles=30&part=events&${WINDOW}`;

  it("asks the events app for the chosen local days, saves the answer and serves it when the app dies", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("kinds")).toBe("event");
      expect(url.searchParams.get("from")).toBe("2026-10-02");
      expect(url.searchParams.get("days")).toBe("3");
      return collection([
        feature("1", "Fall Car Show", "2026-10-03T15:00:00.000Z", { is_free: true }),
        feature("2", "Toddler Story Time", "2026-10-03T15:00:00.000Z"),
        feature("3", "Cancelled Harvest Festival", "2026-10-03T15:00:00.000Z", { event_status: "cancelled" }),
        feature("4", "Harvest Festival", "2026-10-09T15:00:00.000Z"),
      ], { from: "2026-10-02" });
    });
    vi.stubGlobal("fetch", fetcher);
    let clock = NOW;
    const ask = async () => (await (await handleRiderOpportunitiesNear(new Request(URL_EVENTS), { env: ENV, now: () => clock })).json()) as RiderOpportunitiesBody;
    const first = await ask();
    expect(first.opportunities.map((item) => [item.name, item.reason])).toEqual([["Fall Car Show", "Car show or meet · free"]]);
    expect(first.savedAt).toBeUndefined();
    const calls = fetcher.mock.calls.length;
    await ask();
    expect(fetcher).toHaveBeenCalledTimes(calls);

    fetcher.mockImplementation(async () => new Response("down", { status: 503 }));
    clock = NOW + 10 * 60_000;
    const stale = await ask();
    expect(stale.opportunities).toHaveLength(1);
    expect(stale.savedAt).toBe(new Date(NOW).toISOString());
    vi.unstubAllGlobals();
  });

  it("says events could not be checked rather than calling the day empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    const body = (await (await handleRiderOpportunitiesNear(new Request(URL_EVENTS), { env: ENV, now: () => NOW })).json()) as RiderOpportunitiesBody;
    expect(body.opportunities).toEqual([]);
    expect(body.sources).toEqual([expect.objectContaining({ status: "unavailable" })]);
    vi.unstubAllGlobals();
  });

  it("says so when an older events app cannot look that far ahead", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => collection([])));
    const body = (await (await handleRiderOpportunitiesNear(new Request(URL_EVENTS), { env: ENV, now: () => NOW })).json()) as RiderOpportunitiesBody;
    expect(body.sources).toEqual([expect.objectContaining({ status: "partial", reason: "Events that far ahead are not available yet." })]);
    vi.unstubAllGlobals();
  });

  it("does not wait for a slow Wikimedia and says to ask again", async () => {
    const response = await handleRiderOpportunitiesNear(
      new Request("http://localhost/api/rider-opportunities?lat=40.136&lon=-75.435&radiusMiles=30&part=places"),
      {
        env: { OGV_PLACES_FIXTURE: "1" },
        now: () => NOW,
        slowSourceMs: 0,
        wikimediaSource: { id: "wikimedia", label: "Wikimedia", search: () => new Promise(() => undefined) },
      },
    );
    const body = (await response.json()) as RiderOpportunitiesBody;
    expect(body.pending).toBe(true);
  }, 10_000);

  it("switches to route mode without requiring rider location", async () => {
    const request = new Request("http://localhost/api/rider-opportunities", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        line: [
          { lon: -75.45, lat: 40.12 },
          { lon: -75.42, lat: 40.15 },
        ],
      }),
    });
    const response = await handleRiderOpportunitiesRoute(request, {
      env: { OGV_PLACES_FIXTURE: "1" },
      discoverCoordinator: createDiscoverCoordinator({ sources: [] }),
      now: () => NOW,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      mode: string;
      searchedRadiusMiles: number | null;
      opportunities: Array<{ name: string; kind: string }>;
    };
    expect(body.mode).toBe("route");
    expect(body.searchedRadiusMiles).toBeNull();
    expect(body.opportunities.some((item) => item.kind === "event")).toBe(true);
  });
  it("includes bounded Wikimedia discoveries alongside Places and preserves incomplete coverage", async () => {
    const search = vi.fn(async (area: unknown, signal: AbortSignal) => {
      expect(area).toBeDefined();
      expect(signal).toBeInstanceOf(AbortSignal);
      return {
        status: "ok" as const,
        reason: null,
        places: [
          {
            id: "wiki:overlook",
            name: "Mountain overlook",
            category: "viewpoint" as const,
            categories: ["viewpoint" as const],
            coordinate: { lon: -75.435, lat: 40.136 },
            description: "A documented scenic overlook.",
            image: null,
            wikidataId: "Q1",
            facts: {},
            tags: [],
            confidence: 0.9,
            provenance: [
              {
                sourceId: "wikimedia",
                sourceLabel: "Wikimedia",
                recordId: "Q1",
                url: "https://en.wikipedia.org/wiki/Example",
                retrievedAt: new Date(NOW).toISOString(),
              },
            ],
          },
        ],
      };
    });
    const response = await handleRiderOpportunitiesNear(
      new Request(
        "http://localhost/api/rider-opportunities?lat=40.136&lon=-75.435&radiusMiles=100",
      ),
      {
        env: { OGV_PLACES_FIXTURE: "1" },
        now: () => NOW,
        wikimediaSource: { id: "wikimedia", label: "Wikimedia", search },
      },
    );
    const body = (await response.json()) as {
      opportunities: readonly { name: string }[];
      sources: readonly { id: string; status: string }[];
    };
    expect(body.opportunities.map((item) => item.name)).toContain(
      "Mountain overlook",
    );
    expect(search).toHaveBeenCalledTimes(1);
    const area = search.mock.calls[0]?.[0] as {
      samples: readonly { radiusMeters: number }[];
    };
    expect(area.samples.length).toBeLessThanOrEqual(12);
    expect(area.samples.every((sample) => sample.radiusMeters <= 10000)).toBe(
      true,
    );
    expect(body.sources).toContainEqual(
      expect.objectContaining({ id: "wikimedia", status: "partial" }),
    );
  });
});
