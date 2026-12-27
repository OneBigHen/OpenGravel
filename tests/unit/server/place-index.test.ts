import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { oneEditApart } from "@/domain/util/one-edit-apart";
import { openPlaceIndex, plainWords, type PlaceIndex } from "@/server/geocoding/place-index";
import { handleGeocodeAlong, searchAlong } from "@/server/geocoding/along-search";
import { handleGeocodeSearch } from "@/server/geocoding/handler";
import { handleStopsAlong } from "@/server/map-layers/along";
import { stopsProvider } from "@/server/map-layers/providers";
import { clearFoodRunCache, handleFoodRunRequest } from "@/server/places/food-runs";

/** The same tables `infra/places/build-place-index.py` writes, with a handful of places. */
const PLACES: readonly (readonly [name: string, what: string, kind: string, town: string, region: string, street: string, brand: string, lat: number, lon: number, weight: number, more?: string])[] = [
  ["Denver", "City", "town", "", "CO", "", "", 39.74, -104.99, 0.98],
  ["Gastonia", "City", "town", "Gaston County", "NC", "", "", 35.262, -81.184, 0.9],
  ["Hartford", "City", "town", "", "CT", "", "", 41.766, -72.673, 0.9],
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
  ["Lehighton Oil & Heat", "Gas station", "gas", "Lehighton", "PA", "2 Main St", "", 40.8301, -75.7101, 0.3, "gas fuel station"],
  ["CAT Scale", "Truck gas station", "gas", "Lehighton", "PA", "9 Main St", "CAT Scale", 40.8311, -75.7161, 0.3, "gas fuel station"],
  ["Sunoco Fuel Terminal", "Gas station", "gas", "Lehighton", "PA", "1 Yard", "Sunoco", 40.821, -75.71, 0.4, "gas fuel station"],
  ["Delaware Water Gap National Recreation Area", "Park", "park", "Bushkill", "PA", "1 River Rd, Bushkill, PA, 18324", "", 41.1, -75, 0.4],
  ["Delaware Water Gap Nat'l Rec Area", "Park", "park", "Milford", "PA", "3 River Rd", "", 41.35, -75, 0.3],
  ["Delaware Water Gap National Recreation Area", "Park", "park", "Milford", "PA", "2 River Rd", "", 41.4, -75, 0.5],
  ["Shell", "Gas station", "gas", "Slatington", "PA", "6391 Route 309", "Shell", 40.71, -75.79, 0.3, "gas fuel station"],
  ["Heisler's Dairy Bar", "Ice cream shop", "treat", "Tamaqua", "PA", "743 Catawissa Rd", "", 40.84, -76.01, 0.3],
  ["Dairy Queen", "Ice cream shop", "treat", "Lehighton", "PA", "1 Main St", "Dairy Queen", 40.83, -75.71, 0.4],
  ["Mary Ann Donut Kitchen", "Donut shop", "treat", "Allentown", "PA", "2 Main St", "", 40.6, -75.47, 0.3],
  ["Wawa", "Convenience store", "shop", "Hamburg", "PA", "515 Lowland Rd", "Wawa", 40.55, -75.99, 0.3],
  ["Wawa", "Convenience store", "shop", "Whitehall", "PA", "2985 MacArthur Rd", "Wawa", 40.65, -75.49, 0.3],
  ["Wawa", "Convenience store", "shop", "Whitehall", "PA", "2985 MacArthur RD", "", 40.655, -75.505, 0.3],
  ["Wawa", "Convenience store", "shop", "East Side", "PA", "481 PA-940", "Wawa", 41.05, -75.75, 0.3],
  ["Lehigh Valley International Airport", "Airport", "place", "Catasauqua", "PA", "", "", 40.65, -75.44, 0.7],
  ["Lehigh Valley Airport Motel", "Hotel", "lodging", "Bethlehem", "PA", "1 Motel Dr", "", 40.66, -75.45, 0.4],
  ["Route 611", "Road", "road", "Stroudsburg", "PA", "", "", 40.98, -75.19, 0.15],
  ["Harley-Davidson of Quantico", "Motorcycle dealer", "moto", "Dumfries", "VA", "", "Harley-Davidson", 38.56, -77.33, 0.43],
  ["Keystone Harley-Davidson", "Motorcycle dealer", "moto", "Whitehall", "PA", "", "", 40.67, -75.51, 0.38],
  ["Harleysville", "Town", "town", "Montgomery County", "PA", "", "", 40.28, -75.39, 0.7],
  ["Rizzo's Pizza Palace of Pizza", "Pizza restaurant", "food", "Philadelphia", "PA", "1 Broad St", "", 39.95, -75.16, 0.3, "food restaurant"],
  ["Antonio's", "Pizza restaurant", "food", "Slatington", "PA", "8 Main St", "", 40.75, -75.61, 0.3, "food restaurant"],
  ["Tony's Pizza", "Italian restaurant", "food", "Lehighton", "PA", "3 Main St", "", 40.832, -75.712, 0.3, "food restaurant"],
  ["Verona", "Pizza restaurant", "food", "Tamaqua", "PA", "9 Main St", "", 40.8, -75.97, 0.3, "food restaurant"],
  ["Pizza Dental", "General dentistry", "place", "Slatington", "PA", "", "", 40.71, -75.8, 0.1],
  ["Longwood Gardens", "Park", "park", "Kennett Square", "PA", "", "", 39.872, -75.672, 0.34],
  ["Beer Garden at Longwood Gardens", "Beer garden", "beer", "Kennett Square", "PA", "", "Longwood Gardens", 39.873, -75.676, 0.43],
  ["Mount Pocono", "Town", "town", "Monroe County", "PA", "", "", 41.12, -75.36, 0.7],
  ["Valley Forge National Park", "National park", "park", "Wayne", "PA", "", "", 40.089, -75.44, 0.49],
  ["Valley Forge National Park", "National park", "park", "Norristown", "PA", "", "", 40.101, -75.422, 0.42],
  ["Valley Forge National Park", "Park", "park", "King of Prussia", "PA", "", "", 40.102, -75.421, 0.42],
  ["Valley Forge National Park", "Park", "park", "Tamaqua", "PA", "", "", 40.72, -75.82, 0.4],
  ["Hersheypark", "Theme park", "sight", "Hershey", "PA", "", "", 40.29, -76.65, 0.6],
  ["Hershey Park", "Park", "park", "Phoenixville", "PA", "", "", 40.13, -75.55, 0.2],
  ["US Highway 15", "Road", "road", "White Deer", "PA", "", "", 41.07, -76.87, 0.15],
  ["PA 611", "Road", "road", "Stroudsburg", "PA", "North 9th Street", "", 40.985, -75.195, 0.19],
  ["PA 100", "Road", "road", "Macungie", "PA", "Main Street", "", 40.52, -75.55, 0.18],
  ["US 202", "Road", "road", "New Hope", "PA", "Lower York Road", "", 40.36, -74.98, 0.19],
  ["New Hope", "Town", "town", "Bucks County", "PA", "", "", 40.364, -74.951, 0.7],
  ["I-78", "Road", "road", "Hamburg", "PA", "", "", 40.55, -75.98, 0.19],
  ["US 15 Tioga Welcome Center", "Visitor center", "sight", "Tioga", "PA", "", "", 41.93, -77.13, 0.4],
  ["Lake Placid", "Town", "town", "Essex County", "NY", "", "", 44.28, -73.98, 0.751],
  ["Lake Placid", "Lake", "park", "Woodworth", "OH", "", "", 40.97, -80.65, 0.28],
  ["French Creek", "Town", "town", "Chautauqua County", "NY", "", "", 42.07, -79.7, 0.72],
  ["French Creek State Park", "State park", "park", "Birdsboro", "PA", "", "", 40.22, -75.78, 0.55],
  ["Ricketts Glen State Park", "State park", "park", "Harveys Lake", "PA", "", "", 41.33, -76.25, 0.55],
  ["Ricketts Glen State Park Office", "State park", "park", "Benton", "PA", "", "", 41.34, -76.3, 0.41],
  ["Ricketts Glen Falls Trail", "Hiking trail", "park", "Benton", "PA", "", "", 41.3, -76.31, 0.39],
  ["Ricketts Glen National Park", "Park", "park", "Lansdale", "PA", "", "", 40.24, -75.31, 0.41],
  ["Bear Creek Mountain", "Mountain", "park", "Breinigsville", "PA", "", "", 40.71, -75.79, 0.45],
  ["Bear Mountain", "Peak", "sight", "Jim Thorpe", "PA", "", "", 40.88, -75.72, 0.3],
  ["Pinnacle Rocks", "Cliff", "sight", "Hamburg", "PA", "", "", 41.0, -76.0, 0.2],
  ["Pinnacle Rocks Winery", "Winery", "food", "Germansville", "PA", "", "", 40.71, -75.79, 0.3],
  ["Reading Hospital Heliport", "Airport", "place", "West Reading", "PA", "", "", 40.33, -75.95, 0.5],
  ["Reading Hospital", "Hospital", "place", "West Reading", "PA", "", "", 40.33, -75.95, 0.2],
  ["Molecule 32", "Hair salon", "place", "King of Prussia", "PA", "", "", 40.09, -75.38, 0.2],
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
    // A kind of food is the nearest of it, by what it serves or by its name, not the best-fitting name in Philadelphia.
    expect(names("pizza").map((name) => name.split(",")[0])).toEqual(["Tony's Pizza", "Antonio's", "Verona", "Rizzo's Pizza Palace of Pizza"]);
    // One Wawa after another: the street comes first, so a phone never cuts it off.
    expect(names("wawa").filter((name) => name.startsWith("Wawa, 2985"))).toEqual(["Wawa, 2985 MacArthur Rd, Whitehall, PA"]);
    expect(names("denver")[0]).toBe("Denver, City · CO");
    expect(names("denver colorado")[0]).toBe("Denver, City · CO");
    expect(index.search("fort washington", HOME).places).toEqual([]);
  });

  it("lists a large park once without repeating the town", () => {
    const parks = index.search("Delaware Water Gap", HOME).places;
    expect(parks).toHaveLength(1);
    expect(parks[0]?.context).toBe("Park · 1 River Rd, Bushkill, PA, 18324");
  });

  it("answers a kind of stop with the nearest ones, one row for each", () => {
    expect(names("gas")).toEqual(["Shell, Slatington, PA · 6391 Route 309", "Sunoco, Lehighton, PA · 105 Iron St"]);
    expect(names("gas near me")).toEqual(names("gas"));
    expect(index.search("gas near lehighton", HOME).places[0]?.name).toBe("Sunoco");
  });

  it("lists a shop pinned twice at one street number once, where its own chain says it is", () => {
    const whitehall = index.search("wawa", HOME).places.filter((place) => place.context?.includes("Whitehall"));
    expect(whitehall.map((place) => place.coordinate)).toEqual([{ lat: 40.65, lon: -75.49 }]);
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

  it("knows a place by what people call it", () => {
    expect(names("lehigh valley airport")[0]).toBe("Lehigh Valley International Airport, Airport · Catasauqua, PA");
    expect(names("bake oven rd")[0]).toBe("Bake Oven Road, Germansville, PA");
    for (const typed of ["rt 611", "rte 611", "route 611"]) expect(names(typed)[0]).toBe("PA 611, Stroudsburg, PA · North 9th Street");
    expect(names("mt pocono")[0]).toBe("Mount Pocono, Monroe County, PA");
    expect(names("longwood gardens")[0]).toBe("Longwood Gardens, Park · Kennett Square, PA");
  });

  it("puts the place somebody named before a longer name beside it", () => {
    expect(names("bear mountain")[0]).toBe("Bear Mountain, Peak · Jim Thorpe, PA");
    expect(names("pinnacle rocks")[0]).toBe("Pinnacle Rocks, Cliff · Hamburg, PA");
    // Nobody rides to the hospital's roof, unless that is what they typed.
    expect(names("reading hospital")[0]).toBe("Reading Hospital, Hospital · West Reading, PA");
    expect(names("reading hospital heliport")[0]).toMatch(/^Reading Hospital Heliport/);
  });

  it("answers a road number with that road, never a business with the number in its name", () => {
    expect(names("us 15").map((name) => name.split(",")[0])).toEqual(["US Highway 15"]);
    // The name on the sign, once, and what it is called in that town.
    expect(names("pa 611")).toEqual(["PA 611, Stroudsburg, PA · North 9th Street"]);
    expect(names("route 100")[0]).toBe("PA 100, Macungie, PA · Main Street");
    expect(names("i 78")[0]).toBe("I-78, Hamburg, PA");
    expect(names("us 202 new hope").slice(0, 2)).toEqual(["US 202, New Hope, PA · Lower York Road", "New Hope, Bucks County, PA"]);
    expect(index.search("us 100", HOME).sure).toBe(false);
    expect(index.search("pa 32", HOME).sure).toBe(false);
  });

  it("finds a place written as one word when the rider types two", () => {
    expect(names("hershey park")[0]).toBe("Hersheypark, Theme park · Hershey, PA");
    expect(names("hershey park")[1]).toContain("Phoenixville");
  });

  it("answers a make of motorcycle with its nearest dealer", () => {
    for (const typed of ["harley", "harley davidson", "Harley-Davidson dealer"]) expect(names(typed)[0]).toMatch(/^Keystone Harley-Davidson/);
    expect(names("harleysville")[0]).toMatch(/^Harleysville, /);
  });

  it("does not send a rider to a famous park's one wrong pin", () => {
    expect(names("valley forge national park")[0]).toMatch(/Wayne|Norristown/);
    // Its state park is two hours from the "national park" somebody pinned in Lansdale.
    expect(names("ricketts glen")[0]).toMatch(/Harveys Lake/);
  });

  it("finds a small town a weekend away before a pond of the same name, and the park nearby before a far hamlet", () => {
    expect(names("lake placid")[0]).toMatch(/^Lake Placid, .*NY/);
    expect(names("french creek")[0]).toMatch(/^French Creek State Park/);
  });

  it("leaves house numbers and strangers to an outside lookup", () => {
    expect(index.search("123 main st slatington", HOME).sure).toBe(false);
    expect(index.search("zzyzx quux", HOME)).toEqual({ places: [], sure: false });
    expect(index.search("route 3099", HOME).sure).toBe(false);
  });

  it("never answers for ground it does not stock", async () => {
    const hartford = { lat: 41.76, lon: -72.68 };
    // Gastonia begins with "gas"; it is 600 miles from this rider's tank.
    expect(index.search("gas", hartford)).toEqual({ places: [], sure: false });
    expect(index.search("wawa", hartford).sure).toBe(false);
    expect(index.search("harley", hartford).sure).toBe(false);
    // Connecticut's own Route 611 is not in the file; Pennsylvania's is no answer to it.
    expect(index.search("route 611", hartford).sure).toBe(false);
    // Towns come from the whole country.
    expect(index.search("denver", hartford)).toMatchObject({ sure: true, places: [{ name: "Denver" }] });
    const out = { index: () => index, search: async () => { throw new Error("out of credits"); }, reverse: async () => null, env: {} };
    expect((await handleGeocodeSearch(new Request("https://og.test/api/geocode?q=gas&lat=41.76&lon=-72.68"), out)).status).toBe(503);
  });

  it("covers the ground its own file says it covers", () => {
    expect(index.area).toEqual({ west: -81.3, south: 38.5, east: -73.6, north: 42.7 });
    const wide = join(folder, "wide.sqlite");
    copyFileSync(join(folder, "places.sqlite"), wide);
    const db = new DatabaseSync(wide);
    db.exec("insert into meta values('area','-81.3,38.0,-73.0,43.1')");
    db.close();
    const wider = openPlaceIndex(wide)!;
    const shore = [[-75.09, 38.33], [-75.6, 38.36]] as const;
    expect(index.stopsBeside(shore, "gas")).toBeNull();
    expect(wider.stopsBeside(shore, "gas")).toEqual([]);
    expect(wider.stopsWithin({ west: -75.6, south: 38.3, east: -75, north: 38.4 }, "gas", 10)).toEqual([]);
  });

  it("names the town a point is in", () => {
    expect(index.townAt({ lat: 40.87, lon: -75.73 })?.label).toBe("Jim Thorpe, PA");
    expect(index.townAt({ lat: 40.95, lon: -75.8 })?.label).toBe("Near Jim Thorpe, PA");
    expect(index.townAt({ lat: 30, lon: -90 })).toBeNull();
  });

  it("says when a stop is open, puts one that is shut last, and still answers for it by name", () => {
    const today = new Date().toISOString().slice(0, 10);
    const span = (open: boolean): { zone: string; ranges: [string, string][] } => ({ zone: "UTC", ranges: open ? [[`${today}T00:00`, "2099-01-01T00:00"]] : [["2000-01-01T00:00", "2000-01-02T00:00"], ["2099-01-01T00:00", "2099-01-02T00:00"]] });
    const timed = openPlaceIndex(join(folder, "places.sqlite"), { for: ({ name }) => (name === "Tony's Pizza" ? span(false) : name === "Antonio's" ? span(true) : undefined) })!;
    const at = HOME;
    expect(index.search("pizza", at).places[0]?.name).toBe("Tony's Pizza");
    const found = timed.search("pizza", at).places;
    expect(found[0]?.name).toBe("Antonio's");
    expect(found[0]?.hours?.zone).toBe("UTC");
    expect(found.at(-1)?.name).toBe("Tony's Pizza");
    expect(timed.search("tony's pizza", at).places[0]?.name).toBe("Tony's Pizza");
    expect(timed.search("jim thorpe", at).places[0]?.hours).toBeUndefined();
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

describe("stops from our own place index", () => {
  // The one place the env is read, so the whole path is the one the server runs.
  const env = () => ({ OGV_PLACE_INDEX_PATH: join(folder, "places.sqlite") });
  const refuse = (async () => { throw new Error("no provider may be asked"); }) as unknown as typeof fetch;

  it("finds fuel along a ride in ride order, one row for a pump listed twice, and leaves out what is off the road", async () => {
    const line = [[-75.8, 40.7], [-75.785, 40.712], [-75.7145, 40.834]];
    const { body } = await handleStopsAlong({ layer: "fuel", line }, { env: env(), fetch: refuse });
    expect(body).toMatchObject({ available: true, stops: [{ feature: { name: "Shell", detail: "6391 Route 309, Slatington" } }, { feature: { name: "Sunoco", layerId: "fuel" } }] });
    expect((await handleStopsAlong({ layer: "fuel", line: [[-76.4, 40.9], [-76.3, 41]] }, { env: env(), fetch: refuse })).body).toEqual({ available: true, stops: [] });
  });

  it("answers a rider's own words along the ride they have, by the mile", async () => {
    const ask = async (body: unknown, found: PlaceIndex | null = index) => handleGeocodeAlong(new Request("https://og.test/api/geocode/along", { method: "POST", body: JSON.stringify(body) }), { index: () => found, env: {} });
    const line = [[-75.99, 40.5], [-75.99, 40.6], [-75.8, 40.7], [-75.49, 40.65]];
    const { places } = await (await ask({ q: "wawa", line })).json() as { places: { context: string; alongMeters: number }[] };
    // Hamburg first, Whitehall at the far end; East Side is nowhere near the road.
    expect(places.map((place) => place.context)).toEqual([expect.stringContaining("Hamburg"), expect.stringContaining("Whitehall")]);
    expect(places[0]!.alongMeters).toBeGreaterThan(5_000);
    expect(places[1]!.alongMeters).toBeGreaterThan(40_000);
    expect(await (await ask({ q: "wawa", line: [[-76.4, 40.9], [-76.3, 41]] })).json()).toEqual({ places: [] });
    expect((await ask({ q: "wawa", line }, null)).status).toBe(503);
    expect((await ask({ q: "w", line })).status).toBe(400);
    expect((await ask({ q: "wawa" })).status).toBe(400);
  });

  it("spreads what it lists over the whole ride, not all in the first town", () => {
    const pumps = Array.from({ length: 40 }, (_, at) => ({ id: `p${at}`, label: `Pump ${at}`, name: `Pump ${at}`, context: "", provider: "og", coordinate: { lat: 40 + (at < 30 ? at / 3000 : (at - 29) / 11), lon: -75 } }));
    const found = searchAlong(() => pumps, "gas", [[-75, 40], [-75, 41]]);
    expect(found.length).toBeLessThanOrEqual(10);
    expect(found.filter((place) => place.coordinate.lat < 40.02)).toHaveLength(2);
    expect(found.at(-1)!.coordinate.lat).toBeGreaterThan(40.8);
    expect(found.map((place) => place.alongMeters)).toEqual([...found.map((place) => place.alongMeters!)].sort((a, b) => a - b));
  });

  it("never says there is no fuel on ground the file doesn't cover", async () => {
    const west = { layer: "fuel", line: [[-105, 39.7], [-105.2, 39.8]] };
    expect((await handleStopsAlong(west, { env: env(), fetch: refuse })).body).toEqual({ stops: [], available: false });
    expect(index.stopsBeside([[-81.2, 40], [-81.4, 40]], "gas")).toBeNull();
    await expect(stopsProvider.load({ west: -105.2, south: 39.6, east: -105, north: 39.8 }, ["fuel"], { env: env(), fetch: refuse })).rejects.toThrow();
  });

  it("draws a map view's stops without asking a provider", async () => {
    const found = await stopsProvider.load({ west: -75.9, south: 40.6, east: -75.6, north: 40.9 }, ["fuel", "viewpoints"], { env: env(), fetch: refuse });
    expect(found.map((stop) => stop.name).sort()).toEqual(["Shell", "Sunoco"]);
  });

  it("answers an ice cream run with the stands worth riding to, never a chain or a donut shop", async () => {
    clearFoodRunCache();
    const { body } = await handleFoodRunRequest(new URL("http://localhost/api/places/runs?kind=ice-cream&lat=40.7&lon=-75.8"), { index: () => index });
    expect(body).toMatchObject({ status: "ok", places: [{ place: { name: "Heisler's Dairy Bar", context: "Ice cream shop · Tamaqua, PA · 743 Catawissa Rd" } }] });
    expect((body as unknown as { places: unknown[] }).places).toHaveLength(1);
    // Every run's words are ones the file can be asked for.
    for (const kind of ["diner", "coffee", "bakery", "bbq", "brewery"]) {
      expect((await handleFoodRunRequest(new URL(`http://localhost/api/places/runs?kind=${kind}&lat=40.7&lon=-75.8`), { index: () => index })).body).toMatchObject({ status: "ok" });
    }
    const far = await handleFoodRunRequest(new URL("http://localhost/api/places/runs?kind=ice-cream&lat=39.7&lon=-105"), { index: () => index });
    expect(far.body).toMatchObject({ status: "unavailable" });
  });
});
