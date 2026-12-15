import { describe, expect, it } from "vitest";

import {
  PASSPORT_GAP_METERS,
  classifyPassportPlace,
  collectionProgress,
  nearestUnstamped,
  placeDestinationDocument,
  placesAlongRoute,
  stampTraces,
  type PassportPlace,
  type PassportTrace,
} from "@/application/passport";

const METERS_PER_DEGREE_LAT = 111_194.9;
const BRIDGE: PassportPlace = { id: "osm:w1", name: "Knecht's Covered Bridge", collection: "covered-bridges", lon: -75.3, lat: 40.5 };
const FALLS: PassportPlace = { id: "osm:n2", name: "Hawk Falls", collection: "waterfalls", lon: -75.3, lat: 40.52 };

/** A due-north line through `lon`, every ~50 m, from `fromLat` to `toLat`. */
function northLine(lon: number, fromLat: number, toLat: number): { lon: number; lat: number }[] {
  const points: { lon: number; lat: number }[] = [];
  const step = 50 / METERS_PER_DEGREE_LAT;
  for (let lat = fromLat; lat <= toLat; lat += step) points.push({ lon, lat });
  return points;
}

/** Degrees of longitude for a distance east of the bridge at its latitude. */
const eastDegrees = (meters: number, lat = 40.5): number => meters / (METERS_PER_DEGREE_LAT * Math.cos((lat * Math.PI) / 180));

function trace(rideId: string, riddenAt: string, geometry: PassportTrace["geometry"]): PassportTrace {
  return { rideId, name: `Ride ${rideId}`, riddenAt, geometry };
}

describe("classifyPassportPlace", () => {
  it("keeps only covered bridges from the bridge category", () => {
    expect(classifyPassportPlace(["bridge"], "Knecht's Covered Bridge")).toBe("covered-bridges");
    expect(classifyPassportPlace(["bridge"], "Hunter Street Bridge")).toBeNull();
  });

  it("puts a place in the first collection that matches", () => {
    expect(classifyPassportPlace(["ruins", "viewpoint"], "Old Fort Lookout")).toBe("overlooks");
    expect(classifyPassportPlace(["quirky", "waterfall"], "Odd Falls")).toBe("waterfalls");
    expect(classifyPassportPlace(["quirky"], "Giant Chicken")).toBe("roadside");
    expect(classifyPassportPlace(["roadside"], "Giant Teapot")).toBe("roadside");
    expect(classifyPassportPlace(["ruins"], "Fort Hunter")).toBe("ruins");
    expect(classifyPassportPlace(["museum"], "A Museum")).toBeNull();
  });
});

