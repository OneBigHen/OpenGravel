/**
 * "Lunch halfway": a local place to eat near the middle of a long ride, open
 * when the rider gets there.
 *
 * A rider on a three-hour loop stops once, and the best stop is near the
 * middle, a short way off the line, local, and open at the hour they arrive.
 * This module cuts the middle stretch of the route for the along-route food
 * search, then ranks what comes back as a rider would:
 *
 * - **Open on arrival.** A place the schedule says is closed by then is left
 *   out. A place with no published hours can still be offered, but ranks
 *   behind one known to be open, and says so.
 * - **Near the middle.** Minutes of riding from the halfway mark, plus the
 *   detour there and back counted double (leaving the road costs more than
 *   riding it).
 * - **Local.** Chains (by the provider's brand or the name), wholesalers and
 *   plants are left out, with the same rules "Ride out for…" uses. A meal is
 *   not an ice cream parlor, and a sit-down place beats fast food a little.
 *
 * Pure: no clock, no provider. The caller passes the departure and zone.
 */

import type { AlongStop, LngLat } from "@/application/map-layers";
import { lineLengthMeters } from "@/application/map-layers";
import { METERS_PER_MILE } from "@/application/map-layers";
import { openingAt } from "@/application/places/opening-hours";
import type { Coordinate } from "@/domain/ride/types";

import { isChain, isNotAStop } from "./food-runs";

/** A ride shorter than this has no halfway meal: riders stop at the end instead. */
export const HALFWAY_MIN_SECONDS = 2 * 3600;
/** The middle stretch searched, as shares of the route's length. */
export const HALFWAY_FROM_SHARE = 0.35;
export const HALFWAY_TO_SHARE = 0.65;
/** How many places the line names: the pick and one or two others. */
export const HALFWAY_PICKS = 3;
/** Within this of the line, a place is "on your route" (matches the stop list's rule). */
const BESIDE_METERS = 150;
/** What a place with no published hours costs, in minutes of riding. */
const UNKNOWN_HOURS_COST = 12;
/** What fast food costs against a sit-down place, in minutes of riding. */
const FAST_FOOD_COST = 6;
/** Kinds that are not a meal. */
const NOT_A_MEAL = /ice cream|dessert|frozen yogurt|candy/i;

/** The middle stretch of `line` and how far along the route it starts. */
export interface HalfwayStretch {
  readonly line: readonly LngLat[];
  readonly startMeters: number;
  readonly totalMeters: number;
}

/** One place to stop, as the line says it. */
export interface HalfwayPick {
  readonly id: string;
  readonly name: string;
  readonly coordinate: Coordinate;
  readonly context: string;
  /** Miles from the start along the route. */
  readonly mile: number;
  /** Minutes there and back off the line; 0 when it is beside the road. */
  readonly detourMinutes: number;
  /** When the rider gets there. */
  readonly arrivalMs: number;
  /** "open till 8 pm", "open when you get there", or "hours unknown". */
  readonly hours: string;
  readonly open: boolean | null;
  /** The place's own time zone, when its hours named one. */
  readonly zone: string | null;
  readonly score: number;
}

function interpolate(a: LngLat, b: LngLat, share: number): LngLat {
  return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
}

function segmentMeters(a: LngLat, b: LngLat): number {
  return lineLengthMeters([a, b]);
}

/**
 * The stretch of `line` between {@link HALFWAY_FROM_SHARE} and
 * {@link HALFWAY_TO_SHARE} of its length, cut at exact points; `null` for a
 * line with no length.
 */
export function halfwayStretch(line: readonly LngLat[], fromShare = HALFWAY_FROM_SHARE, toShare = HALFWAY_TO_SHARE): HalfwayStretch | null {
  const totalMeters = lineLengthMeters(line);
  if (line.length < 2 || !Number.isFinite(totalMeters) || totalMeters <= 0) return null;
  const from = totalMeters * fromShare;
  const to = totalMeters * toShare;
  const cut: LngLat[] = [];
  let walked = 0;
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]!;
    const b = line[index]!;
    const length = segmentMeters(a, b);
    const next = walked + length;
    if (length > 0 && next >= from && walked <= to) {
      if (cut.length === 0) cut.push(walked >= from ? a : interpolate(a, b, (from - walked) / length));
      if (next <= to) cut.push(b);
      else {
        cut.push(interpolate(a, b, (to - walked) / length));
        break;
      }
    }
    walked = next;
  }
  return cut.length < 2 ? null : { line: cut, startMeters: from, totalMeters };
}

