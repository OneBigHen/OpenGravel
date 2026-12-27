/**
 * The sources behind "What's here?", one function each. All are free and need
 * no key. Each throws when its source fails; the handler turns that into
 * "unavailable" for that part alone.
 */

import { formatAway } from "@/application/planner/measurements";
import { compassWord } from "@/application/discover/sunset-view";
import { nextNightSky } from "@/application/sky/night-sky";
import { skyDarkness } from "@/application/sky/sky-glow";
import type { HereAnswer, HereItem, HerePartId, HereSource } from "@/application/whats-here/types";
import { rockAge, rockKinds } from "@/application/whats-here/rock";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { PlaceIndex, StopKind } from "@/server/geocoding/place-index";
import type { TownLights } from "@/server/places/dark-sky";

export interface HereDeps {
  readonly fetch: typeof fetch;
  readonly now: () => number;
  readonly index: () => Promise<PlaceIndex | null> | PlaceIndex | null;
  readonly townLights: () => Promise<TownLights>;
}

type Part = (at: Coordinate, deps: HereDeps, signal: AbortSignal) => Promise<HereAnswer>;

const METERS_PER_MILE = 1609.344;
const USER_AGENT = "OpenGravel route planner (what's here)";
const MAX_BYTES = 2_000_000;

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields => (typeof value === "object" && value !== null ? value as Fields : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const number = (value: unknown): number | null => {
  const read = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(read) ? read : null;
};
const point = (value: unknown): Coordinate | null => {
  const [lon, lat] = list(fields(value)["coordinates"]).map(number);
  return lon == null || lat == null ? null : { lon, lat };
};

/** A JSON answer that is one: a server's error page, or its 200 with an error inside, is a failure. */
async function read(url: string, deps: HereDeps, signal: AbortSignal): Promise<Fields> {
  const response = await deps.fetch(url, { signal, headers: { accept: "application/json", "user-agent": USER_AGENT } });
  if (!response.ok) throw new Error(`Source answered ${response.status}`);
  const body = await response.text();
  if (body.length > MAX_BYTES) throw new Error("Source answered too much");
  const answer = fields(JSON.parse(body));
  if (answer["error"] !== undefined) throw new Error("Source answered with an error");
  return answer;
}

/** A list the answer must hold: its absence is a broken answer, not an empty one. */
function required(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error("Source answered in another shape");
  return value;
}

const box = (at: Coordinate, miles: number): readonly [number, number, number, number] => {
  const lat = miles / 69, lon = lat / Math.max(0.2, Math.cos((at.lat * Math.PI) / 180));
  return [at.lon - lon, at.lat - lat, at.lon + lon, at.lat + lat];
};
const boxText = (at: Coordinate, miles: number): string => box(at, miles).map((edge) => edge.toFixed(4)).join(",");

// --- land ------------------------------------------------------------------
const PADUS = "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/PADUS_Public_Access/FeatureServer/0/query";
const LAND: HereSource = { name: "USGS Protected Areas Database", href: "https://www.usgs.gov/programs/gap-analysis-project/science/pad-us-data-overview" };
const VISIT: Readonly<Record<string, string>> = {
  OA: "Listed as open to visit. That is not leave to ride off the road: follow the signs.",
  RA: "Visits are restricted here. Look up the rules before you go in.",
  XA: "Listed as closed to the public.",
};

const land: Part = async (at, deps, signal) => {
  const query = new URLSearchParams({ f: "json", where: "1=1", geometry: `${at.lon},${at.lat}`, geometryType: "esriGeometryPoint", inSR: "4326", spatialRel: "esriSpatialRelIntersects", outFields: "Unit_Nm,Pub_Access,MngNm_Desc,MngTp_Desc,Category,GIS_Acres", returnGeometry: "false" });
  const units = required((await read(`${PADUS}?${query}`, deps, signal))["features"]).map((feature) => fields(fields(feature)["attributes"]))
    .filter((unit) => text(unit["Unit_Nm"]) !== "")
    // A park inside a forest is the park: the smallest named ground around the spot.
    .sort((a, b) => (number(a["GIS_Acres"]) ?? Infinity) - (number(b["GIS_Acres"]) ?? Infinity));
  const own = units.find((unit) => text(unit["Category"]) !== "Easement");
  if (own === undefined) {
    const eased = units[0];
    return { status: "ok", known: false, source: LAND, headline: "Not on the public land map",
      detail: `${eased === undefined ? "That usually means private." : `Private land under a conservation easement (${text(eased["Unit_Nm"])}).`} Stay on the road unless you have leave.` };
  }
  const manager = text(own["MngNm_Desc"]), kind = text(own["MngTp_Desc"]);
  const by = /^(?:other or )?unknown/i.test(manager) || manager === "" ? kind : manager;
  return { status: "ok", known: true, source: LAND, headline: text(own["Unit_Nm"]),
    detail: `${by === "" || /unknown/i.test(by) ? "" : `Run by: ${by}. `}${VISIT[text(own["Pub_Access"])] ?? "Nobody has recorded whether the public may visit."}` };
};

// --- weather ---------------------------------------------------------------
const WEATHER: HereSource = { name: "Open-Meteo", href: "https://open-meteo.com/" };
const AIR: readonly (readonly [number, string])[] = [[50, "good"], [100, "fair"], [150, "poor if you are sensitive"], [200, "unhealthy"], [300, "very unhealthy"], [Infinity, "hazardous"]];

const weather: Part = async (at, deps, signal) => {
  const where = `latitude=${at.lat.toFixed(3)}&longitude=${at.lon.toFixed(3)}`;
  const [forecast, air] = await Promise.all([
    read(`https://api.open-meteo.com/v1/forecast?${where}&current=temperature_2m,snow_depth,visibility,wind_gusts_10m&temperature_unit=fahrenheit&wind_speed_unit=mph`, deps, signal),
    read(`https://air-quality-api.open-meteo.com/v1/air-quality?${where}&current=us_aqi`, deps, signal).catch(() => null),
  ]);
  const now = fields(forecast["current"]);
  const degrees = number(now["temperature_2m"]);
  if (degrees === null) throw new Error("No temperature");
  const height = number(forecast["elevation"]), gusts = number(now["wind_gusts_10m"]), snow = number(now["snow_depth"]), sight = number(now["visibility"]);
  const aqi = number(fields(fields(air)["current"])["us_aqi"]);
  const snowInches = snow === null ? null : snow * 39.37;
  const items: HereItem[] = [
    ...(height === null ? [] : [{ name: `${(Math.round(height * 3.28084 / 10) * 10).toLocaleString("en-US")} ft up` }]),
    ...(gusts === null ? [] : [{ name: `Gusts ${Math.round(gusts)} mph` }]),
    // Modelled for a square miles wide: "none" would read as a clear road.
    ...(snowInches === null || snowInches < 0.5 ? [] : [{ name: `About ${Math.round(snowInches)} in of snow lying` }]),
    ...(sight === null || sight > 5 * METERS_PER_MILE ? [] : [{ name: `Sight ${formatAway(sight)}` }]),
    ...(aqi === null ? [] : [{ name: `Air ${AIR.find(([most]) => aqi <= most)![1]}` }]),
  ];
  return { status: "ok", known: true, source: WEATHER, headline: `${Math.round(degrees)}°F`, items };
};

// --- stops -----------------------------------------------------------------
const STOPS: HereSource = { name: "Overture Maps and OpenStreetMap", href: "https://overturemaps.org/" };
const WANTED: readonly (readonly [StopKind, string])[] = [["gas", "Gas"], ["food", "Food"], ["camp", "Camping"], ["lodging", "A bed"], ["moto", "Motorcycle shop"]];
/** Wider only when the smaller box holds none, so the nearest is the nearest and not the best known. */
const REACH_MILES = [2, 8, 30, 60] as const;

const stops: Part = async (at, deps) => {
  const index = await deps.index();
  if (index === null) throw new Error("No place file");
  let stocked = false;
  const items = WANTED.flatMap(([kind, word]): HereItem[] => {
    for (const miles of REACH_MILES) {
      const [west, south, east, north] = box(at, miles);
      const found = index.stopsWithin({ west, south, east, north }, kind, 1_500);
      if (found === null) return [];
      stocked = true;
      const nearest = found.map((place) => ({ place, away: haversine(at, place.coordinate) })).sort((a, b) => a.away - b.away)[0];
      // A box's corners reach past its sides, where the box beside it was not read.
      if (nearest === undefined || (nearest.away > miles * METERS_PER_MILE && miles !== REACH_MILES.at(-1))) continue;
      const { place, away } = nearest;
      return [{ name: place.name, note: `${word} · ${formatAway(away)}`, ...(place.hours === undefined ? {} : { hours: place.hours }),
        href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place.name} ${place.coordinate.lat},${place.coordinate.lon}`)}` }];
    }
    return [{ name: `No ${word.toLowerCase()} on our map within ${REACH_MILES.at(-1)} mi` }];
  });
  if (!stocked) return { status: "ok", known: false, source: STOPS, headline: "Our list of stops doesn't reach here yet", detail: "Fill up before you head this way." };
  return { status: "ok", known: true, source: STOPS, items, detail: "Straight-line miles: the road is longer." };
};