describe("stampTraces", () => {
  it("stamps a ride that passes 40 m from a covered bridge and not one that passes 70 m away", () => {
    const near = trace("near", "2026-06-01T12:00:00Z", northLine(BRIDGE.lon + eastDegrees(40), 40.49, 40.51));
    const far = trace("far", "2026-06-02T12:00:00Z", northLine(BRIDGE.lon + eastDegrees(70), 40.49, 40.51));
    expect(stampTraces([BRIDGE], [near])).toEqual([{ placeId: BRIDGE.id, rideId: "near", stampedAt: "2026-06-01T12:00:00Z" }]);
    expect(stampTraces([BRIDGE], [far])).toEqual([]);
  });

  it("stamps from the segment between two fixes, not only from the fixes", () => {
    // Two fixes 1.2 km apart with the bridge 20 m off the middle of the segment.
    const sparse = trace("sparse", "2026-06-01T12:00:00Z", [
      { lon: BRIDGE.lon + eastDegrees(20), lat: 40.5 - 600 / METERS_PER_DEGREE_LAT },
      { lon: BRIDGE.lon + eastDegrees(20), lat: 40.5 + 600 / METERS_PER_DEGREE_LAT },
    ]);
    expect(stampTraces([BRIDGE], [sparse]).map((stamp) => stamp.placeId)).toEqual([BRIDGE.id]);
  });

  it("does not stamp everything under a GPS gap", () => {
    const gap = trace("gap", "2026-06-01T12:00:00Z", [
      { lon: BRIDGE.lon, lat: 40.5 - 2_500 / METERS_PER_DEGREE_LAT },
      { lon: BRIDGE.lon, lat: 40.5 + 2_500 / METERS_PER_DEGREE_LAT },
    ]);
    expect(5_000).toBeGreaterThan(PASSPORT_GAP_METERS);
    expect(stampTraces([BRIDGE], [gap])).toEqual([]);
  });

  it("uses each collection's own radius", () => {
    const at300 = trace("a", "2026-06-01T12:00:00Z", northLine(BRIDGE.lon + eastDegrees(300, 40.52), 40.5, 40.54));
    // 300 m is inside a waterfall's 400 m but far outside a covered bridge's 60 m.
    expect(stampTraces([FALLS], [at300]).map((stamp) => stamp.placeId)).toEqual([FALLS.id]);
    expect(stampTraces([BRIDGE], [trace("b", "2026-06-01T12:00:00Z", northLine(BRIDGE.lon + eastDegrees(300), 40.49, 40.51))])).toEqual([]);
  });

  it("gives the stamp to the first ride, whatever order the rides arrive in", () => {
    const line = northLine(BRIDGE.lon, 40.49, 40.51);
    const later = trace("later", "2026-07-01T12:00:00Z", line);
    const earlier = trace("earlier", "2026-06-01T12:00:00Z", line);
    expect(stampTraces([BRIDGE], [later, earlier])).toEqual([{ placeId: BRIDGE.id, rideId: "earlier", stampedAt: "2026-06-01T12:00:00Z" }]);
  });

  it("ignores rides with no valid time, one point, or broken coordinates", () => {
    const line = northLine(BRIDGE.lon, 40.49, 40.51);
    expect(stampTraces([BRIDGE], [trace("t", "not a time", line)])).toEqual([]);
    expect(stampTraces([BRIDGE], [trace("one", "2026-06-01T12:00:00Z", [line[0]!])])).toEqual([]);
    expect(stampTraces([BRIDGE], [trace("nan", "2026-06-01T12:00:00Z", [{ lon: Number.NaN, lat: 40.5 }, { lon: BRIDGE.lon, lat: 40.5 }])])).toEqual([]);
    expect(stampTraces([], [trace("empty", "2026-06-01T12:00:00Z", line)])).toEqual([]);
  });

  it("matches a 300 km track against 1,200 places fast enough to run on every page open (a timing bound loose enough for a busy CI runner)", () => {
    const places: PassportPlace[] = Array.from({ length: 1_200 }, (_, index) => ({
      id: `osm:n${index}`,
      name: `Place ${index}`,
      collection: "waterfalls" as const,
      lon: -77 + (index % 40) * 0.05,
      lat: 39.5 + Math.floor(index / 40) * 0.05,
    }));
    // A winding line of ~300 km at 10 m spacing: 30,000 points.
    const geometry: { lon: number; lat: number }[] = [];
    for (let i = 0; i < 30_000; i += 1) {
      geometry.push({ lon: -77 + (i / 30_000) * 2 + Math.sin(i / 400) * 0.1, lat: 39.5 + (i / 30_000) * 1.5 + Math.cos(i / 300) * 0.05 });
    }
    stampTraces(places, [trace("warm", "2026-06-01T12:00:00Z", geometry.slice(0, 200))]);
    const started = performance.now();
    stampTraces(places, [trace("long", "2026-06-01T12:00:00Z", geometry)]);
    expect(performance.now() - started).toBeLessThan(400);
  });
});

