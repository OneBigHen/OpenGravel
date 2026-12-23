import { describe, expect, it } from "vitest";

import { dedupePlaces } from "@/application/discover/dedupe";
import { eventTheme, rankThingEvents, rankThingPlaces } from "@/application/discover/things";
import type { InterestingPlace } from "@/application/discover/types";
import { asPlaceId, type NearbyPlace } from "@/application/places/types";

const NOW = "2026-10-02T12:00:00.000Z";
const CENTER = { lon: -75.1, lat: 40.18 };
const CONTEXT = { now: NOW, center: CENTER };

function event(name: string, extra: Partial<NearbyPlace> = {}): NearbyPlace {
  return {
    id: asPlaceId(`ev:${name}`), kind: "event", name, coordinate: { lon: -75.3, lat: 40.2 }, category: "other",
    label: "", status: "upcoming", city: "Ambler", address: "", specials: [], schedule: null,
    startUtc: "2026-10-03T15:00:00.000Z", endUtc: null, rating: null, popular: false, dogFriendly: null,
    patio: null, url: "https://events.example/x", mapsUrl: null, offRouteMiles: null, routeMile: null, ...extra,
  };
}

function place(id: string, name: string, category: InterestingPlace["category"], extra: Partial<InterestingPlace> = {}): InterestingPlace {
  return {
    id, name, category, categories: [category], coordinate: { lon: -75.3, lat: 40.3 }, description: null, image: null,
    wikidataId: null, facts: {}, tags: [], confidence: 0.6,
    provenance: [{ sourceId: "osm", sourceLabel: "OpenStreetMap", recordId: id, url: null, retrievedAt: NOW }],
    ...extra,
  };
}

describe("which events are worth a ride", () => {
  it("keeps rider events and leaves classes, story times and library nights out", () => {
    expect(eventTheme(event("Thursday Bike Night"))?.theme).toBe("moto");
    expect(eventTheme(event("Trivia Night", { venue: "Crooked Eye Brewery" }))?.label).toBe("Trivia at a brewery");
    expect(eventTheme(event("Holiday Light Show at Shady Brook Farm"))?.theme).toBe("lights");
    expect(eventTheme(event("Bristol Indoor Flea Market", { category: "market" }))?.theme).toBe("market");
    for (const dull of ["Baby Storytime", "Chair Yoga (Virtual)", "Movie Matinee: Misery", "Christmas Eve Worship", "Unlock the Box"]) {
      expect(eventTheme(event(dull))).toBeNull();
    }
    expect(eventTheme(event("Winter Festival", { venue: "Roslyn Branch Library" }))).toBeNull();
  });

  it("drops what is over, cancelled or outside the days asked", () => {
    const ranked = rankThingEvents([
      event("Harvest Festival"),
      event("Old Festival", { startUtc: "2026-10-01T10:00:00.000Z" }),
      event("Gone Festival", { eventStatus: "cancelled" }),
      event("Later Festival", { startUtc: "2026-10-20T10:00:00.000Z" }),
      event("Full Festival", { eventStatus: "sold_out" }),
    ], { ...CONTEXT, window: { from: NOW, to: "2026-10-05T04:00:00.000Z" } });
    expect(ranked.map((item) => [item.name, item.note ?? null])).toEqual([["Harvest Festival", null], ["Full Festival", "Sold out"]]);
  });
});

describe("the order on the list", () => {
  it("runs by the clock, however good each one is", () => {
    const names = rankThingEvents([
      event("Winery Festival", { startUtc: "2026-10-04T15:00:00.000Z" }),
      event("Ambler Farmers Market", { startUtc: "2026-10-03T13:00:00.000Z" }),
      event("Bike Night", { startUtc: "2026-10-03T22:00:00.000Z" }),
    ], CONTEXT).map((item) => item.name);
    expect(names).toEqual(["Ambler Farmers Market", "Bike Night", "Winery Festival"]);
  });
});

describe("one happening listed several times", () => {
  it("shows it once, and keeps two different things on the same street", () => {
    const names = rankThingEvents([
      event("Mummers Day Parade", { city: "Philadelphia" }),
      event("2027 Mummers Parade Philadelphia", { city: "Philadelphia" }),
      event("2027 Mummers Parade & Fancy Brigade Finale Tickets", { city: "Philadelphia" }),
      event("Ambler Farmers Market"),
      event("Ambler Tree Lighting"),
    ], CONTEXT).map((item) => item.name);
    expect(names.filter((name) => /Mummers/.test(name))).toHaveLength(1);
    expect(names).toEqual(expect.arrayContaining(["Ambler Farmers Market", "Ambler Tree Lighting"]));
  });
});

describe("places worth a ride", () => {
  it("states only facts as the reason and puts a covered bridge above a park", () => {
    const ranked = rankThingPlaces([
      place("a", "Some Park", "nature"),
      place("b", "Loux Covered Bridge", "bridge", { facts: { builtYear: 1874, heritage: ["National Register of Historic Places listed place"] } }),
      place("c", "Plain Road Bridge", "bridge"),
    ], CONTEXT);
    expect(ranked.map((item) => item.name)).toEqual(["Loux Covered Bridge", "Some Park"]);
    expect(ranked[0]!.reason).toBe("Covered bridge, built 1874, on the National Register");
  });

  it("dedupes thousands of places quickly and still joins the same one", () => {
    const many = Array.from({ length: 2_000 }, (_, index) =>
      place(`osm:n${index}`, `Place ${index}`, "scenic", { coordinate: { lon: -75 + (index % 50) * 0.02, lat: 40 + Math.floor(index / 50) * 0.02 } }));
    const twin = place("zz", "Place 7", "scenic", { coordinate: { lon: many[7]!.coordinate.lon + 0.002, lat: many[7]!.coordinate.lat } });
    const started = performance.now();
    const kept = dedupePlaces([...many, twin], () => 0);
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(kept).toHaveLength(2_000);
    expect(kept.find((item) => item.name === "Place 7")!.provenance).toHaveLength(2);
  });
});