// --- water -----------------------------------------------------------------
const USGS_WATER = "https://api.waterdata.usgs.gov";
const WATER: HereSource = { name: "USGS stream gauges", href: "https://waterdata.usgs.gov/" };
const WATER_MILES = 20;
const FRESH_MS = 24 * 3_600_000;

/** Where today's flow stands among every year's on this date. */
export function flowWords(flow: number, percentiles: readonly (readonly [number, number])[]): string | null {
  const at = (wanted: number): number | undefined => percentiles.find(([percent]) => percent === wanted)?.[1];
  const [p10, p25, p75, p90] = [at(10), at(25), at(75), at(90)];
  if (p10 === undefined || p25 === undefined || p75 === undefined || p90 === undefined) return null;
  return flow >= p90 ? "Very high for the time of year" : flow > p75 ? "High for the time of year"
    : flow <= p10 ? "Very low for the time of year" : flow < p25 ? "Low for the time of year" : "Normal for the time of year";
}

const water: Part = async (at, deps, signal) => {
  const now = deps.now();
  const query = new URLSearchParams({ f: "json", bbox: boxText(at, WATER_MILES), site_type_code: "ST", parameter_code: "00060", limit: "200" });
  const gauges = required((await read(`${USGS_WATER}/ogcapi/v0/collections/latest-continuous/items?${query}`, deps, signal))["features"]).flatMap((feature) => {
    const said = fields(fields(feature)["properties"]);
    const where = point(fields(feature)["geometry"]), flow = number(said["value"]), id = text(said["monitoring_location_id"]), time = Date.parse(text(said["time"]));
    return where === null || flow === null || !/^USGS-\d+$/.test(id) || !(now - time < FRESH_MS) ? [] : [{ id, flow, away: haversine(at, where) }];
  }).sort((a, b) => a.away - b.away).slice(0, 6);
  const none: HereAnswer = { status: "ok", known: false, source: WATER, headline: `No river gauge within ${WATER_MILES} miles`, detail: "Look at any ford before you ride into it." };
  if (gauges.length === 0) return none;
  const day = new Date(now).toISOString().slice(5, 10);
  const normals = new URLSearchParams({ parameter_code: "00060", start_date: day, end_date: day, computation_type: "percentile" });
  for (const { id } of gauges) normals.append("monitoring_location_id", id);
  const usual = new Map(required((await read(`${USGS_WATER}/statistics/v0/observationNormals?${normals}`, deps, signal))["features"]).map((feature) => {
    const said = fields(fields(feature)["properties"]);
    const row = list(fields(list(said["data"])[0])["values"]).map(fields).find((entry) => entry["computation"] === "percentile") ?? {};
    const values = list(row["values"]).map(number);
    return [text(said["monitoring_location_id"]), { name: text(said["monitoring_location_name"]), percentiles: list(row["percentiles"]).map(number).flatMap((percent, nth): (readonly [number, number])[] => (percent === null || values[nth] == null ? [] : [[percent, values[nth]]])) }] as const;
  }));
  const items = gauges.flatMap(({ id, flow, away }): HereItem[] => {
    const known = usual.get(id);
    const words = known === undefined ? null : flowWords(flow, known.percentiles);
    return known === undefined || known.name === "" || words === null ? [] : [{ name: riverName(known.name), note: `${words} · gauge ${formatAway(away)} away`, href: `https://waterdata.usgs.gov/monitoring-location/${id}/` }];
  }).slice(0, 3);
  return items.length === 0 ? none : { status: "ok", known: true, source: WATER, items, detail: "Measured at the gauge, not at a ford near you." };
};

