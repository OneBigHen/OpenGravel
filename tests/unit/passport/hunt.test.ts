import { describe, expect, it } from "vitest";

import { HUNT_MAX_MILES, HUNT_MAX_STOPS, huntDocument, huntTour, type PassportPlace } from "@/application/passport";

const HOME = { lon: -76.3, lat: 40.04 };
const MILE_LAT = 1 / 69.09;
const MILE_LON = 1 / (69.09 * Math.cos((40.04 * Math.PI) / 180));

/** A covered bridge `north` and `east` miles from HOME. */
function bridge(id: string, north: number, east: number): PassportPlace {
  return { id, name: `${id} Covered Bridge`, collection: "covered-bridges", lon: HOME.lon + east * MILE_LON, lat: HOME.lat + north * MILE_LAT };
}

describe("huntTour", () => {
  it("rides the closest unstamped places in the order that makes the shortest loop", () => {
    // A square around home: the shortest loop goes round it, never across.
    const places = [bridge("n", 5, 0), bridge("s", -5, 0), bridge("e", 0, 5), bridge("w", 0, -5)];
    const tour = huntTour(places, [], "covered-bridges", HOME)!;
    expect(tour.places).toHaveLength(4);
    const ids = tour.places.map((place) => place.id).join("");
    // Round the square one way or the other, starting anywhere: n e s w in cyclic order.
    expect(["nesw", "eswn", "swne", "wnes", "nwse", "wsen", "senw", "enws"]).toContain(ids);
    // Out 5 mi, four sides of ~7.07 mi minus one, back 5 mi: about 31 straight miles, × 1.3 for roads.
    expect(tour.miles).toBeGreaterThan(36);
    expect(tour.miles).toBeLessThan(45);
    // Every place is 5 mi out: "all within 5 mi".
    expect(tour.withinMiles).toBe(5);
  });

  it("skips stamped places, other collections and anything past 30 miles, and takes at most five", () => {
    const near = [1, 2, 3, 4, 5, 6, 7].map((miles) => bridge(`b${miles}`, miles, 0));
    const falls: PassportPlace = { id: "falls", name: "Hawk Falls", collection: "waterfalls", lon: HOME.lon, lat: HOME.lat + 0.5 * MILE_LAT };
    const far = bridge("far", 40, 0);
    const tour = huntTour([...near, falls, far], [{ placeId: "b1" }], "covered-bridges", HOME)!;
    expect(tour.places.map((place) => place.id).sort()).toEqual(["b2", "b3", "b4", "b5", "b6"]);
    expect(tour.places).toHaveLength(HUNT_MAX_STOPS);
    // All due north: ride out to the farthest and back, the stops in a line.
    expect(tour.places.map((place) => place.id)).toEqual(["b2", "b3", "b4", "b5", "b6"]);
  });

  it("fits the hunt in one ride, taking the pair that rides well together", () => {
    // Places 20 mi out in every direction: going round them all is far more than a ride.
    const places = [bridge("n", 20, 0), bridge("e", 0, 20), bridge("s", -20, 0), bridge("w", 0, -20), bridge("ne", 14, 14)];
    const tour = huntTour(places, [], "covered-bridges", HOME)!;
    expect(tour.miles).toBeLessThanOrEqual(HUNT_MAX_MILES);
    expect(tour.places.length).toBeGreaterThanOrEqual(2);
    expect(tour.places.length).toBeLessThan(5);
    // The pair is two neighbours (n and ne, or e and ne), never opposite sides of home.
    expect(tour.places.map((place) => place.id)).toContain("ne");
  });

  it("takes a tight group a little farther out over a scattered few", () => {
    const scattered = [bridge("east", 0, 25), bridge("west", 0, -25), bridge("north", 25, 0), bridge("south", -25, 0)];
    const group = [bridge("g1", 1, 26), bridge("g2", -1, 26), bridge("g3", 0, 27)];
    const tour = huntTour([...scattered, ...group], [], "covered-bridges", HOME)!;
    expect(tour.places.map((place) => place.id).sort()).toEqual(["east", "g1", "g2", "g3"]);
    expect(tour.miles).toBeLessThanOrEqual(HUNT_MAX_MILES);
  });

  it("makes places collected together one stop: a bridge mapped twice is ridden once", () => {
    const geigers = bridge("geigers", 3, 0);
    const twin = { ...bridge("geiger", 3, 0), name: "Geiger Covered Bridge", lat: geigers.lat + 0.0003 };
    const tour = huntTour([geigers, twin, bridge("rex", 0, 4), bridge("wehr", -3, 1)], [], "covered-bridges", HOME)!;
    expect(tour.places.map((place) => place.id).sort()).toEqual(["geigers", "rex", "wehr"]);
  });

  it("names a stop by its own name, not a description, when a place is mapped twice", () => {
    const described = { ...bridge("penn", 3, 0), name: "Covered bridge on Penn Grant Road" };
    const named = { ...bridge("neffs", 3, 0), name: "Neff's Mill Covered Bridge", lat: described.lat + 0.00002 };
    const tour = huntTour([described, named, bridge("rex", 0, 4)], [], "covered-bridges", HOME)!;
    const stop = tour.places.find((place) => place.name === "Neff's Mill Covered Bridge")!;
    // The name moves; the stop stays at the closer entry, so whatever it collected it still collects.
    expect({ id: stop.id, lat: stop.lat }).toEqual({ id: "penn", lat: described.lat });
    expect(tour.places.map((place) => place.name)).not.toContain("Covered bridge on Penn Grant Road");
  });

  it("keeps a real name that happens to say \"on\"", () => {
    const real = { ...bridge("real", 3, 0), name: "Bridge on the Conodoguinet" };
    const twin = { ...bridge("twin", 3, 0), name: "Old Mill Bridge", lat: real.lat + 0.00002 };
    const tour = huntTour([real, twin, bridge("rex", 0, 4)], [], "covered-bridges", HOME)!;
    expect(tour.places.map((place) => place.name)).toContain("Bridge on the Conodoguinet");
  });

  it("is no hunt with fewer than two places in reach", () => {
    expect(huntTour([bridge("one", 3, 0), bridge("far", 45, 0)], [], "covered-bridges", HOME)).toBeNull();
    expect(huntTour([bridge("a", 3, 0), bridge("b", 4, 0)], [{ placeId: "a" }], "covered-bridges", HOME)).toBeNull();
    expect(huntTour([], [], "covered-bridges", HOME)).toBeNull();
  });

  it("rides the same places the same way every time", () => {
    const places = [bridge("a", 3, 3), bridge("b", 3, -3), bridge("c", -3, 3), bridge("d", -3, -3)];
    const first = huntTour(places, [], "covered-bridges", HOME)!.places.map((place) => place.id);
    const again = huntTour([...places].reverse(), [], "covered-bridges", HOME)!.places.map((place) => place.id);
    expect(again).toEqual(first);
  });
});

