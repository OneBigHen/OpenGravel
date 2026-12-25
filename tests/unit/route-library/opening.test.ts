import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { CatalogEntry } from "@/application/explore/catalog";
import { decodeLine } from "@/application/route-library/geometry";
import { hasTransit, mapName, namedNearest, openingLabel, pickOpening, pickOpeningGravel } from "@/application/route-library/opening";
import type { IndexRow } from "@/application/route-library/types";
import type { Coordinate } from "@/domain/ride/types";
import { openingResponse } from "@/server/route-library/http";

const row = (id: string, west: number, south: number, over: Partial<IndexRow> = {}): IndexRow => ({
  id, n: id, k: "road", t: "twisty" as IndexRow["t"], q: 5, mi: 60, st: ["PA"], p: [west, south], pp: "start",
  bb: [west, south, west + 0.1, south + 0.1], f: 1, s: 0, c: "_p~iF~ps|U_ulLnnqC", sf: "p", ...over,
});

/** A wandering loop: never far from its own start. */
const loop = (lon: number, lat: number): readonly Coordinate[] =>
  Array.from({ length: 80 }, (_, step) => ({ lon: lon + Math.sin(step / 6) * 0.15, lat: lat + Math.cos(step / 6) * 0.1 }));

const shared = (id: string, lon: number, lat: number, over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id, source: "catalog", name: id, region: "PA", summary: "", distanceKm: 120, provenance: "",
  bounds: { west: lon - 0.15, south: lat - 0.1, east: lon + 0.15, north: lat + 0.1 },
  geometry: loop(lon, lat), surfaceSummary: "Mixed · 36 mi unpaved · 14 mi unknown", ...over,
});

