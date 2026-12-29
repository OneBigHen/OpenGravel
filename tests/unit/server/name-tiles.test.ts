import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { describe, expect, it, vi } from "vitest";

import type { IndexedPlace, PlaceIndex } from "@/server/geocoding/place-index";
import { createTileCache } from "@/server/places/name-tile-cache";
import { nameTile, signName, tileAddress, tileArea } from "@/server/places/name-tiles";
import { pointTile } from "@/server/places/vector-tile";

const HATBORO = { z: 14, x: 4773, y: 6192 };
const box = tileArea(HATBORO);
/** A place somewhere on the tile: 0 to 1 from its west and its north edge. */
const at = (id: number, name: string, kind: string, east: number, south: number, more: Partial<IndexedPlace> = {}) => ({
  kind,
  place: { id: `og:${id}`, name, what: "Restaurant", town: "", region: "PA", street: "", brand: "", weight: 0.3, coordinate: { lat: box.north + (box.south - box.north) * south, lon: box.west + (box.east - box.west) * east }, ...more },
});
const indexOf = (found: ReturnType<typeof at>[] | null): PlaceIndex => ({ namesWithin: () => found }) as unknown as PlaceIndex;
const drawn = (tile: Uint8Array | null) => {
  if (tile === null || tile.length === 0) return [];
  const layer = new VectorTile(new PbfReader(tile)).layers["poi_label"]!;
  return Array.from({ length: layer.length }, (_, nth) => layer.feature(nth)).map((feature) => ({ ...feature.properties, id: feature.id, at: feature.loadGeometry()[0]![0]!, geo: feature.toGeoJSON(HATBORO.x, HATBORO.y, HATBORO.z).geometry }));
};

describe("our own names as map tiles", () => {
  it("writes a tile the map's own reader can read, with every place where it is", () => {
    const [diner] = drawn(nameTile(indexOf([at(7, "Daddypops Café", "food", 0.25, 0.75)]), HATBORO));
    expect(diner).toMatchObject({ id: 7, name: "Daddypops Café", class: "food_and_drink", maki: "restaurant", filterrank: 0 });
    const [lon, lat] = (diner!.geo as unknown as { coordinates: [number, number] }).coordinates;
    expect(lon).toBeCloseTo(box.west + (box.east - box.west) * 0.25, 4);
    expect(lat).toBeCloseTo(box.north + (box.south - box.north) * 0.75, 4);
    expect(pointTile("poi_label", [])).toHaveLength(0);
  });

  it("names the pump, the diner and the motel of a block before its third pizzeria", () => {
    const block = [...["A", "B", "C"].map((name, nth) => at(nth + 1, `Pizza ${name}`, "food", 0.03, 0.02 + nth * 0.03, { weight: 0.44 })), at(8, "Sunoco", "gas", 0.05, 0.05), at(9, "Inn", "lodging", 0.08, 0.08)];
    const names = drawn(nameTile(indexOf(block), HATBORO)).sort((a, b) => Number(a["filterrank" as never]) - Number(b["filterrank" as never])).map((entry) => (entry as unknown as { name: string }).name);
    expect(names).toEqual(["Sunoco", "Pizza A", "Inn", "Pizza B", "Pizza C"]);
  });

  it("lists a business once, and one with the same name across town again", () => {
    expect(drawn(nameTile(indexOf([at(1, "Wawa", "gas", 0.5, 0.5), at(2, "Wawa", "shop", 0.51, 0.51), at(3, "Wawa #171", "gas", 0.9, 0.9)]), HATBORO)).map(({ id }) => id).sort()).toEqual([1, 3]);
  });

  it("leaves out what has no sign: rental homes, offices, and what lies on the next tile", () => {
    expect(drawn(nameTile(indexOf([at(1, "Hawksbill Homes", "lodging", 0.5, 0.5, { what: "Holiday rental home" }), at(2, "Dr. Lee", "place", 0.2, 0.2, { what: "Dental clinic" }), at(3, "Next door", "food", 1.2, 0.5)]), HATBORO))).toEqual([]);
  });

  it("names food, drink, groceries, motorcycle shops and overlooks, never a salon, a bank or a car shop", () => {
    const rows = [["Diner", "food", "Diner"], ["Cellars", "beer", "Winery"], ["Giant", "shop", "Grocery store"], ["Moto", "moto", "Motorcycle repair"], ["Bake Oven Knob", "view", "Overlook"], ["Farm Stand", "place", "Farmers market"], ["Knecht's", "sight", "Covered bridge"],
      ["Nails", "place", "Nail salon"], ["Bank", "place", "Bank"], ["Body Shop", "place", "Auto body shop"], ["Tires", "place", "Tire shop"], ["AutoZone", "shop", "Auto parts store"], ["School", "place", "Elementary school"], ["Hookah", "bar", "Hookah bar"]] as const;
    const found = rows.map(([name, kind, what], nth) => at(nth + 1, name, kind, 0.05 + (nth % 4) * 0.25, 0.05 + Math.floor(nth / 4) * 0.25, { what }));
    expect(drawn(nameTile(indexOf(found), HATBORO)).map((entry) => (entry as unknown as { name: string }).name).sort()).toEqual(["Bake Oven Knob", "Cellars", "Diner", "Farm Stand", "Giant", "Knecht's", "Moto"]);
  });

  it("shortens a sign, never to nothing", () => {
    expect(signName("Line-X of Delaware Valley - Hatboro")).toBe("Line-X of Delaware Valley");
    expect(signName("Wawa Food Market #171")).toBe("Wawa Food Market");
    expect(signName("Joe's Pizza")).toBe("Joe's Pizza");
  });

  it("answers only for tiles it makes, and says so when the file cannot answer", () => {
    expect(tileAddress("14", "4773", "6192.mvt")).toEqual(HATBORO);
    for (const [z, x, y] of [["11", "1", "1"], ["15", "1", "1"], ["14", "99999", "1"], ["14", "-1", "1"], ["a", "1", "1"]] as const) expect(tileAddress(z, x, y)).toBeNull();
    expect(nameTile(indexOf(null), HATBORO)).toBeNull();
  });

  it("keeps the tiles it made, forgets the oldest and never keeps a failure", () => {
    const [cache, file] = [createTileCache(2), {}];
    const make = vi.fn(() => new Uint8Array([1]));
    expect(cache(file, "a", () => null)).toBeNull();
    for (const key of ["a", "b", "a", "c", "a", "b"]) cache(file, key, make);
    expect(make).toHaveBeenCalledTimes(4);
    cache({}, "a", make);
    expect(make).toHaveBeenCalledTimes(5);
  });
});

it("says it covers nowhere when there is no place file, which is not an error", async () => {
  const before = process.env["OGV_PLACE_INDEX_PATH"];
  delete process.env["OGV_PLACE_INDEX_PATH"];
  const { GET } = await import("@/app/api/places/names/route");
  const answer = GET();
  expect([answer.status, await answer.json()]).toEqual([200, { bounds: null }]);
  if (before !== undefined) process.env["OGV_PLACE_INDEX_PATH"] = before;
});