describe("huntDocument", () => {
  it("is a fresh loop with each place a stop in riding order, its start left to the planner", () => {
    const tour = huntTour([bridge("n", 5, 0), bridge("e", 0, 5), bridge("s", -5, 0)], [], "covered-bridges", HOME)!;
    const document = huntDocument(tour, "Covered bridges loop", { now: "2026-06-01T12:00:00Z" });
    expect(document.revision).toBe(0);
    expect(document.title).toBe("Covered bridges loop");
    expect(document.intent.shape).toBe("loop");
    expect(document.intent.start).toBeNull();
    expect(document.intent.finish).toBeNull();
    expect(document.intent.stops.map((stop) => stop.label)).toEqual(tour.places.map((place) => place.name));
    expect(document.intent.stops[0]).toMatchObject({
      kind: "stop",
      coordinate: { lon: tour.places[0]!.lon, lat: tour.places[0]!.lat },
      provenance: { type: "search", provider: "passport", placeId: tour.places[0]!.id },
    });
    expect(document.history.baseIntent).toEqual(document.intent);
    expect(Object.isFrozen(document)).toBe(true);
  });

  it("starts where the hunt was measured from, when given", () => {
    const tour = huntTour([bridge("n", 5, 0), bridge("e", 0, 5)], [], "covered-bridges", HOME)!;
    const document = huntDocument(tour, "Covered bridges loop", {
      now: "2026-06-01T12:00:00Z",
      start: { coordinate: HOME, label: "Home", provenance: { type: "search", provider: "home", query: "Home" } },
    });
    expect(document.revision).toBe(0);
    expect(document.intent.shape).toBe("loop");
    expect(document.intent.start).toMatchObject({ kind: "start", coordinate: HOME, label: "Home" });
    expect(document.intent.stops).toHaveLength(2);
  });
});
