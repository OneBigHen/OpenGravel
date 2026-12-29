/**
 * Our own place search: every town in the country, and the businesses, parks,
 * overlooks and roads of the riding area, in one read-only SQLite file built by
 * `infra/places` from Overture Maps.
 *
 * It answers in milliseconds, so it can answer while the rider types, and it
 * keeps answering when an outside provider is down or out of credits (both
 * were on 2026-12-23, and search went dark). It knows no house numbers and no
 * businesses outside its area: those questions go on to the outside providers.
 *
 * A missing or unreadable file is no index at all, never a failure.
 */

import { oneEditApart } from "@/domain/util/one-edit-apart";
import { existsSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";

import { dedupePlaces, type PlaceMatch } from "@/application/geocoding/place-search";
import { PLACE_CATEGORIES } from "@/application/geocoding/place-query";
import { US_STATE_CODES, US_STATE_NAMES, withoutTrailingUsState } from "@/application/geocoding/us-states";
import { haversine } from "@/domain/geometry/analysis";
import { openWords, type OpeningHours } from "@/application/places/opening-hours";
import type { Coordinate } from "@/domain/ride/types";
import { isGasPump } from "@/server/geocoding/gas-pump";
import { placeHoursFromEnv, type PlaceHours } from "@/server/geocoding/place-hours";

export const PLACE_INDEX_VERSION = "1";
const DEFAULT_PATH = "/var/lib/opengravel/places-v1.sqlite";
const METERS_PER_MILE = 1609.344;

export interface PlaceIndexAnswer {
  readonly places: readonly PlaceMatch[];
  /** False when an outside provider may know better: a house number, or nothing that fits. */
  readonly sure: boolean;
}

/** A place as the file has it, for a map layer or a list of stops. */
export interface IndexedPlace {
  readonly id: string;
  readonly name: string;
  /** What it is, in words: "Gas station", "Ice cream shop". */
  readonly what: string;
  readonly town: string;
  readonly region: string;
  readonly street: string;
  /** The chain it belongs to, or "". */
  readonly brand: string;
  readonly coordinate: Coordinate;
  /** 0–1: how sure the file is that riders mean this one. */
  readonly weight: number;
  /** When it is open; absent when nobody has said. */
  readonly hours?: OpeningHours;
}

export interface PlaceArea { readonly west: number; readonly south: number; readonly east: number; readonly north: number }

/** The ground covered by files built before they said so themselves. */
const FIRST_AREA: PlaceArea = { west: -81.3, south: 38.5, east: -73.6, north: 42.7 };

function areaFrom(written: string | undefined): PlaceArea {
  const [west, south, east, north] = (written ?? "").split(",").map(Number);
  return [west, south, east, north].every((edge) => edge !== undefined && Number.isFinite(edge)) && west! < east! && south! < north!
    ? { west: west!, south: south!, east: east!, north: north! } : FIRST_AREA;
}

/** The kinds of stop a rider can ask the file for. */
export type StopKind = "gas" | "food" | "coffee" | "treat" | "beer" | "lodging" | "camp" | "moto" | "view";

export interface PlaceIndex {
  /** Where the file knows the businesses, not only the towns: the box `infra/places/fetch-overture.py` asked for. */
  readonly area: PlaceArea;
  search(query: string, bias?: Coordinate): PlaceIndexAnswer;
  /**
   * Stops of one kind, best known first. Each answers `null`, never an empty
   * list, for ground the file doesn't stock: nobody looked there. With
   * `anyWord`, only places whose name or type holds one of those words.
   */
  stopsWithin(area: PlaceArea, kind: StopKind, limit: number, anyWord?: readonly string[]): readonly IndexedPlace[] | null;
  /** Stops in the squares a line passes through or beside; the caller measures how far off it each one is. */
  stopsBeside(line: readonly (readonly [lon: number, lat: number])[], kind: StopKind): readonly IndexedPlace[] | null;
  /**
   * Everything in an area with a sign out front: these kinds, and of the rest the
   * types named in `alsoWhat`. No hours: a name on the map claims none. `null`
   * when the area is wholly outside the file's ground. Reads `most` listings,
   * the best known first: a city loses its least known.
   */
  namesWithin(area: PlaceArea, kinds: readonly string[], alsoWhat: readonly string[], most: number): readonly { readonly place: IndexedPlace; readonly kind: string }[] | null;
  /** The town a point is in or near, or `null` far from any. */
  townAt(coordinate: Coordinate): PlaceMatch | null;
}

interface Row {
  readonly id: number;
  readonly name: string;
  readonly what: string;
  readonly kind: string;
  readonly town: string;
  readonly region: string;
  readonly street: string;
  readonly brand: string;
  readonly lat: number;
  readonly lon: number;
  readonly weight: number;
}

interface Scored { readonly row: Row; readonly fit: number; readonly miles: number | null; readonly score: number }

/** Rider words for a kind of place, beyond the ones the typed categories already know. */
const KIND_WORDS: ReadonlyMap<string, string> = new Map(Object.entries({
  brewery: "beer", breweries: "beer", winery: "beer", bar: "bar", bars: "bar", pub: "bar",
  "ice cream": "treat", bakery: "treat", donuts: "treat", hospital: "hospital", "emergency room": "hospital",
  overlook: "view", overlooks: "view", viewpoint: "view", views: "view", vista: "view", view: "view",
  "moto shop": "moto", "moto shops": "moto", "motorcycle dealer": "moto", "motorcycle dealers": "moto", "motorcycle repair": "moto",
 
  "ev charging": "charge", "charging station": "charge",
}));
const CATEGORY_KINDS: ReadonlyMap<string, string> = new Map(Object.entries({
  "gas station": "gas", "coffee shop": "coffee", restaurant: "food", "motorcycle shop": "moto", campground: "camp", hotel: "lodging",
}));

/** How riders ask for a kind of place, where the file calls it something else. */
const TYPE_NAMES: ReadonlyMap<string, string> = new Map(Object.entries({
  bbq: "barbecue", barbeque: "barbecue", burgers: "burger", tacos: "mexican", taco: "mexican", sushi: "japanese", deli: "delicatessen",
  hoagies: "sandwich", subs: "sandwich", supermarket: "grocery", groceries: "grocery",
  "drug store": "pharmacy", drugstore: "pharmacy", mechanic: "automotive repair", "auto repair": "automotive repair", "tire shop": "tire",
}));
/** Kinds a rider stops for: a word for one of these ("pizza", "diner", "state park") asks for the nearest. */
const STOPPED_FOR = new Set(["food", "treat", "coffee", "bar", "beer", "shop", "park", "view", "camp", "lodging", "moto"]);
/** The rest of the file is dentists and salons; of those, only what a ride may need. */
const NEEDED = /^(?:pharmacy|bank|bank or credit union|atm|covered bridge|museum|history museum|library|post office|laundromat|liquor store|urgent care clinic|automotive repair|tire shop|tire store|tire dealer and repair|antique store|car wash|golf course|airport|parking)$/i;
const MIN_OF_A_TYPE = 3;
/** One mark covers these kinds, but a rider who says "ice cream" does not mean a bakery, nor "winery" a brewery. */
const MIXED_KINDS = new Set(["treat", "beer", "bar", "lodging", "food"]);
/** "Holiday rental home" is not what "home" asks for, nor "Fast food restaurant" all of "food". */
const NEVER_A_TYPE = new Set(["home", "general", "food", "restaurant", "restaurants"]);
const singular = (word: string): string => word.replace(/ies$/, "y").replace(/([a-z]{3})s$/, "$1");

/** Makes a rider asks for by name: every dealer sells the same bikes, so the nearest one is the answer. */
const MAKES = new Set(["harley", "harley davidson", "indian", "triumph", "ducati", "bmw", "ktm", "honda", "yamaha", "kawasaki", "suzuki", "royal enfield", "husqvarna", "aprilia", "moto guzzi"]);
const DEALER_WORDS = /\s+(?:motorcycles?|dealers?|dealerships?|shop)$/;

/** A road asked for by its number, and how the file writes one. */
const ROAD_NUMBER = /^(us|sr|rt|rte|route|hwy|highway|i|interstate|[a-z]{2}) (?:route |rt |rte |hwy |highway )?(\d{1,4}[a-z]?)$/;
const NUMBERED_NAME = /^((?:[a-z]+ )*(?:route|highway|us|sr|interstate|i|[a-z]{2})) (\d{1,4}[a-z]?)(?: (?:north|south|east|west|n|s|e|w))?$/;

const SIGN = /^(?:I-|[A-Z]{2} )\d/;
/** Whose number it is: "US", "I", a state's code, or "state" when the words do not say which state. */
const roadNetwork = (word: string): string | null => (word === "us" ? "US" : word === "i" || word === "interstate" ? "I"
  : ["sr", "rt", "rte", "route", "hwy", "highway"].includes(word) ? "state" : US_STATE_CODES.has(word.toUpperCase()) ? word.toUpperCase() : null);

/** How riders write it, and how the file has it. */
const SHORT_FORMS: ReadonlyMap<string, string> = new Map(Object.entries({
  rd: "road", rt: "route", rte: "route", ave: "avenue", ln: "lane", hwy: "highway", pkwy: "parkway", tpke: "turnpike", mt: "mount", mtn: "mountain",
}));
const spelledOut = (typed: string): string => typed.split(" ").map((word) => SHORT_FORMS.get(word) ?? word).join(" ");

export function plainWords(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function kindOf(term: string): string | null {
  const category = PLACE_CATEGORIES.get(term);
  return (category === undefined ? undefined : CATEGORY_KINDS.get(category.query)) ?? KIND_WORDS.get(term) ?? null;
}

const cell = (letter: "f" | "g", size: number, lat: number, lon: number, reach: number): string => {
  const row = Math.floor(lat * size);
  const column = Math.floor(-lon * size);
  const names: string[] = [];
  for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) names.push(`${letter}${row + dy}x${column + dx}`);
  return `cells:(${names.join(" OR ")})`;
};
/** Rings around a point, tightest first: about 5, 25 and 60 miles. */
const RINGS = [
  (at: Coordinate) => cell("f", 20, at.lat, at.lon, 1),
  (at: Coordinate) => cell("g", 4, at.lat, at.lon, 1),
  (at: Coordinate) => cell("g", 4, at.lat, at.lon, 3),
] as const;

/** A word for the land itself is part of the name, never a title somebody leaves out ("mountain" is: Camelback Mountain Resort). */
const LAND = new Set(["creek", "river", "run", "lake", "pond", "hill", "hills", "ridge", "valley", "rock", "rocks", "falls", "gap", "hollow", "spring", "springs", "island", "forest", "brook", "glen", "bay", "beach"]);

/** Places the land made. Somebody who types one's whole name means it, and not the vineyard named after it. */
const HIGH_GROUND = new Set(["Peak", "Ridge", "Cliff", "Overlook"]);

/** How well a name answers the typed words: 1 is the name itself. */
function fitOf(typed: string, row: Row): number {
  const name = plainWords(row.name);
  if (name === typed) return 1;
  // Any branch of a chain is the chain; the beer garden at Longwood Gardens is not Longwood Gardens.
  if (row.brand !== "" && plainWords(row.brand) === typed) return INTERCHANGEABLE.has(row.kind) ? 1 : 0.9;
  // "Blue Mountain ski" is the Blue Mountain that is a ski area.
  const parts = `${name} ${plainWords(row.what)}`.split(" ");
  const wanted = typed.split(" ");
  if (name.startsWith(`${typed} `)) return 0.88;
  if (name.startsWith(typed)) return 0.8;
  // "Philadelphia Airport" is what people call Philadelphia International Airport.
  const words = name.split(" ");
  if (wanted.length > 1 && words[0] === wanted[0] && words.at(-1) === wanted.at(-1) && wanted.every((word) => words.includes(word))) {
    // Bear Creek Mountain is not what people call Bear Mountain: the creek makes it another place.
    return words.some((word) => LAND.has(word) && !wanted.includes(word)) ? 0.75 : 0.95;
  }
  const found = wanted.filter((word) => parts.some((part) => part.startsWith(word))).length;
  if (found === wanted.length) return 0.7;
  return 0.25 + 0.35 * (found / wanted.length);
}

/** Kinds where every branch is as good as another, so the nearest one wins. */
const INTERCHANGEABLE = new Set(["gas", "food", "coffee", "treat", "shop", "bar", "charge", "place", "lodging", "road"]);
/** "Phoenixville VegFest" is filed as a restaurant, open one Saturday in June. */
const ONCE_A_YEAR = /(?<!mani)fest(?:ival)?$/i;
const OPEN_IS_WORTH_MILES = 1;
const SAID_BY_ITS_MARK = new Set(["gas", "coffee", "road"]);
/** A park, lake or campground is listed at its gate, its office and its middle: one row, the best one. */
const SPREAD_OUT = new Set(["park", "camp", "view", "peak", "sight"]);
const SPREAD_METERS = 13_000;
/** There is one of each of these, so a pin far from all its namesakes is a wrong pin. */
const ONE_OF_A_KIND = /\b(?:national|state)\b.*\bpark\b/;
/** About 1.3 miles: the squares a stop beside the road can sit in. */
const BESIDE_DEGREES = 0.025;
/** Farther than this a small town is somebody else's namesake. */
const NAMESAKE_MILES = 150;
/** Lake Placid and Montauk are small, and a weekend away: a town of a couple of thousand counts this far out. */
const WEEKEND = { miles: 350, weight: 0.74 };

/** How far apart two sources may pin the same street number. */
const SAME_DOOR_METERS = 5_000;

/** The square a place sits in and the eight around it, each at least 90 m across: where its twin could be. */
function* twinSquares(row: Row): Generator<string> {
  for (let y = -1; y <= 1; y += 1) for (let x = -1; x <= 1; x += 1) yield `${Math.floor(row.lat * 1_000) + y},${Math.floor(row.lon * 700) + x}`;
}

/**
 * One pump island listed twice, under its brand and its owner, is one stop.
 * Each row is compared with its neighbours only: a city holds thousands.
 */
function oneListingEach(rows: readonly Scored[]): Scored[] {
  const kept: Scored[] = [];
  const spread = new Map<string, Row[]>();
  const squares = new Map<string, number[]>();
  const doors = new Map<string, number>();
  for (const entry of rows) {
    const { row } = entry;
    const name = plainWords(row.name).replace(/\bnatl rec area$/, "national recreation area");
    const park = row.kind === "park" || /national recreation area|national park|state park/.test(name);
    const shared = park || SPREAD_OUT.has(row.kind);
    const same = shared || row.kind === "place"
      ? spread.get(name)?.find((other) => haversine(other, row) <= (park ? 60_000 : SPREAD_METERS))
      : undefined;
    if (same !== undefined) {
      if (park && entry.miles !== null && haversine(same, row) > SPREAD_METERS) {
        const at = kept.findIndex((item) => item.row === same);
        if (at >= 0 && entry.miles < (kept[at]!.miles ?? Infinity)) {
          kept[at] = entry;
          spread.set(name, spread.get(name)!.map((item) => item === same ? row : item));
        }
      }
      continue;
    }
    // One shop at one street number, pinned a mile apart by two sources, is one shop: the pin of its own chain's list is right.
    const door = /^\d/.test(row.street) ? `${name.split(" ")[0]}|${plainWords(row.street)}|${plainWords(row.town)}|${row.region}` : null;
    const sameDoor = door === null ? undefined : doors.get(door);
    if (sameDoor !== undefined && haversine(kept[sameDoor]!.row, row) <= SAME_DOOR_METERS) {
      if (row.brand !== "" && kept[sameDoor]!.row.brand === "") kept[sameDoor] = entry;
      continue;
    }
    let twin = -1;
    for (const square of twinSquares(row)) {
      for (const at of squares.get(square) ?? []) {
        const other = kept[at]!.row;
        if ((twin < 0 || at < twin) && other.kind === row.kind && haversine(other, row) <= (row.kind === "gas" ? 90 : 40)
          && (row.kind === "gas" || plainWords(other.name).split(" ")[0] === name.split(" ")[0])) twin = at;
      }
    }
    if (twin < 0) {
      const home = `${Math.floor(row.lat * 1_000)},${Math.floor(row.lon * 700)}`;
      squares.set(home, [...(squares.get(home) ?? []), kept.length]);
      if (shared) spread.set(name, [...(spread.get(name) ?? []), row]);
      if (door !== null) doors.set(door, kept.length);
      kept.push(entry);
    }
    // Riders look for the sign out front, not the owner's name.
    else if (row.kind === "gas" && row.brand !== "" && kept[twin]!.row.brand === "") kept[twin] = entry;
  }
  return kept;
}

export function openPlaceIndex(path: string, hours?: PlaceHours): PlaceIndex | null {
  if (!existsSync(path)) return null;
  let db: DatabaseSync;
  let match: StatementSync;
  let spelled: StatementSync;
  let area: PlaceArea;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const version = db.prepare("select value from meta where key='version'").get() as { value: string } | undefined;
    if (version?.value !== PLACE_INDEX_VERSION) { db.close(); return null; }
    area = areaFrom((db.prepare("select value from meta where key='area'").get() as { value: string } | undefined)?.value);
    match = db.prepare("select p.* from place p where p.id in (select rowid from place_text where place_text match ? limit ?)");
    spelled = db.prepare("select word, uses from word where first=? and length(word) between ? and ?");
  } catch {
    return null;
  }
  const stocked = (lat: number, lon: number): boolean => lat >= area.south && lat <= area.north && lon >= area.west && lon <= area.east;
  const rowsFor = (expression: string, limit: number): Row[] => match.all(expression, limit) as unknown as Row[];
  /** Whether a row really is the kind it is filed under. */
  const isReal = (row: Row): boolean => (row.kind === "gas" ? isGasPump(row) : !(row.kind === "food" && ONCE_A_YEAR.test(row.name)));

  /** Every typed word must appear; the last one may still be half typed. */
  const wordsOf = (typed: string): string => {
    const parts = typed.split(" ");
    return parts.map((part, index) => (index === parts.length - 1 && !/^\d+$/.test(part) ? `"${part}"*` : `"${part}"`)).join(" AND ");
  };

  const score = (typed: string, row: Row, center: Coordinate | undefined): Scored => {
    const fit = fitOf(typed, row);
    const miles = center === undefined ? null : haversine(center, row) / METERS_PER_MILE;
    const near = miles === null ? 0 : 1 / (1 + miles / 18);
    const known = INTERCHANGEABLE.has(row.kind) && row.what !== "Airport" ? 0.15 : row.weight;
    const namesake = row.kind === "town" && miles !== null && miles > NAMESAKE_MILES && row.weight < (miles <= WEEKEND.miles ? WEEKEND.weight : 0.8) ? 0.4 : 0;
    // Blue Mountain is not Blue Mountain Vineyards, though the vineyard is closer.
    const saidInFull = fit === 1 && typed.includes(" ") && HIGH_GROUND.has(row.what ?? "") ? 0.15 : 0;
    // Nobody rides to the heliport on the hospital's roof.
    const roof = /\bheliport\b/i.test(row.name) && !typed.includes("heli") ? 0.5 : 0;
    return { row, fit, miles, score: fit + saidInFull + 0.55 * near + 0.6 * known - namesake - roof };
  };

  /** Rows fitting the words, as typed and with "rd" and "mt" written out. */
  const named = (typed: string, center: Coordinate | undefined): Scored[] => {
    const full = spelledOut(typed);
    if (full === typed) return namedAs(typed, center);
    const best = new Map<number, Scored>();
    for (const entry of [...namedAs(full, center), ...namedAs(typed, center)]) {
      if ((best.get(entry.row.id)?.score ?? -Infinity) < entry.score) best.set(entry.row.id, entry);
    }
    return [...best.values()].sort((a, b) => b.score - a.score);
  };

  /** Whether three or more pins of the same park agree on a spot this one is nowhere near. */
  const strayPin = (row: Row, rows: readonly Row[]): boolean => {
    const name = plainWords(row.name);
    if (!SPREAD_OUT.has(row.kind) || !ONE_OF_A_KIND.test(name)) return false;
    // "Ricketts Glen National Park" is a state park somebody misnamed: what it is called without its title settles it.
    const bare = name.replace(/ (?:national|state)\b.*$/, "");
    const others = rows.filter((other) => other !== row && SPREAD_OUT.has(other.kind) && (bare.includes(" ") ? plainWords(other.name).startsWith(bare) : plainWords(other.name) === name));
    return others.length >= 3 && others.every((other) => haversine(other, row) > SPREAD_METERS)
      && others.some((other) => others.filter((peer) => haversine(other, peer) <= SPREAD_METERS).length >= 3);
  };

  /** Rows fitting the words, looked for around the point first and then everywhere. */
  const namedAs = (typed: string, center: Coordinate | undefined): Scored[] => {
    const text = `{name more area}:(${wordsOf(typed)})`;
    const found = new Map<number, Row>();
    const add = (rows: readonly Row[]): void => { for (const row of rows) found.set(row.id, row); };
    if (center !== undefined) {
      add(rowsFor(`${text} AND ${RINGS[0](center)}`, 120));
      add(rowsFor(`${text} AND ${RINGS[1](center)}`, 200));
      if (found.size < 60) add(rowsFor(`${text} AND ${RINGS[2](center)}`, 200));
    }
    add(rowsFor(text, 120));
    // "wawa" is the store before it is the town of Wawa.
    const isBrand = [...found.values()].filter((row) => row.brand !== "" && plainWords(row.brand) === typed).length >= 3;
    const rows = [...found.values()];
    return rows.map((row) => score(typed, row, center))
      .map((entry) => (strayPin(entry.row, rows) ? { ...entry, score: entry.score - 0.5 } : entry))
      .map((entry) => (isBrand && entry.row.kind === "town" ? { ...entry, score: entry.score - 0.5 } : entry))
      .sort((a, b) => b.score - a.score);
  };

  /** Every place of one kind, nearest first, from the tightest ring that has enough. */
  const nearest = (kind: string, center: Coordinate): Scored[] => {
    for (const ring of RINGS) {
      const rows = rowsFor(`more:"k${kind}" AND ${ring(center)}`, 600).filter(isReal);
      if (rows.length < 8 && ring !== RINGS[2]) continue;
      return rows.map((row) => ({ row, fit: 1, miles: haversine(center, row) / METERS_PER_MILE, score: 0 })).sort((a, b) => a.miles - b.miles);
    }
    return [];
  };

  /**
   * Places whose type these words name, nearest first: "pizza" is the closest
   * pizza, not the best-fitting name in Philadelphia. Empty when too few places
   * around are called that; the words are then a name.
   */
  const ofType = (typed: string, center: Coordinate): Scored[] => {
    if (NEVER_A_TYPE.has(typed)) return [];
    const words = (TYPE_NAMES.get(typed) ?? TYPE_NAMES.get(singular(typed)) ?? singular(typed)).split(" ");
    const holds = (text: string): boolean => { const parts = plainWords(text).split(" "); return words.every((word) => parts.includes(word)); };
    const text = `{name more}:(${words.map((word) => `"${word}"`).join(" AND ")})`;
    for (const ring of RINGS) {
      const near = rowsFor(`${text} AND ${ring(center)}`, 600);
      const typedAs = near.filter((row) => holds(row.what) && (typed !== "breakfast" || row.kind !== "lodging") && (STOPPED_FOR.has(row.kind) || NEEDED.test(row.what)));
      if (typedAs.length < (ring === RINGS[2] ? MIN_OF_A_TYPE : 8)) continue;
      // "Tony's Pizza", filed as an Italian restaurant, is pizza too.
      const kinds = new Set(typedAs.map((row) => row.kind).filter((kind) => MIXED_KINDS.has(kind)));
      const rows = near.filter((row) => typedAs.includes(row) || (kinds.has(row.kind) && holds(row.name)));
      return rows.map((row) => ({ row, fit: 1, miles: haversine(center, row) / METERS_PER_MILE, score: 0 })).sort((a, b) => a.miles - b.miles);
    }
    return [];
  };

  /** Dealers of the make these words name, nearest first; none when they name no make. */
  const dealersOf = (typed: string, center: Coordinate): Scored[] => {
    const make = typed.replace(DEALER_WORDS, "");
    if (!MAKES.has(make)) return [];
    return rowsFor(`name:(${make.split(" ").map((word) => `"${word}"`).join(" AND ")}) AND more:"kmoto"`, 300)
      .map((row) => ({ row, fit: 1, miles: haversine(center, row) / METERS_PER_MILE, score: 0 })).sort((a, b) => a.miles - b.miles);
  };

  /** The road a number names ("US 15", "PA 611", "Route 6"), nearest first; none when the file has it only by another name. */
  const numberedRoad = (typed: string, center: Coordinate | undefined): Scored[] => {
    const said = ROAD_NUMBER.exec(typed);
    if (said === null) return [];
    const [, prefix, number] = said;
    const asked = roadNetwork(prefix!);
    if (asked === null) return [];
    const reach = (entry: Scored & { readonly its: string }): number => (entry.miles ?? 0) - (asked === "state" && entry.its === "US" ? 60 : 0);
    const nearest = rowsFor(`name:"${number}" AND more:"kroad"`, 1_200)
      .flatMap((row) => {
        const name = NUMBERED_NAME.exec(plainWords(row.name));
        const network = name === null || name[2] !== number ? null : roadNetwork(name[1]!.split(" ").at(-1)!);
        if (network === null || /\bcounty\b/.test(name![1]!)) return [];
        // The file writes a state's own road "PA 611" or, by its street name, "Route 611".
        const its = network === "state" && !/^(?:us|u s)\b/.test(name![1]!) ? row.region : /^(?:us|u s)\b/.test(name![1]!) ? "US" : network;
        return asked === its || (asked === "state" && its !== "I") ? [{ ...score(typed, row, center), its }] : [];
      })
      // "Route 6" is the one across the country before a short one in the next state over.
      .sort((a, b) => reach(a) - reach(b) || a.row.name.length - b.row.name.length);
    // One row a town, by the name on the sign when the file has both.
    const towns = new Map<string, (typeof nearest)[number]>();
    for (const entry of nearest) {
      const key = `${entry.its}|${entry.row.town}|${entry.row.region}`;
      const kept = towns.get(key);
      if (kept === undefined || (!SIGN.test(kept.row.name) && SIGN.test(entry.row.name))) towns.set(key, entry);
    }
    return [...towns.values()];
  };

  /** The town these words name, the closest and best known of its namesakes. */
  const townNamed = (typed: string, bias: Coordinate | undefined, half: boolean): Row | null => {
    const state = typed.split(" ").at(-1)!.toUpperCase();
    const bare = spelledOut(plainWords(withoutTrailingUsState(typed)));
    if (bare === "") return null;
    const rows = rowsFor(`name:(${half ? wordsOf(bare) : bare.split(" ").map((word) => `"${word}"`).join(" AND ")}) AND more:"ktown"`, 80)
      .filter((row) => (half ? plainWords(row.name).startsWith(bare) : plainWords(row.name) === bare))
      .filter((row) => bare === typed || !US_STATE_CODES.has(state) || row.region === state)
      .filter((row) => row.what !== "County");
    return rows.map((row) => score(bare, row, bias)).sort((a, b) => b.score - a.score)[0]?.row ?? null;
  };

  /** Words nobody uses, or nearly nobody, each replaced by the commonest word one letter away. */
  const corrected = (typed: string): string | null => {
    let changed = false;
    const parts = typed.split(" ").map((part) => {
      if (part.length < 4 || /\d/.test(part)) return part;
      const uses = rowsFor(`{name more area}:"${part}"*`, 4).length;
      if (uses > 3) return part;
      const near = (spelled.all(part[0]!, part.length - 1, part.length + 1) as unknown as { word: string; uses: number }[])
        .filter((entry) => oneEditApart(part, entry.word)).sort((a, b) => b.uses - a.uses)[0];
      if (near === undefined || near.uses < uses * 5) return part;
      changed = true;
      return near.word;
    });
    return changed ? parts.join(" ") : null;
  };

  const hoursOf = (row: Row): { hours?: OpeningHours } => {
    const found = STOPPED_FOR.has(row.kind) || row.kind === "gas" ? hours?.for({ name: row.name, kind: row.kind, coordinate: { lat: row.lat, lon: row.lon } }) : undefined;
    return found === undefined ? {} : { hours: found };
  };
  const placeOf = ({ row }: Pick<Scored, "row">, oneOfMany = false): PlaceMatch => {
    const where = row.kind === "town" || row.town === row.name ? [row.town === row.name ? "" : row.town, row.region] : [row.town, row.region];
    const area = where.filter((part) => part !== "").join(", ");
    const location = area !== "" && (` ${plainWords(row.street)} `).includes(` ${plainWords(area)} `) ? "" : area;
    // The pump or the cup beside the row says what it is, and the town matters more than the street.
    const what = row.what === "Town" || SAID_BY_ITS_MARK.has(row.kind) ? "" : row.what;
    return {
      id: `og:${row.id}`,
      label: [row.name, row.kind === "town" ? row.region : area].filter((part) => part !== "").join(", "),
      name: row.name,
      // Eight Wawas, or the pizza asked for: the street tells them apart, so it comes first and what they are is left out.
      context: (oneOfMany && row.street !== "" ? [[row.street, location].filter(Boolean).join(", ")] : [what, location, row.street]).filter((part) => part !== "").join(" · "),
      coordinate: { lat: row.lat, lon: row.lon },
      provider: "opengravel",
      kind: row.kind,
      ...(row.brand === "" ? {} : { brand: row.brand }),
      ...hoursOf(row),
    };
  };
  const indexed = ({ row }: Scored): IndexedPlace => ({
    id: `og:${row.id}`, name: row.name, what: row.what, town: row.town, region: row.region, street: row.street, brand: row.brand,
    coordinate: { lat: row.lat, lon: row.lon }, weight: row.weight, ...hoursOf(row),
  });
  /** The rows of a kind in a set of squares, one row for a pump listed twice. */
  const inCells = (names: readonly string[], kind: StopKind, limit: number, keep: (row: Row) => boolean = () => true, anyWord: readonly string[] = []): IndexedPlace[] =>
    oneListingEach(rowsFor(`more:"k${kind}"${anyWord.length === 0 ? "" : ` AND {name more}:(${anyWord.map((word) => `"${word}"`).join(" OR ")})`} AND cells:(${names.join(" OR ")})`, limit).filter((row) => isReal(row) && keep(row)).map((row) => ({ row, fit: 1, miles: null, score: 0 }))).map(indexed);

  /** Asked for any pump or any lunch: one known to be open is worth a mile more riding, and one that is shut waits behind the rest. */
  const openFirst = (rows: readonly Scored[]): Scored[] => {
    const now = Date.now();
    return rows.map((entry) => {
      const open = openWords(hoursOf(entry.row), now)?.open;
      return { entry, cost: (entry.miles ?? 0) - (open === true ? OPEN_IS_WORTH_MILES : 0) + (open === false ? 1_000 : 0) };
    }).sort((a, b) => a.cost - b.cost).map(({ entry }) => entry);
  };
  const answer = (rows: readonly Scored[], sure: boolean, typeSaid = false, anyWillDo = typeSaid): PlaceIndexAnswer => {
    const listed = anyWillDo ? openFirst(oneListingEach(rows.slice(0, 120))) : oneListingEach(rows.slice(0, 40));
    const shown = dedupePlaces(listed.map((entry) => placeOf(entry))).slice(0, 8);
    const places = shown.map((place) => {
      const entry = listed.find(({ row }) => `og:${row.id}` === place.id);
      return entry !== undefined && (typeSaid || shown.some((other) => other !== place && other.name === place.name)) ? placeOf(entry, true) : place;
    });
    return { places, sure };
  };

  const lookUp = (typed: string, bias: Coordinate | undefined): PlaceIndexAnswer => {
    // "gas near me", "closest coffee": the rider is the place.
    const here = typed.replace(/^(?:nearest|closest)\s+/, "").replace(/\s+(?:near me|nearby|close by|around me|around here|near here)$/, "");
    const split = /^(.+?)\s+(?:near|around|in|at|by)\s+(.+)$/.exec(here);
    // Off the file's ground, what it finds is only the nearest it knows of: somebody else may know better.
    const known = bias === undefined || stocked(bias.lat, bias.lon);
    const kind = kindOf(here);
    if (kind !== null && bias !== undefined) {
      const exact = MIXED_KINDS.has(kind) ? ofType(here, bias) : [];
      const rows = exact.length > 0 ? exact : nearest(kind, bias);
      // "gas" is never the city of Gastonia.
      if (rows.length > 0 || !known) return answer(rows, known, exact.length > 0, true);
    }

    const dealers = bias === undefined ? [] : dealersOf(here, bias).slice(0, 5);
    if (dealers.length > 0) {
      const ids = new Set(dealers.map((entry) => entry.row.id));
      return answer([...dealers, ...named(here, bias).filter((entry) => entry.fit >= 0.8 && !ids.has(entry.row.id))], known);
    }

    const numbered = numberedRoad(here, bias);
    if (numbered.length > 0) return answer(numbered, known);

    const typeOf = bias === undefined ? [] : ofType(here, bias);
    if (typeOf.length > 0) return answer(typeOf, known, true);

    // "wawa lehighton", "gas near jim thorpe", "campground hyner pa": what, and the town to look around.
    const parts = here.split(" ");
    const splits = split !== null ? [{ term: split[1]!, place: split[2]! }]
      : parts.slice(1).map((_, index) => ({ term: parts.slice(0, index + 1).join(" "), place: parts.slice(index + 1).join(" ") }));
    const around: Scored[] = [];
    for (const { term, place } of splits) {
      const town = place.length < 3 ? null : townNamed(place, bias, split !== null);
      if (town === null || (US_STATE_CODES.has(place.toUpperCase()) && split === null)) continue;
      const road = numberedRoad(term, town).filter((entry) => entry.miles! <= 25)
        .sort((a, b) => Number(b.row.town === town.name) - Number(a.row.town === town.name)).slice(0, 3);
      if (road.length > 0) { around.push(...road, { row: town, fit: 1, miles: 0, score: 0 }); break; }
      const wanted = kindOf(term);
      const typeThere = wanted === null || MIXED_KINDS.has(wanted) ? ofType(term, town).filter((entry) => entry.miles! <= 25) : [];
      const rows = typeThere.length > 0 ? typeThere.slice(0, 12) : (wanted === null ? named(term, town).filter((entry) => entry.fit >= 0.7 && entry.miles! <= 25 && entry.row.kind !== "road") : nearest(wanted, town).filter((entry) => entry.miles! <= 25))
        .sort((a, b) => (wanted === null ? Number(b.fit >= 0.96) - Number(a.fit >= 0.96) : 0) || a.miles! - b.miles!).slice(0, 12);
      if (rows.length === 0) continue;
      around.push(...rows, { row: town, fit: 1, miles: 0, score: 0 });
      break;
    }
    if (split !== null && around.length > 0) return answer(around, true);

    const state = parts.length > 1 && US_STATE_CODES.has(parts.at(-1)!.toUpperCase()) ? parts.at(-1)!.toUpperCase() : null;
    const bare = state === null ? here : parts.slice(0, -1).join(" ");
    const whole = named(bare, bias).filter((entry) => state === null || entry.row.region === state);
    const best = whole[0];
    if (around.length > 0 && (best === undefined || best.fit < 0.8)) {
      const ids = new Set(around.map((entry) => entry.row.id));
      return answer([...around, ...whole.filter((entry) => entry.fit >= 0.7 && !ids.has(entry.row.id))], true);
    }
    // "Hershey Park" is Hersheypark, not the pocket park two towns over that is spelled that way.
    const joined = bare.includes(" ") && !/\d/.test(bare)
      ? named(bare.replaceAll(" ", ""), bias).find((entry) => entry.fit === 1 && entry.row.kind !== "road" && (state === null || entry.row.region === state) && entry.row.weight > (best?.fit === 1 ? best.row.weight : 0))
      : undefined;
    if (joined !== undefined) return answer([joined, ...whole.filter((entry) => entry.row.id !== joined.row.id)], true);
    // A house number is a question for an address lookup.
    const address = /^\d+[a-z]?\s+[a-z]/.test(here) && (best === undefined || best.fit < 0.88);
    // Nor does "PA 32" ask for a dam or a salon with that number in its name.
    const unknownRoad = ROAD_NUMBER.test(here) && (best === undefined || best.fit < 1);
    return answer(whole, !address && !unknownRoad && best !== undefined && best.fit >= 0.7 && (known || best.row.kind === "town"));
  };

  return {
    area,
    search(query, bias) {
      const typed = plainWords(query);
      if (typed.length < 2) return { places: [], sure: true };
      try {
        const inFull = townAndState(typed);
        if (inFull !== null) {
          const there = lookUp(`${inFull.town} ${inFull.code}`, bias);
          // "Fort Washington" is a town of its own, so only a town by exactly that name settles it.
          if (there.sure && there.places[0]?.kind === "town" && plainWords(there.places[0].name) === inFull.town) return there;
        }
        const first = lookUp(typed, bias);
        if (/^\d/.test(typed) || (first.sure && first.places.length > 3)) return first;
        const fixed = corrected(typed);
        const second = fixed === null ? null : lookUp(fixed, bias);
        if (second === null || !second.sure) return first;
        return { places: dedupePlaces([...second.places, ...first.places]).slice(0, 8), sure: true };
      } catch {
        return { places: [], sure: false };
      }
    },
    stopsWithin(view, kind, limit, anyWord) {
      if (!stocked(view.south, view.west) || !stocked(view.north, view.east)) return null;
      const [letter, size] = view.north - view.south < 0.4 && view.east - view.west < 0.6 ? ["f", 20] as const : ["g", 4] as const;
      const names: string[] = [];
      for (let y = Math.floor(view.south * size); y <= Math.floor(view.north * size); y += 1) {
        for (let x = Math.floor(-view.east * size); x <= Math.floor(-view.west * size); x += 1) names.push(`${letter}${y}x${x}`);
      }
      try {
        return inCells(names, kind, limit, (row) => row.lat >= view.south && row.lat <= view.north && row.lon >= view.west && row.lon <= view.east, anyWord);
      } catch {
        return null;
      }
    },
    namesWithin(view, kinds, alsoWhat, most) {
      if (view.south > area.north || view.north < area.south || view.west > area.east || view.east < area.west) return null;
      const cells: string[] = [];
      for (let y = Math.floor(view.south * 20); y <= Math.floor(view.north * 20); y += 1) {
        for (let x = Math.floor(-view.east * 20); x <= Math.floor(-view.west * 20); x += 1) cells.push(`f${y}x${x}`);
      }
      const inView = (row: Row): boolean => row.lat >= view.south && row.lat <= view.north && row.lon >= view.west && row.lon <= view.east;
      const [wanted, also] = [new Set(kinds), new Set(alsoWhat)];
      const words = [...kinds.map((kind) => `"k${kind}"`), ...alsoWhat.map((what) => `(${plainWords(what).split(" ").map((word) => `"${word}"`).join(" AND ")})`)];
      try {
        return rowsFor(`more:(${words.join(" OR ")}) AND cells:(${cells.join(" OR ")})`, most)
          .filter((row) => (wanted.has(row.kind) || also.has(row.what)) && inView(row) && isReal(row))
          .map((row) => ({ kind: row.kind, place: { id: `og:${row.id}`, name: row.name, what: row.what, town: row.town, region: row.region, street: row.street, brand: row.brand, coordinate: { lat: row.lat, lon: row.lon }, weight: row.weight } }));
      } catch {
        return null;
      }
    },
    stopsBeside(line, kind) {
      const names = new Set<string>();
      let from: readonly [number, number] | undefined;
      for (const point of line) {
        if (!stocked(point[1], point[0])) return null;
        const start = from ?? point;
        from = point;
        // A step is a third of a square, so a long straight leg skips none.
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(point[0] - start[0]), Math.abs(point[1] - start[1])) * 60));
        for (let step = 0; step <= steps; step += 1) {
          const lon = start[0] + (point[0] - start[0]) * step / steps;
          const lat = start[1] + (point[1] - start[1]) * step / steps;
          for (const y of [lat - BESIDE_DEGREES, lat, lat + BESIDE_DEGREES]) for (const x of [lon - BESIDE_DEGREES, lon, lon + BESIDE_DEGREES]) {
            names.add(`f${Math.floor(y * 20)}x${Math.floor(-x * 20)}`);
          }
        }
      }
      try {
        const all = [...names];
        const found: IndexedPlace[] = [];
        for (let at = 0; at < all.length; at += 120) found.push(...inCells(all.slice(at, at + 120), kind, 1_200));
        return found;
      } catch {
        return null;
      }
    },
    townAt(coordinate) {
      try {
        const rows = rowsFor(`more:"ktown" AND ${RINGS[1](coordinate)}`, 400).filter((row) => row.what !== "County" && row.what !== "Neighborhood");
        const near = rows.map((row) => ({ row, miles: haversine(coordinate, row) / METERS_PER_MILE })).sort((a, b) => a.miles - b.miles)[0];
        if (near === undefined) return null;
        const place = placeOf(near);
        return near.miles <= 2 ? place : { ...place, name: `Near ${place.name}`, label: `Near ${place.label}` };
      } catch {
        return null;
      }
    },
  };
}

/** "cabot vermont" as a town and its state, the way the index writes them. */
function townAndState(typed: string): { readonly town: string; readonly code: string } | null {
  for (const [name, code] of US_STATE_NAMES) {
    if (typed.endsWith(` ${name}`)) return { town: typed.slice(0, -name.length - 1), code: code.toLowerCase() };
  }
  return null;
}

/** How long a missing index is believed before the file is looked for again. */
const RECHECK_MS = 60_000;
let shared: { readonly path: string; readonly index: PlaceIndex | null; readonly at: number } | null = null;

/** The index at `OGV_PLACE_INDEX_PATH`; a file copied over after the start is picked up within a minute. */
export function placeIndexFromEnv(env: Readonly<Record<string, string | undefined>> = process.env, now: () => number = Date.now): PlaceIndex | null {
  const path = env["OGV_PLACE_INDEX_PATH"]?.trim() || DEFAULT_PATH;
  if (shared?.path !== path || (shared.index === null && now() - shared.at >= RECHECK_MS)) shared = { path, index: openPlaceIndex(path, placeHoursFromEnv(env)), at: now() };
  return shared.index;
}