/** "SOUTH BRANCH POTOMAC RIVER AT FRANKLIN, WV" as a sign would write it. */
export function riverName(name: string): string {
  const bare = name.replace(/,?\s+[A-Z]{2}$/, "");
  return bare !== bare.toUpperCase() ? bare : bare.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()).replace(/ (At|Near|Above|Below|Of|The|Nr|Bl|Ab)\b/g, (word) => word.toLowerCase());
}

// --- stories ---------------------------------------------------------------
const STORIES: HereSource = { name: "Wikipedia", href: "https://en.wikipedia.org/" };
/** Pages that say a place exists and little else. */
const DULL = /\b(?:township|borough|village|town|city|county|unincorporated community|census[- ]designated place|human settlement|school|radio station|television station|zip code|company|hospital)\b/i;

const stories: Part = async (at, deps, signal) => {
  const query = new URLSearchParams({ action: "query", generator: "geosearch", ggscoord: `${at.lat}|${at.lon}`, ggsradius: "10000", ggslimit: "20", prop: "description|extracts|coordinates", exintro: "1", explaintext: "1", exsentences: "1", exlimit: "20", colimit: "20", format: "json", formatversion: "2" });
  const answer = await read(`https://en.wikipedia.org/w/api.php?${query}`, deps, signal);
  // With no page near, the answer leaves the list out; it still says the batch is complete.
  if (answer["query"] === undefined && answer["batchcomplete"] === undefined) throw new Error("Wikipedia answered in another shape");
  const items = list(fields(answer["query"])["pages"]).map(fields).flatMap((page) => {
    const spot = fields(list(page["coordinates"])[0]), lat = number(spot["lat"]), lon = number(spot["lon"]), id = number(page["pageid"]);
    const about = text(page["description"]);
    if (lat === null || lon === null || id === null || text(page["title"]) === "" || DULL.test(about)) return [];
    return [{ away: haversine(at, { lat, lon }), item: { name: text(page["title"]), note: `${formatAway(haversine(at, { lat, lon }))} · ${text(page["extract"]) || about}`, href: `https://en.wikipedia.org/?curid=${id}` } }];
  }).sort((a, b) => a.away - b.away).slice(0, 5).map(({ item }) => item);
  return items.length === 0 ? { status: "ok", known: false, source: STORIES, headline: "Nobody has written about a place within 6 miles" } : { status: "ok", known: true, source: STORIES, items };
};