function localMinutes(ms: number, timeZone: string | null): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", hourCycle: "h23", ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(ms));
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
  } catch {
    return null;
  }
}

/** The meal a stop at `ms` is: "Breakfast", "Brunch", "Lunch", "Dinner", or "A bite" between them. */
export function halfwayMeal(ms: number, timeZone: string | null): string {
  const minutes = localMinutes(ms, timeZone);
  if (minutes === null) return "A bite";
  if (minutes >= 6 * 60 && minutes < 10 * 60) return "Breakfast";
  if (minutes >= 10 * 60 && minutes < 11 * 60 + 30) return "Brunch";
  if (minutes >= 11 * 60 + 30 && minutes < 15 * 60) return "Lunch";
  if (minutes >= 17 * 60 && minutes < 21 * 60) return "Dinner";
  return "A bite";
}

export interface HalfwayTrip {
  readonly departureMs: number;
  readonly durationSeconds: number;
  readonly stretch: HalfwayStretch;
}

/**
 * The places from an along-route food search on the middle stretch, best
 * first, at most {@link HALFWAY_PICKS}; empty when none is local and open.
 */
export function pickHalfwayStops(stops: readonly AlongStop[], trip: HalfwayTrip): readonly HalfwayPick[] {
  const { stretch, durationSeconds, departureMs } = trip;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !Number.isFinite(departureMs)) return [];
  const pace = stretch.totalMeters / durationSeconds;
  const middle = stretch.totalMeters / 2;
  const seen = new Set<string>();
  const picks: HalfwayPick[] = [];
  for (const { feature, alongMeters, offMeters } of stops) {
    if (feature.geometry.type !== "Point") continue;
    const name = feature.name.trim();
    const key = name.toLowerCase();
    const kinds = feature.kinds ?? [];
    if (seen.has(key) || isChain({ name, ...(feature.brand === undefined ? {} : { brand: feature.brand }) }) || isNotAStop(name)) continue;
    if (kinds.some((kind) => NOT_A_MEAL.test(kind))) continue;
    const routeMeters = stretch.startMeters + alongMeters;
    const detourMinutes = offMeters < BESIDE_METERS ? 0 : Math.max(1, Math.round((2 * offMeters) / pace / 60));
    const arrivalMs = departureMs + ((routeMeters + offMeters) / pace) * 1000;
    const schedule = openingAt(feature.hours, arrivalMs);
    if (schedule?.open === false) continue;
    seen.add(key);
    const open = schedule === null ? null : true;
    const hours = schedule === null ? "hours unknown" : schedule.until ? `open till ${schedule.until}` : "open when you get there";
    const fromMiddle = Math.abs(routeMeters - middle) / pace / 60;
    const fastFood = kinds.some((kind) => /fast food/i.test(kind));
    const score = fromMiddle + detourMinutes * 2 + (open === null ? UNKNOWN_HOURS_COST : 0) + (fastFood ? FAST_FOOD_COST : 0);
    const [lon, lat] = feature.geometry.coordinates;
    picks.push({
      id: feature.id,
      name,
      coordinate: { lon, lat },
      context: feature.detail ?? "",
      mile: routeMeters / METERS_PER_MILE,
      detourMinutes,
      arrivalMs,
      hours,
      open,
      zone: feature.hours?.zone ?? null,
      score: Math.round(score * 10) / 10,
    });
  }
  return picks.sort((a, b) => a.score - b.score || a.mile - b.mile).slice(0, HALFWAY_PICKS);
}

function clockWord(ms: number, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, ...(timeZone ? { timeZone } : {}) })
      .format(new Date(ms)).replace(/:00/, "").replace(/\s?(AM|PM)$/i, (suffix) => ` ${suffix.trim().toLowerCase()}`);
  } catch {
    return "";
  }
}

/**
 * "mile 41 · on your route · open till 8 pm · you get there about 12:10 pm",
 * in the place's own zone when its hours named one (so the clock and the hours agree).
 */
export function halfwayDetail(pick: HalfwayPick, timeZone: string | null): string {
  const off = pick.detourMinutes === 0 ? "on your route" : `${pick.detourMinutes} min off the route`;
  const at = clockWord(pick.arrivalMs, pick.zone ?? timeZone);
  return [`mile ${Math.round(pick.mile)}`, off, pick.hours, ...(at === "" ? [] : [`you get there about ${at}`])].join(" · ");
}
