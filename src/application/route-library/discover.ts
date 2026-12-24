import { oneEditApart } from "@/domain/util/one-edit-apart";
import { US_STATES } from "@/application/geocoding/us-states";

import { hasLine, kmBetween, LIBRARY_CHIP_LABEL, sortBest, type LibraryChip } from "./client";
import type { IndexRow } from "./types";

/**
 * How a rider finds a ride in the national library: by name, by state, near
 * them, and the best ones around a map view. Pure functions over the index the
 * phone already holds; nothing here invents a fact the index does not carry.
 */

const KM_PER_MILE = 1.609344;

/** Code to name: "NC" to "North Carolina". */
export const STATE_NAME: ReadonlyMap<string, string> = new Map(Object.entries(US_STATES).map(([name, code]) => [code, name]));

export function stateName(code: string): string {
  return STATE_NAME.get(code) ?? code;
}

/** The two-letter code for a typed state name or code ("north carolina", "nc"), else null. */
export function stateFromText(text: string): string | null {
  const word = text.trim().toLowerCase();
  if (word === "") return null;
  for (const [name, code] of Object.entries(US_STATES)) if (name.toLowerCase() === word || code.toLowerCase() === word) return code;
  return null;
}

export function milesBetween(origin: readonly [number, number], point: readonly [number, number]): number {
  return kmBetween(origin, point) / KM_PER_MILE;
}

function words(text: string): readonly string[] {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter((word) => word !== "");
}

/** "jim thrope" is Jim Thorpe: words no ride has become the commonest one a letter away. Null when there is none. */
function respelled(rows: readonly IndexRow[], tokens: readonly string[]): string | null {
  const uses = new Map<string, number>();
  for (const row of rows) for (const word of [...roadWords(row.n), ...row.st.flatMap((code) => words(stateName(code)))]) uses.set(word, (uses.get(word) ?? 0) + 1);
  // Names are read with their road words shortened, so "drive" is counted here, and it is the likeliest slip.
  for (const word of Object.keys(ROAD_WORDS)) uses.set(word, rows.length + 1);
  const known = [...uses.keys()];
  const meant = tokens.map((token) => {
    if (token.length < 4 || /\d/.test(token) || known.some((word) => word.includes(token))) return token;
    return known.filter((word) => word[0] === token[0] && oneEditApart(token, word)).sort((a, b) => uses.get(b)! - uses.get(a)!)[0] ?? token;
  });
  return meant.every((word, index) => word === tokens[index]) ? null : meant.join(" ");
}

/**
 * Rides whose name or state matches every word typed: a name that starts with
 * the text first, then one that contains it, then the rest; inside each, the
 * usual best-first order. A typed state name or code lists that whole state.
 * When it is known where the rider is, the ride they can get to comes first:
 * "river road" is the one nearby and not one in Louisiana.
 */
export function searchRows(rows: readonly IndexRow[], text: string, origin?: readonly [number, number]): readonly IndexRow[] {
  const tokens = roadWords(text);
  if (tokens.length === 0) return rows;
  const wanted = stateFromText(text);
  const phrase = tokens.join(" ");
  const tier = new Map<string, number>();
  for (const row of rows) {
    if (wanted !== null && row.st.includes(wanted)) { tier.set(row.id, 3); continue; }
    const name = roadWords(row.n).join(" ");
    const places = row.st.flatMap((code) => [code.toLowerCase(), ...words(stateName(code))]);
    const every = tokens.every((token) => name.includes(token) || places.some((place) => place === token || (token.length >= 3 && place.startsWith(token))));
    if (every) tier.set(row.id, name.startsWith(phrase) && origin === undefined ? 0 : name.includes(phrase) ? 1 : 2);
  }
  if (tier.size === 0) {
    const meant = respelled(rows, tokens);
    if (meant !== null) return searchRows(rows, meant, origin);
  }
  const found = sortBest(rows.filter((row) => tier.has(row.id)), origin);
  return [...found].sort((a, b) => tier.get(a.id)! - tier.get(b.id)!);
}

const ROAD_WORDS: Readonly<Record<string, string>> = { road: "rd", route: "rt", rte: "rt", highway: "hwy", mount: "mt", mountain: "mtn", parkway: "pkwy", turnpike: "tpke", drive: "dr", lane: "ln", avenue: "ave", street: "st" };
const ROUTE_PREFIX = new Set(["rt", "hwy", "us", "sr", "state", "pa", "nj", "ny", "md", "de", "va", "wv"]);
const roadWords = (text: string): readonly string[] => words(text).map((word) => ROAD_WORDS[word] ?? word);

/** "Route 611", "pa 125", "River Rd": the rider means a road, not a town or a shop. */
export function namesARoad(text: string): boolean {
  const typed = roadWords(text);
  return typed.some((word, index) => /^\d{1,4}$/.test(word) && ROUTE_PREFIX.has(typed[index - 1] ?? "")) || ["rd", "pike", "tpke", "pkwy", "hwy", "loop"].includes(typed.at(-1) ?? "");
}

/** Farther than this is another trip, not today's ride. */
const NAMED_MILES = 150;

/**
 * The rides near enough to go to whose name holds every word typed, the last one perhaps half typed.
 * A route number has to be that number, however the road is written: "rt 611" is "Route 611 North".
 */