// --- animals ---------------------------------------------------------------
const ANIMALS: HereSource = { name: "iNaturalist", href: "https://www.inaturalist.org/" };
/** What a rider would want warning of: it can hurt, or it steps into the road. */
const WATCH = /\b(?:bear|rattlesnake|copperhead|cottonmouth|coralsnake|deer|elk|moose|bison|mountain lion|cougar|puma|pronghorn|javelina|collared peccary|wild boar|alligator)\b(?! mouse)/i;

const animals: Part = async (at, deps, signal) => {
  const answer = await read(`https://api.inaturalist.org/v1/observations/species_counts?lat=${at.lat.toFixed(2)}&lng=${at.lon.toFixed(2)}&radius=16&iconic_taxa=Mammalia,Reptilia&quality_grade=research&captive=false&per_page=60`, deps, signal);
  const seen = required(answer["results"]).map(fields).flatMap((row) => {
    const taxon = fields(row["taxon"]), name = text(taxon["preferred_common_name"]), count = number(row["count"]), id = number(taxon["id"]);
    return name === "" || count === null || id === null ? [] : [{ name, count, id, watch: WATCH.test(name) && count > 1 }];
  });
  const items = [...seen.filter(({ watch }) => watch), ...seen.filter(({ watch }) => !watch)].slice(0, 6).map(({ name, count, id, watch }): HereItem => ({
    name, note: `${watch ? "Watch for it · " : ""}seen ${count === 1 ? "once" : count === 2 ? "twice" : `${count.toLocaleString("en-US")} times`}`, href: `https://www.inaturalist.org/taxa/${id}` }));
  return items.length === 0 ? { status: "ok", known: false, source: ANIMALS, headline: "Nobody has logged a mammal or reptile within 10 miles" }
    : { status: "ok", known: true, source: ANIMALS, items, detail: "Logged by people within 10 miles, over the years." };
};

// --- ground ----------------------------------------------------------------
const ROCK: HereSource = { name: "Macrostrat (CC BY 4.0)", href: "https://macrostrat.org/" };

