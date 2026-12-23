import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { oneEditApart, openPlaceIndex, plainWords, type PlaceIndex } from "@/server/geocoding/place-index";
import { handleGeocodeSearch } from "@/server/geocoding/handler";

/** The same tables `infra/places/build-place-index.py` writes, with a handful of places. */
const PLACES: readonly (readonly [name: string, what: string, kind: string, town: string, region: string, street: string, brand: string, lat: number, lon: number, weight: number, more?: string])[] = [
  ["Denver", "City", "town", "", "CO", "", "", 39.74, -104.99, 0.98],
  ["Jim Thorpe", "Town", "town", "Carbon County", "PA", "", "", 40.876, -75.732, 0.78],
  ["Lehighton", "Town", "town", "Carbon County", "PA", "", "", 40.834, -75.714, 0.78],
  ["Wawa", "Town", "town", "Delaware County", "PA", "", "", 39.9, -75.46, 0.7],
  ["Triumph", "Town", "town", "Warren County", "OH", "", "", 41.3, -80.9, 0.6],
  ["Hyner View", "Overlook", "view", "Hyner", "PA", "", "", 41.33, -77.62, 0.5],
  ["Blue Mountain Resort", "Ski area", "park", "Palmerton", "PA", "", "", 40.81, -75.51, 0.4],
  ["Blue Mountain Resort", "Park", "park", "Palmerton", "PA", "1660 Blue Mountain Dr", "", 40.82, -75.52, 0.3],
  ["Bake Oven Road", "Road", "road", "Germansville", "PA", "", "", 40.74, -75.73, 0.15],
  ["Sunoco", "Gas station", "gas", "Lehighton", "PA", "105 Iron St", "Sunoco", 40.8335, -75.7145, 0.3, "gas fuel station"],
  ["Carbon Mini Mart", "Gas station", "gas", "Lehighton", "PA", "105 Iron St", "", 40.83352, -75.71452, 0.29, "gas fuel station"],
  ["Shell", "Gas station", "gas", "Slatington", "PA", "6391 Route 309", "Shell", 40.71, -75.79, 0.3, "gas fuel station"],
  ["Wawa", "Convenience store", "shop", "Hamburg", "PA", "515 Lowland Rd", "Wawa", 40.55, -75.99, 0.3],
  ["Wawa", "Convenience store", "shop", "Whitehall", "PA", "2985 MacArthur Rd", "Wawa", 40.65, -75.49, 0.3],
  ["Wawa", "Convenience store", "shop", "East Side", "PA", "481 PA-940", "Wawa", 41.05, -75.75, 0.3],
];

const HOME = { lat: 40.7, lon: -75.8 };
let folder: string;
let index: PlaceIndex;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "og-places-"));
  const path = join(folder, "places.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`create table place(id integer primary key, name text, what text, kind text, town text, region text, street text, brand text, lat real, lon real, weight real);
    create virtual table place_text using fts5(name, more, area, cells, content='', columnsize=0, detail=column, tokenize='unicode61 remove_diacritics 2', prefix='2 3 4');
    create table word(first text, word text, uses integer); create table meta(key text primary key, value text);
    insert into meta values('version','1'); insert into word values('t','thorpe',40),('l','lehighton',30)`);
  const place = db.prepare("insert into place values(?,?,?,?,?,?,?,?,?,?,?)");
  const words = db.prepare("insert into place_text(rowid,name,more,area,cells) values(?,?,?,?,?)");
  PLACES.forEach(([name, what, kind, town, region, street, brand, lat, lon, weight, more = ""], at) => {
    place.run(at + 1, name, what, kind, town, region, street, brand, lat, lon, weight);
    words.run(at + 1, plainWords(name), plainWords(`${what} ${more} k${kind}`), plainWords(`${town} ${region}`),
      `f${Math.floor(lat * 20)}x${Math.floor(-lon * 20)} g${Math.floor(lat * 4)}x${Math.floor(-lon * 4)}`);
  });
  db.close();
  index = openPlaceIndex(path)!;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const names = (query: string): string[] => index.search(query, HOME).places.map((place) => `${place.name}, ${place.context}`);

describe("our own place index", () => {
  it("finds a town while it is still being typed, and through a typo", () => {
    expect(names("jim th")[0]).toBe("Jim Thorpe, Carbon County, PA");
    expect(names("jim thrope")[0]).toBe("Jim Thorpe, Carbon County, PA");
    expect(names("lehighton pa")[0]).toBe("Lehighton, Carbon County, PA");
    expect(names("denver")[0]).toBe("Denver, City · CO");
    expect(names("denver colorado")[0]).toBe("Denver, City · CO");
    expect(index.search("fort washington", HOME).places).toEqual([]);
  });

  it("answers a kind of stop with the nearest ones, one row for each", () => {
    expect(names("gas")).toEqual(["Shell, Slatington, PA · 6391 Route 309", "Sunoco, Lehighton, PA · 105 Iron St"]);
    expect(names("gas near me")).toEqual(names("gas"));
    expect(index.search("gas near lehighton", HOME).places[0]?.name).toBe("Sunoco");
  });

  it("looks for a brand around the rider, or around the town they name", () => {
    expect(index.search("wawa", HOME).places[0]?.context).toContain("Hamburg");
    const around = index.search("wawa lehighton", HOME).places;
    expect(around[0]?.context).toContain("East Side");
    expect(around.at(-1)?.name).toBe("Lehighton");
  });

  it("knows a place by what it is as well as by its name", () => {
    expect(index.search("blue mountain ski", HOME).places.map((place) => place.name)).toEqual(["Blue Mountain Resort"]);
    expect(index.search("overlooks", { lat: 41.3, lon: -77.7 }).places[0]?.name).toBe("Hyner View");
  });

  it("leaves house numbers and strangers to an outside lookup", () => {
    expect(index.search("123 main st slatington", HOME).sure).toBe(false);
    expect(index.search("zzyzx quux", HOME)).toEqual({ places: [], sure: false });
    expect(index.search("route 3099", HOME).sure).toBe(false);
  });

  it("names the town a point is in", () => {
    expect(index.townAt({ lat: 40.87, lon: -75.73 })?.label).toBe("Jim Thorpe, PA");
    expect(index.townAt({ lat: 40.95, lon: -75.8 })?.label).toBe("Near Jim Thorpe, PA");
    expect(index.townAt({ lat: 30, lon: -90 })).toBeNull();
  });

  it("is no index at all when the file is missing", () => {
    expect(openPlaceIndex(join(folder, "nothing.sqlite"))).toBeNull();
  });

  it("tells one slip of the finger from another word", () => {
    expect(["thrope", "thorp", "thorpee", "thorpa"].every((word) => oneEditApart(word, "thorpe"))).toBe(true);
    expect(oneEditApart("thrapo", "thorpe")).toBe(false);
  });

  it("answers for the endpoint without asking a provider, and stands in when they are out", async () => {
    let asked = 0;
    const dependencies = { index: () => index, search: async () => { asked += 1; throw new Error("out of credits"); }, reverse: async () => null, env: {} };
    const ask = async (query: string) => handleGeocodeSearch(new Request(`https://og.test/api/geocode?q=${encodeURIComponent(query)}&lat=40.7&lon=-75.8`), dependencies);
    expect(((await (await ask("jim thorpe")).json()) as { places: { name: string }[] }).places[0]?.name).toBe("Jim Thorpe");
    expect(asked).toBe(0);
    expect((await ask("99 nowhere lane")).status).toBe(503);
    expect(asked).toBe(1);
  });
});
