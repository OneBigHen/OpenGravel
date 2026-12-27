/**
 * When a place is open, from OpenStreetMap (`infra/places/fetch-hours.py`).
 *
 * The place index has no hours of its own, so a stop is matched to them by
 * where it stands and what it is called. No match is "unknown", never "closed".
 * A missing file is no hours at all, never a failure.
 */

import { readFileSync } from "node:fs";

import type { OpeningHours } from "@/application/places/opening-hours";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

const DEFAULT_PATH = "/var/lib/opengravel/place-hours-v1.tsv";
/** The whole area the file is made for keeps this clock. */
const ZONE = "America/New_York";
/** Two sources pin one shop this far apart; next door is closer than that, so the name has to fit too. */
const SAME_SHOP_METERS = 120;
/** A pump by another name at the same spot is the same pump. */
const SAME_PUMP_METERS = 50;
const SQUARE = 500;
const DAY_MS = 86_400_000;
const WEEK_MINUTES = 7 * 24 * 60;
const DAYS_BACK = 3;
const DAYS_AHEAD = 7;

interface Listed extends Coordinate {
  readonly words: readonly string[];
  readonly gas: boolean;
  readonly week: string;
}

export interface PlaceHours {
  for(place: { readonly name: string; readonly kind: string; readonly coordinate: Coordinate }, now?: number): OpeningHours | undefined;
}

const FILLER = new Set(["the", "and", "of", "at"]);
function wordsOf(name: string): readonly string[] {
  const all = name.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const telling = all.filter((word) => !FILLER.has(word));
  return telling.length === 0 ? all : telling;
}
/** Every telling word of the shorter name is in the longer one. */
function sameName(a: readonly string[], b: readonly string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length > 0 && short.every((word) => long.includes(word));
}

/** Days kitchens and pumps keep other hours than they post: nothing is claimed for them. */
export function keepsHolidayHours(day: Date): boolean {
  const [month, date, weekday] = [day.getUTCMonth() + 1, day.getUTCDate(), day.getUTCDay()];
  if ((month === 1 && date === 1) || (month === 7 && date === 4) || (month === 12 && [24, 25, 31].includes(date))) return true;
  if (month === 11 && weekday === 4 && date >= 22 && date <= 28) return true;
  if (weekday !== 0 || (month !== 3 && month !== 4)) return false;
  // Easter Sunday, by the anonymous Gregorian rule.
  const year = day.getUTCFullYear();
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return month === Math.floor(n / 31) && date === (n % 31) + 1;
}

const wall = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

/** This week's hours as dated ranges on the place's own clock, cut short at a holiday. */
function dated(week: string, now: number): OpeningHours | undefined {
  // Wall-clock days are counted in UTC, where no day is 23 hours long.
  const today = Date.parse(`${new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE }).format(now)}T00:00:00Z`);
  const spans = week.split(",").map((span) => span.split("-").map(Number) as [number, number]);
  let first = today - DAYS_BACK * DAY_MS;
  let last = today + DAYS_AHEAD * DAY_MS;
  if (spans.length === 1 && spans[0]![1] - spans[0]![0] >= WEEK_MINUTES) return { zone: ZONE, ranges: [[wall(first), wall(last)]] };
  for (let day = first; day <= last; day += DAY_MS) {
    if (!keepsHolidayHours(new Date(day))) continue;
    if (day === today) return undefined;
    if (day < today) first = day + DAY_MS;
    else { last = day - DAY_MS; break; }
  }
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS;
  const ranges: [string, string][] = [];
  for (const weekStart of [-1, 0, 1].map((step) => monday + step * 7 * DAY_MS)) {
    for (const [from, to] of spans) {
      const start = weekStart + from * 60_000;
      if (start >= first && start < last + DAY_MS) ranges.push([wall(start), wall(weekStart + to * 60_000)]);
    }
  }
  return ranges.length === 0 ? undefined : { zone: ZONE, ranges };
}

export function placeHoursFrom(text: string): PlaceHours {
  const squares = new Map<string, Listed[]>();
  for (const line of text.split("\n")) {
    const [name, kind, lat, lon, week] = line.split("\t");
    if (name === undefined || week === undefined || !/^\d+-\d+(?:,\d+-\d+)*$/.test(week)) continue;
    const at = { lat: Number(lat), lon: Number(lon) };
    if (!Number.isFinite(at.lat) || !Number.isFinite(at.lon)) continue;
    const square = `${Math.floor(at.lat * SQUARE)},${Math.floor(at.lon * SQUARE)}`;
    const listed = { ...at, words: wordsOf(name), gas: kind === "gas", week };
    const there = squares.get(square);
    if (there === undefined) squares.set(square, [listed]);
    else there.push(listed);
  }
  return {
    for({ name, kind, coordinate }, now = Date.now()) {
      const words = wordsOf(name);
      const row = Math.floor(coordinate.lat * SQUARE);
      const column = Math.floor(coordinate.lon * SQUARE);
      let best: { readonly week: string; readonly meters: number } | undefined;
      for (let y = row - 1; y <= row + 1; y += 1) for (let x = column - 1; x <= column + 1; x += 1) {
        for (const listed of squares.get(`${y},${x}`) ?? []) {
          const meters = haversine(listed, coordinate);
          const same = sameName(words, listed.words) ? meters <= SAME_SHOP_METERS : listed.gas && kind === "gas" && meters <= SAME_PUMP_METERS;
          // The pumps of a store that shuts at night may run on: a pump asks the pump first.
          const cost = meters + (kind === "gas" && !listed.gas ? SAME_SHOP_METERS : 0);
          if (same && (best === undefined || cost < best.meters)) best = { week: listed.week, meters: cost };
        }
      }
      return best === undefined ? undefined : dated(best.week, now);
    },
  };
}

/** The hours at `OGV_PLACE_HOURS_PATH`, or none. */
export function placeHoursFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): PlaceHours | undefined {
  try {
    return placeHoursFrom(readFileSync(env["OGV_PLACE_HOURS_PATH"]?.trim() || DEFAULT_PATH, "utf8"));
  } catch {
    return undefined;
  }
}
