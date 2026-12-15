import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PlaceMatch } from "@/application/geocoding/place-search";
import type { PlacesSource } from "@/application/places/places-source";
import type { NearbyPlace } from "@/application/places/types";
import { haversine } from "@/domain/geometry/analysis";
import type { TomTomPlaceSearch } from "@/infrastructure/geocoding/tomtom";
import { clearFoodRunCache, handleFoodRunRequest, ringCenters } from "@/server/places/food-runs";

const AT = { lat: 40.634, lon: -75.99 };
const url = (query: string) => new URL(`http://localhost/api/places/runs?${query}`);
const match = (id: string): PlaceMatch => ({ id, name: id, label: id, context: "", provider: "tomtom", coordinate: { lat: 40.9, lon: -75.99 } });

beforeEach(() => clearFoodRunCache());

describe("food run ring", () => {
  it("puts eight centres about 22 mi out, north first", () => {
    const centres = ringCenters(AT);
    expect(centres).toHaveLength(8);
    for (const centre of centres) expect(haversine(AT, centre)).toBeCloseTo(36_000, -2);
    expect(centres[0]!.lat).toBeGreaterThan(AT.lat);
  });
});

describe("GET /api/places/runs", () => {
  it("refuses an unknown kind or a missing place", async () => {
    expect((await handleFoodRunRequest(url("kind=tacos&lat=40&lon=-75"), {})).status).toBe(400);
    expect((await handleFoodRunRequest(url("kind=bbq&lat=40"), {})).status).toBe(400);
  });

  it("asks TomTom at eight ring points, dedupes, survives one failing, and caches", async () => {
    const search = vi.fn<TomTomPlaceSearch["search"]>()
      .mockResolvedValueOnce([match("a"), match("b")])
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([match("b"), match("c")]);
    const pause = vi.fn(async () => undefined);
    const deps = { tomtom: { search }, pause };
    const result = await handleFoodRunRequest(url("kind=ice-cream&lat=40.634&lon=-75.99"), deps);
    // Eight ring points, and the one TomTom refused asked once more.
    expect(search).toHaveBeenCalledTimes(9);
    expect(search.mock.calls[0]![0]).toMatchObject({ query: "ice cream", radiusMeters: 26_000, limit: 25, exact: true });
    expect(search.mock.calls[8]![0].center).toEqual(search.mock.calls[1]![0].center);
    // Four at a time, a pause before the second batch and before the retry: TomTom takes ~5 a second.
    expect(pause).toHaveBeenCalledTimes(2);
    expect(result.body).toMatchObject({ status: "ok", kind: "ice-cream" });
    expect((result.body as unknown as { places: { place: PlaceMatch }[] }).places.map((entry) => entry.place.id)).toEqual(["a", "b", "c"]);
    await handleFoodRunRequest(url("kind=ice-cream&lat=40.634&lon=-75.99"), deps);
    expect(search).toHaveBeenCalledTimes(9);
  });

  it("says unavailable, not empty, when every ring search fails or there is no key", async () => {
    const down = { tomtom: { search: vi.fn<TomTomPlaceSearch["search"]>().mockRejectedValue(new Error("down")) }, pause: async () => undefined };
    expect((await handleFoodRunRequest(url("kind=coffee&lat=40.634&lon=-75.99"), down)).body).toMatchObject({ status: "unavailable" });
    expect((await handleFoodRunRequest(url("kind=coffee&lat=40.6&lon=-75.9"), {})).body).toMatchObject({ status: "unavailable" });
  });

  it("reads happy hours and events from the places feed", async () => {
    const feedPlace = (kind: NearbyPlace["kind"], extra: Partial<NearbyPlace> = {}) => ({
      id: `${kind}:1`, kind, name: "Barrel and Ale", coordinate: { lat: 40.4, lon: -75.6 }, category: "Bar", label: "3 PM–5 PM",
      status: "later", city: "Boyertown", address: "1 Main St", specials: ["$1 off drafts"], schedule: "Mon–Fri 3–5 PM",
      startUtc: "2026-06-13T19:00:00Z", endUtc: "2026-06-13T21:00:00Z", rating: null, popular: false, dogFriendly: null, patio: null,
      url: "https://example.org", mapsUrl: null, offRouteMiles: null, routeMile: null, ...extra,
    }) as unknown as NearbyPlace;
    const inExtent = vi.fn<PlacesSource["inExtent"]>().mockResolvedValue({
      availability: "available", fetchedAt: "2026-06-13T17:00:00Z", attribution: "test",
      places: [feedPlace("happy_hour"), feedPlace("event", { name: "Bike Night", motorcycleSpecific: true, venue: "Dealer lot", category: "meetup" })],
    });
    const places = { id: "test", inExtent, alongRoute: vi.fn() } as unknown as PlacesSource;
    const happy = await handleFoodRunRequest(url("kind=happy-hour&lat=40.634&lon=-75.99"), { places });
    expect(inExtent.mock.calls[0]![1]).toEqual({ kinds: ["happy_hour"], window: "today" });
    const box = inExtent.mock.calls[0]![0];
    expect(box.east - box.west).toBeLessThanOrEqual(1.5);
    expect(happy.body).toMatchObject({ status: "ok", places: [{ specials: ["$1 off drafts"], untilUtc: "2026-06-13T21:00:00Z" }] });
    const events = await handleFoodRunRequest(url("kind=events&lat=40.634&lon=-75.99"), { places });
    expect(inExtent.mock.calls[1]![1]).toEqual({ kinds: ["event"], window: "week" });
    expect(events.body).toMatchObject({ status: "ok", places: [{ motorcycle: true, about: "Dealer lot · meetup", when: "3 PM–5 PM" }] });

    // Happy hours are today's: the answer is asked again after an hour, events keep theirs for three.
    let clock = Date.parse("2026-06-13T23:30:00Z");
    const deps = { places, now: () => clock };
    clearFoodRunCache();
    await handleFoodRunRequest(url("kind=happy-hour&lat=40.634&lon=-75.99"), deps);
    await handleFoodRunRequest(url("kind=events&lat=40.634&lon=-75.99"), deps);
    const asked = inExtent.mock.calls.length;
    clock += 61 * 60 * 1000;
    await handleFoodRunRequest(url("kind=happy-hour&lat=40.634&lon=-75.99"), deps);
    await handleFoodRunRequest(url("kind=events&lat=40.634&lon=-75.99"), deps);
    expect(inExtent.mock.calls.length).toBe(asked + 1);
    expect(inExtent.mock.calls.at(-1)![1]).toEqual({ kinds: ["happy_hour"], window: "today" });
  });
});