const ground: Part = async (at, deps, signal) => {
  const answer = await read(`https://macrostrat.org/api/v2/geologic_units/map?lat=${at.lat.toFixed(4)}&lng=${at.lon.toFixed(4)}&response=long`, deps, signal);
  const units = required(fields(answer["success"])["data"]).map(fields);
  const unit = units.find((entry) => rockKinds(text(entry["lith"])) !== null);
  const kinds = unit === undefined ? null : rockKinds(text(unit["lith"]));
  if (unit === undefined || kinds === null) return { status: "ok", known: false, source: ROCK, headline: "No rock map covers this spot" };
  const young = number(unit["t_age"]), old = number(unit["b_age"]);
  const formation = text(unit["strat_name"]) || text(unit["name"]);
  return { status: "ok", known: true, source: ROCK, headline: kinds,
    detail: `${young === null || old === null ? "Age unknown" : rockAge((young + old) / 2)}.${!/^[^;]{3,50} (?:formation|group|shale|sandstone|limestone|granite|gneiss|schist|basalt|dolomite|quartzite|complex|suite|member|diabase|conglomerate)$/i.test(formation) ? "" : ` Geologists call it the ${formation}.`}` };
};

// --- sky -------------------------------------------------------------------
const SKY: HereSource = { name: "Our own estimate from US Census towns", href: "https://www.census.gov/" };

const sky: Part = async (at, deps) => {
  const lights = await deps.townLights();
  if (lights.status !== "ok") throw new Error(lights.reason);
  const dark = skyDarkness(at, lights.towns);
  const moon = nextNightSky(at, deps.now())?.moon;
  const lit = moon === undefined ? null : Math.round(moon.fraction * 100);
  return { status: "ok", known: true, source: SKY, headline: dark.words,
    detail: [dark.glowFrom === null ? null : `The glow to the ${compassWord(dark.glowFrom.bearing)} is ${dark.glowFrom.name}.`,
      lit === null ? null : `Moon ${lit}% lit${lit >= 60 ? ": bright enough to hide the faint stars" : lit <= 15 ? ": a good night for stars if it stays clear" : ""}.`].filter((line) => line !== null).join(" ") };
};

// --- roads -----------------------------------------------------------------
const FARS = "https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Fatality_Analysis_Reporting_System_FinalRelease_Accidents/FeatureServer/0/query";
const ROADS: HereSource = { name: "NHTSA fatal crash records, 2023", href: "https://www.nhtsa.gov/research-data/fatality-analysis-reporting-system-fars" };
const ROAD_MILES = 5;
const ROAD_ROWS = 1_000;

const roads: Part = async (at, deps, signal) => {
  const query = new URLSearchParams({ f: "json", where: "1=1", geometry: boxText(at, ROAD_MILES), geometryType: "esriGeometryEnvelope", inSR: "4326", outSR: "4326", spatialRel: "esriSpatialRelIntersects", outFields: "TWAY_ID,LGT_CONDNAME", returnGeometry: "true", resultRecordCount: String(ROAD_ROWS) });
  const near = required((await read(`${FARS}?${query}`, deps, signal))["features"]).map(fields).flatMap((crash) => {
    const spot = fields(crash["geometry"]), lon = number(spot["x"]), lat = number(spot["y"]);
    return lon === null || lat === null || haversine(at, { lon, lat }) > ROAD_MILES * METERS_PER_MILE ? [] : [fields(crash["attributes"])];
  });
  if (near.length === 0) return { status: "ok", known: true, source: ROADS, headline: `No fatal crash recorded within ${ROAD_MILES} miles in 2023`, detail: "One year says little about a quiet road. Ride it as you find it." };
  const dark = near.filter((crash) => /^dark/i.test(text(crash["LGT_CONDNAME"]))).length;
  return { status: "ok", known: true, source: ROADS, headline: `${near.length} fatal ${near.length === 1 ? "crash" : "crashes"} within ${ROAD_MILES} miles in 2023`,
    ...(dark === 0 ? {} : { detail: near.length === 1 ? "It happened in the dark." : `${dark} of them in the dark.` }) };
};

const HOUR = 3_600_000;
/** Each part, how long its answer keeps, and how finely the spot matters to it (decimal places of a degree). */
export const HERE_SOURCES: Readonly<Record<HerePartId, { readonly ask: Part; readonly keepMs: number; readonly places: number }>> = {
  land: { ask: land, keepMs: 24 * HOUR, places: 4 },
  weather: { ask: weather, keepMs: HOUR / 2, places: 2 },
  stops: { ask: stops, keepMs: HOUR, places: 3 },
  water: { ask: water, keepMs: HOUR / 2, places: 2 },
  stories: { ask: stories, keepMs: 24 * HOUR, places: 3 },
  animals: { ask: animals, keepMs: 24 * HOUR, places: 2 },
  ground: { ask: ground, keepMs: 24 * HOUR, places: 3 },
  sky: { ask: sky, keepMs: HOUR, places: 2 },
  roads: { ask: roads, keepMs: 24 * HOUR, places: 3 },
};
