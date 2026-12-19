import { afterEach, describe, expect, it, vi } from "vitest";

import { clearPassportCache, handlePassportPlaces, passportPlacesFromIndex } from "@/server/passport/handler";
import { createPassportPlacesLoader, parsePassportPlaces } from "@/application/passport/places-source";

const INDEX = {
  version: 1,
  builtAt: "2026-12-01T00:00:00Z",
  places: [
    { id: "osm:w1", name: "Knecht's Covered Bridge", c: ["bridge"], at: [-75.30001234, 40.5] },
    { id: "osm:w2", name: "Hunter Street Bridge", c: ["bridge"], at: [-75.4, 40.6] },
    { id: "osm:n3", name: "Hawk Falls", c: ["waterfall", "nature"], at: [-75.5, 40.7], f: { x: 1 } },
    { id: "osm:n4", name: "  ", c: ["viewpoint"], at: [-75.5, 40.7] },
    { id: "osm:n5", name: "Bad spot", c: ["viewpoint"], at: [-275.5, 40.7] },
    { id: "osm:n6", name: "Old Fort", c: ["ruins"], at: [-75.6, 40.8] },
    { id: "osm:n6", name: "Old Fort again", c: ["ruins"], at: [-75.6, 40.8] },
    "junk",
  ],
};

afterEach(() => clearPassportCache());

describe("passportPlacesFromIndex", () => {
  it("serves only passport places, compact and de-duplicated", () => {
    const body = passportPlacesFromIndex(INDEX)!;
    expect(body.status).toBe("ok");
    expect(body.builtAt).toBe("2026-12-01T00:00:00Z");
    expect(body.places).toEqual([
      { id: "osm:w1", name: "Knecht's Covered Bridge", collection: "covered-bridges", lon: -75.30001, lat: 40.5 },
      { id: "osm:n3", name: "Hawk Falls", collection: "waterfalls", lon: -75.5, lat: 40.7 },
      { id: "osm:n6", name: "Old Fort", collection: "ruins", lon: -75.6, lat: 40.8 },
    ]);
  });

  it("rejects something that is not an index", () => {
    expect(passportPlacesFromIndex(null)).toBeNull();
    expect(passportPlacesFromIndex({ places: "no" })).toBeNull();
  });
});

describe("handlePassportPlaces", () => {
  it("answers 200 unavailable, never an empty passport, when no index is configured", async () => {
    const result = await handlePassportPlaces({ env: {} });
    expect(result.status).toBe(200);
    expect(result.body.status).toBe("unavailable");
  });

  it("answers unavailable when the file is missing, unreadable JSON, or has no passport places", async () => {
    for (const read of [
      () => Promise.reject(new Error("ENOENT")),
      () => Promise.resolve("{not json"),
      () => Promise.resolve(JSON.stringify({ places: [{ id: "osm:w2", name: "Hunter Street Bridge", c: ["bridge"], at: [-75, 40] }] })),
    ]) {
      clearPassportCache();
      expect((await handlePassportPlaces({ env: { OGV_DISCOVER_OSM_PLACES: "/x.json" }, read })).body.status).toBe("unavailable");
    }
  });

  it("reads the index once and reuses it until it goes stale", async () => {
    const read = vi.fn(async () => JSON.stringify(INDEX));
    let now = 1_000;
    const deps = { env: { OGV_DISCOVER_OSM_PLACES: "/x.json" }, read, now: () => now };
    expect((await handlePassportPlaces(deps)).body.status).toBe("ok");
    now += 60_000;
    await handlePassportPlaces(deps);
    expect(read).toHaveBeenCalledTimes(1);
    now += 11 * 60_000;
    await handlePassportPlaces(deps);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("retries a missing index soon", async () => {
    let now = 1_000;
    let present = false;
    const read = vi.fn(async () => { if (!present) throw new Error("ENOENT"); return JSON.stringify(INDEX); });
    const deps = { env: { OGV_DISCOVER_OSM_PLACES: "/x.json" }, read, now: () => now };
    expect((await handlePassportPlaces(deps)).body.status).toBe("unavailable");
    present = true;
    now += 61_000;
    expect((await handlePassportPlaces(deps)).body.status).toBe("ok");
  });
});

describe("the browser's reader", () => {
  const answer = passportPlacesFromIndex(INDEX)!;

  it("parses a good answer and treats anything else as unavailable", () => {
    expect(parsePassportPlaces(answer)).toMatchObject({ status: "ok" });
    expect(parsePassportPlaces({ status: "unavailable", reason: "x" })).toEqual({ status: "unavailable" });
    expect(parsePassportPlaces({ status: "ok", places: [] })).toEqual({ status: "unavailable" });
    expect(parsePassportPlaces({ status: "ok", places: [{ id: "a", name: "b", collection: "nope", lon: 1, lat: 2 }] })).toEqual({ status: "unavailable" });
    expect(parsePassportPlaces("junk")).toEqual({ status: "unavailable" });
  });

  it("keeps a good answer for the page, and a failure for only a moment", async () => {
    let now = 0;
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(new Response(JSON.stringify(answer)));
    const load = createPassportPlacesLoader({ fetch: fetchMock as unknown as typeof fetch, now: () => now });
    expect((await load()).status).toBe("unavailable");
    expect((await load()).status).toBe("unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    now += 31_000;
    expect((await load()).status).toBe("ok");
    await load();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks again at once when the rider taps Try again, but never doubles a good answer", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(new Response(JSON.stringify(answer)));
    const load = createPassportPlacesLoader({ fetch: fetchMock as unknown as typeof fetch, now: () => 0 });
    expect((await load()).status).toBe("unavailable");
    expect((await load({ fresh: true })).status).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await load({ fresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("one place, one stamp", () => {
  it("keeps a bridge mapped twice under two spellings once, and namesakes far apart twice", async () => {
    const { passportPlacesFromIndex } = await import("@/server/passport/handler");
    const body = passportPlacesFromIndex({ version: 1, builtAt: "x", places: [
      { id: "osm:n1", name: "Sheards Mill Covered Bridge", c: ["bridge", "history"], at: [-75.278164, 40.45482] },
      { id: "osm:w2", name: "Sheard's Mill Covered Bridge", c: ["bridge", "history"], at: [-75.27814, 40.454776] },
      { id: "osm:n3", name: "Twin Falls", c: ["waterfall"], at: [-75.5, 40.9] },
      { id: "osm:n4", name: "Twin Falls", c: ["waterfall"], at: [-77.5, 41.5] },
    ] });
    expect(body?.places.map((place) => place.id)).toEqual(["osm:n1", "osm:n3", "osm:n4"]);
  });
});