export function ridesNamed(rows: readonly IndexRow[], text: string, origin: readonly [number, number] | undefined, count = 3): readonly IndexRow[] {
  const typed = roadWords(text);
  const wanted = typed.filter((word, index) => !(ROUTE_PREFIX.has(word) && /^\d{1,4}$/.test(typed[index + 1] ?? "")));
  if (wanted.join("").length < 3) return [];
  const found = rows.flatMap((row) => {
    const miles = origin === undefined || row.p === null ? null : milesBetween(origin, row.p);
    if (origin !== undefined && (miles === null || miles > NAMED_MILES)) return [];
    const name = roadWords(row.n);
    if (!wanted.every((word, index) => name.some((part) => part === word || (index === wanted.length - 1 && !/^\d+$/.test(word) && part.startsWith(word))))) return [];
    return [{ row, starts: name[0]!.startsWith(wanted[0]!), miles: miles ?? 0 }];
  });
  return found.sort((a, b) => Number(b.starts) - Number(a.starts) || b.row.q - a.row.q || a.miles - b.miles).slice(0, count).map(({ row }) => row);
}

export interface NearResult {
  readonly rows: readonly IndexRow[];
  /** The radius the rides were found in; null when there were too few and the nearest were taken instead. */
  readonly radiusMiles: number | null;
}

/**
 * Near me: rides that start within 75 mi, best first (score, then distance).
 * With fewer than five, the nearest twenty instead, nearest first.
 */
export function ridesNear(rows: readonly IndexRow[], origin: readonly [number, number], radiusMiles = 75, minimum = 5, fallback = 20): NearResult {
  const placed = rows.flatMap((row) => (row.p === null ? [] : [{ row, away: milesBetween(origin, row.p) }]));
  const inside = placed.filter((item) => item.away <= radiusMiles);
  if (inside.length >= minimum) return { rows: sortBest(inside.map((item) => item.row), origin), radiusMiles };
  return { rows: placed.sort((a, b) => a.away - b.away || a.row.id.localeCompare(b.row.id)).slice(0, fallback).map((item) => item.row), radiusMiles: null };
}

/** About five hours in the saddle. */
const DAY_RIDE_MILES = 150;
/** This much farther away has to be one step better on the library's score. */
const MILES_PER_STEP = 20;

/** The few to show first: good and close, and ones that fit in a day before a weekend's worth. */
export function worthTheTrip(rows: readonly IndexRow[], origin: readonly [number, number]): readonly IndexRow[] {
  const worth = (row: IndexRow): number =>
    row.q - (row.p === null ? Infinity : milesBetween(origin, row.p) / MILES_PER_STEP) - (row.mi !== null && row.mi > DAY_RIDE_MILES ? 10 : 0);
  const ranked = new Map(rows.map((row) => [row.id, worth(row)]));
  return [...rows].sort((a, b) => ranked.get(b.id)! - ranked.get(a.id)! || a.id.localeCompare(b.id));
}

/** "12 mi away" for a ride that starts there, "About 12 mi away" when the index only knows the area. */
export function awayWords(row: IndexRow, origin: readonly [number, number] | undefined): string | null {
  if (origin === undefined || row.p === null) return null;
  const miles = milesBetween(origin, row.p);
  const rounded = miles < 10 ? Math.max(1, Math.round(miles)) : Math.round(miles / 5) * 5;
  if (row.pp === "start") return miles < 1 ? "Starts near you" : `${rounded} mi away`;
  return `About ${rounded} mi away`;
}

/** The best rides around a map view: Great ride or Standout, best score first, then the closest to the middle of the view. */
export function bestNear(rows: readonly IndexRow[], centre: readonly [number, number], count = 8): readonly IndexRow[] {
  return rows
    .filter((row) => row.q >= 4 && row.p !== null)
    .map((row) => ({ row, away: kmBetween(centre, row.p!) }))
    .sort((a, b) => b.row.q - a.row.q || Number(hasLine(b.row)) - Number(hasLine(a.row)) || a.away - b.away || a.row.id.localeCompare(b.row.id))
    .slice(0, count)
    .map((item) => item.row);
}

export interface StateTile {
  readonly code: string;
  readonly name: string;
  readonly count: number;
}

/** One tile per state that has rides, by name; a ride in two states counts in both. */
export function stateTiles(rows: readonly IndexRow[]): readonly StateTile[] {
  const counts = new Map<string, number>();
  for (const row of rows) for (const code of row.st) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].map(([code, count]) => ({ code, name: stateName(code), count })).sort((a, b) => a.name.localeCompare(b.name));
}

export interface ResultsFilter {
  readonly types: readonly LibraryChip[];
  readonly standout: boolean;
  readonly state: string | undefined;
  readonly search: string;
  readonly near: boolean;
}

/** Whether the rider has narrowed the library at all: the home sections give way to a result list. */
export function narrowed(filter: ResultsFilter): boolean {
  return filter.types.length > 0 || filter.standout || filter.state !== undefined || filter.search.trim() !== "" || filter.near;
}

/** "Twisty rides in North Carolina", "Standout rides near you", "Rides matching “dragon”". */
export function resultsTitle(filter: ResultsFilter): string {
  const kinds = filter.types.map((chip) => LIBRARY_CHIP_LABEL[chip]);
  const what = kinds.length === 0 ? "" : kinds.length === 1 ? kinds[0]! : `${kinds.slice(0, -1).join(", ")} or ${kinds.at(-1)}`;
  const lead = [filter.standout ? "Standout" : "", what].filter((part) => part !== "").join(" ");
  const noun = filter.types.length === 1 && filter.types[0] === "trips" ? "" : " rides";
  const base = lead === "" ? "Rides" : `${lead}${noun}`;
  const place = filter.near ? " near you" : filter.state === undefined ? "" : ` in ${stateName(filter.state)}`;
  const named = filter.search.trim() === "" ? "" : ` matching “${filter.search.trim()}”`;
  return `${base}${place}${named}`;
}