describe("placesAlongRoute", () => {
  const line = northLine(BRIDGE.lon + eastDegrees(30), 40.49, 40.53);

  it("lists places on a planned line in route order, split by what is already stamped", () => {
    const along = placesAlongRoute([FALLS, BRIDGE], line, []);
    expect(along.fresh.map((place) => place.id)).toEqual([BRIDGE.id, FALLS.id]);
    expect(along.stamped).toEqual([]);
    const after = placesAlongRoute([FALLS, BRIDGE], line, [{ placeId: BRIDGE.id }]);
    expect(after.fresh.map((place) => place.id)).toEqual([FALLS.id]);
    expect(after.stamped.map((place) => place.id)).toEqual([BRIDGE.id]);
  });

  it("leaves out places off the line", () => {
    expect(placesAlongRoute([BRIDGE], northLine(BRIDGE.lon + eastDegrees(500), 40.49, 40.51), [])).toEqual({ fresh: [], stamped: [] });
  });

  it("does not treat a long straight stretch of a planned line as a gap", () => {
    const straight = [{ lon: BRIDGE.lon, lat: 40.5 - 3_000 / METERS_PER_DEGREE_LAT }, { lon: BRIDGE.lon, lat: 40.5 + 3_000 / METERS_PER_DEGREE_LAT }];
    expect(placesAlongRoute([BRIDGE], straight, []).fresh).toHaveLength(1);
  });
});

describe("progress", () => {
  it("counts stamps per collection, in collection order", () => {
    const rows = collectionProgress([BRIDGE, FALLS, { ...BRIDGE, id: "osm:w9" }], [{ placeId: BRIDGE.id }]);
    expect(rows.map((row) => [row.id, row.stamped, row.total])).toEqual([
      ["covered-bridges", 1, 2],
      ["waterfalls", 0, 1],
      ["overlooks", 0, 0],
      ["roadside", 0, 0],
      ["ruins", 0, 0],
    ]);
  });

  it("lists the nearest places not yet stamped", () => {
    const places: PassportPlace[] = [0, 1, 2, 3].map((i) => ({ ...BRIDGE, id: `osm:w${i}`, lat: 40.5 + i * 0.01 }));
    const near = nearestUnstamped(places, [{ placeId: "osm:w0" }], "covered-bridges", { lon: BRIDGE.lon, lat: 40.5 }, 2);
    expect(near.map((entry) => entry.place.id)).toEqual(["osm:w1", "osm:w2"]);
    expect(near[0]!.meters).toBeGreaterThan(1_000);
  });
});

describe("placeDestinationDocument", () => {
  it("builds a fresh ride whose destination is the place and whose start is left to the planner", () => {
    const document = placeDestinationDocument(FALLS, { now: "2026-06-01T12:00:00Z" });
    expect(document.revision).toBe(0);
    expect(document.title).toBe("Hawk Falls");
    expect(document.intent.shape).toBe("destination");
    expect(document.intent.start).toBeNull();
    expect(document.intent.finish).toMatchObject({ kind: "finish", coordinate: { lon: FALLS.lon, lat: FALLS.lat }, label: "Hawk Falls" });
  });
});

describe("covered bridges are bridges", () => {
  it("counts a named or described covered bridge, never the road or park named after one", async () => {
    const { classifyPassportPlace } = await import("@/application/passport/collections");
    expect(classifyPassportPlace(["bridge"], "Knecht's Covered Bridge")).toBe("covered-bridges");
    expect(classifyPassportPlace(["bridge"], "Hollingshead Covered Bridge Number 40")).toBe("covered-bridges");
    expect(classifyPassportPlace(["bridge"], "Covered bridge on Hollow Horn Road")).toBe("covered-bridges");
    expect(classifyPassportPlace(["bridge"], "Covered Bridge Road")).not.toBe("covered-bridges");
    expect(classifyPassportPlace(["bridge"], "Covered Bridge Park")).not.toBe("covered-bridges");
    expect(classifyPassportPlace(["bridge"], "Thomas Covered Bridge Road")).not.toBe("covered-bridges");
  });
});