describe("the rides on the map before we know where the rider is", () => {
  it("takes the best roads with a line, in the region, a day long", () => {
    const picked = pickOpening([
      row("good", -76, 40.5), row("trail-area", -75, 40.5, { k: "area" as IndexRow["k"] }), row("poor", -77, 40.5, { q: 3 }),
      row("no-miles", -75, 41, { mi: null }), row("week-long", -76, 41, { mi: 400 }), row("far-away", -84, 36), row("no-line", -77, 41, { c: null, f: 0 }), row("surface-not-recorded", -76.5, 41.5, { sf: null }),
    ]);
    expect(picked.map((ride) => ride.id)).toEqual(["good"]);
  });

  it("spreads out before it puts a second ride in the same corner, and never a third", () => {
    const corner = ["a", "b", "c"].map((id) => row(id, -76.02, 40.4));
    const picked = pickOpening([...corner, row("z", -75, 41.2)], 10).map((ride) => ride.id);
    expect(picked).toHaveLength(3);
    expect(picked.indexOf("z")).toBe(1);
    expect(pickOpening([...corner, row("z", -75, 41.2)], 2).map((ride) => ride.id)).toContain("z");
  });

  it("takes shared rides with measured gravel only, the most gravel first", () => {
    const picked = pickOpeningGravel([
      shared("some", -76, 40.6, { surfaceSummary: "Mostly paved · 9 mi gravel" }), shared("most", -75, 41),
      shared("paved", -77, 41, { surfaceSummary: "Paved" }), shared("unmeasured", -77, 40.2, { surfaceSummary: "52 mi unknown" }),
    ]);
    expect(picked.map((entry) => entry.id)).toEqual(["most", "some"]);
  });

  it("leaves out a ride with a highway trip to its start", () => {
    const turnpike = Array.from({ length: 60 }, (_, step) => ({ lon: -76.8 + step * 0.012, lat: 40.2 + Math.sin(step / 5) * 0.004 }));
    expect(hasTransit(loop(-76, 40.6))).toBe(false);
    expect(hasTransit([])).toBe(false);
    expect(hasTransit([...turnpike, ...loop(-76, 40.6)])).toBe(true);
    expect(pickOpeningGravel([shared("transit", -76, 40.6, { geometry: turnpike })])).toEqual([]);
  });

  it("still answers with the shared rides when there is no library", async () => {
    const body = await openingResponse([shared("most", -75, 41)]).json() as { rides: { id: string; line: string; gravel: boolean }[] };
    expect(body.rides).toMatchObject([{ id: "most", gravel: true }]);
    expect(decodeLine(body.rides[0]!.line).length).toBeGreaterThan(5);
  });

  it("sends the words for the map with each line", async () => {
    const body = await openingResponse([shared("Berks-Bucks-Lehigh - the long way round", -75, 41)]).json() as { rides: unknown[] };
    expect(body.rides).toMatchObject([{ name: "Berks-Bucks-Lehigh", kind: "gravel", miles: expect.closeTo(74.6, 1) }]);
  });

  it("shortens a name at its first break, else at a word, and never to nothing", () => {
    expect(mapName("Route 611 North, Easton to Bushkill")).toBe("Route 611 North");
    expect(mapName("Gold Mine Road")).toBe("Gold Mine Road");
    expect(mapName("Gold Mine Road to Route 125")).toBe("Gold Mine Road");
    expect(mapName("Forty Fort to Jim Thorpe")).toBe("Forty Fort to Jim Thorpe");
    expect(mapName("PA 144: Pleasant Gap to Galeton")).toBe("PA 144");
    expect(mapName("Co, Road 119: Canisteo\u2013Cameron Mills")).toBe("Co, Road 119");
    expect(mapName("Chester\u2013Mendham\u2013Lamington Fall Scenic Road")).toBe("Chester\u2013Mendham\u2026");
    expect(mapName("Explore Conowingo Dam and the river roads")).toBe("Explore Conowingo Dam");
    expect(mapName("Supercalifragilisticexpialidocious").length).toBeLessThanOrEqual(26);
  });

  it("says the length and the kind under the name, and no length nobody knows", () => {
    expect(openingLabel({ name: "Gold Mine Road", miles: 34.6, kind: "twisty" })).toBe("Gold Mine Road\n35 mi twisty");
    expect(openingLabel({ name: "Gold Mine Road", miles: null, kind: "gravel" })).toBe("Gold Mine Road\ngravel");
  });

  it("names the rides nearest the rider first, on the line beside them, and none on another or on the rider", () => {
    const from = { lon: -76, lat: 40.6 };
    /** Room for a name on each side of the rider. */
    const around = (lon: number) => loop(lon, 40.6).map((point) => ({ lon: lon + (point.lon - lon) * 3, lat: 40.6 + (point.lat - 40.6) * 3 }));
    const rides = [{ id: "far", geometry: loop(-77.4, 40) }, { id: "no-line", geometry: [] }, { id: "near", geometry: around(-76) }, { id: "beside", geometry: around(-75.9) }];
    const named = namedNearest(rides, from);
    expect(named.map(({ ride }) => ride.id)).toEqual(["beside", "near", "far", "no-line"]);
    const spots = [from, ...named.flatMap(({ at }) => at ?? [])];
    expect(spots).toHaveLength(4);
    for (const [index, a] of spots.entries()) for (const b of spots.slice(index + 1)) {
      expect(Math.abs(a.lon - b.lon) * 84.5 >= 30 || Math.abs(a.lat - b.lat) * 111.3 >= 13).toBe(true);
    }
    for (const { ride, at } of named) if (at !== undefined) expect(ride.geometry).toContain(at);
  });

  it("keeps the order and the starts while nobody knows where the rider is, and a crowded ride keeps its start", () => {
    const rides = [{ geometry: loop(-78, 40) }, { geometry: loop(-76, 40.6) }];
    expect(namedNearest(rides, null)).toEqual(rides.map((ride) => ({ ride, at: ride.geometry[0] })));
    const speck = [{ lon: -76, lat: 40.6 }, { lon: -76.001, lat: 40.6 }];
    expect(namedNearest([{ geometry: speck }], speck[0]!)[0]!.at).toBe(speck[0]);
  });
});
