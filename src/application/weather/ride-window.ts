/**
 * "Best time to ride": the window in the next three days when this exact ride
 * is dry, warmest at riding speed, calm, and has no low sun in the rider's eyes.
 *
 * A rider planning a Saturday loop does not want the forecast for a town; they
 * want "leave between 10 and 1". This module tries every whole-hour departure
 * in the horizon, reads the hourly forecast where the rider will be at each
 * sample's ETA, and scores the ride as a rider would feel it:
 *
 * - **Likely rain is out.** A departure with any sample at or above
 *   {@link RIDE_WINDOW_WET_PCT} (or thunder, snow, sleet or ice in the words) is
 *   never offered as a good time. A lower chance costs more the higher it is,
 *   weighed against the cold: a slight chance of a shower at 50°F beats a dry
 *   ride that feels like 23°F.
 * - **Cold** is the wind chill at riding speed (the same rule "Dress for" uses),
 *   at the coldest sample, and costs more below freezing; **heat** is the
 *   warmest air. A ride with air at or below freezing anywhere (ice on the
 *   road), or that feels colder than {@link RIDE_WINDOW_TOO_COLD_FEELS_F} at
 *   speed, is never offered either: the driest hour of a frozen week is not a
 *   good time to ride.
 * - **Wind** above 15 mph and **low sun ahead** (NOAA sun against the route's own
 *   headings, ignored when the sky at that hour hides the sun) cost a little.
 *
 * Honest limits, kept on purpose:
 *
 * - **Unknown is never good.** A departure with any sample missing a forecast
 *   is skipped, never scored as dry; and "rain every hour" is said only when
 *   every daylight hour was read.
 * - **Daylight only.** A departure before sunrise at the start, or a finish
 *   after sunset at the end, is not offered: this names a good time to ride,
 *   and a dark finish is not one.
 * - **The ride's own times.** ETAs come from the route's measured duration
 *   spread over its distance, the same rule the weather strip uses.
 *
 * Pure: no clock, no provider.
 */

import type { WeatherForecastPeriod } from "@/application/preparation/providers";
import { sunriseOnDepartureDay, sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import type { Coordinate } from "@/domain/ride/types";

import { windChillF } from "./ride-feel";
import { forecastForInstant } from "./route-weather";
import { skyHidesSun, sunGlareAlong } from "./sun-glare";

/** How far ahead the window looks. NWS hourly reaches ~6 days; three is what a rider plans around. */
export const RIDE_WINDOW_HORIZON_HOURS = 72;
/** At or above this rain chance anywhere on the ride, rain is likely: the departure is wet and never offered. */
export const RIDE_WINDOW_WET_PCT = 40;
/** Air at or below this anywhere on the ride: ice is possible, so the hour is never offered. */
export const RIDE_WINDOW_ICE_AIR_F = 32;
/** Felt this cold or colder at riding speed, the hour is never offered. */
export const RIDE_WINDOW_TOO_COLD_FEELS_F = 20;
/** Departures scoring within this of the best one on the same day make up its window. */
export const RIDE_WINDOW_TOLERANCE = 6;
/** A planned departure this much worse than the best window is worth a louder line. */
export const RIDE_WINDOW_WORTH_MOVING = 15;

const HOUR_MS = 3_600_000;
const STORMY = /thunder|t-storm|snow|sleet|freezing|ice|hail|blizzard/i;

/** One sampled point of the route: where it is and how long after departure the rider is there. */
export interface RideWindowPoint {
  readonly coordinate: Coordinate;
  readonly elapsedSeconds: number;
  /** The hourly forecast for the point's cell, or `null` when the provider did not answer. */
  readonly periods: readonly WeatherForecastPeriod[] | null;
}

export interface RideWindowInput {
  readonly line: readonly Coordinate[];
  readonly durationSeconds: number;
  readonly points: readonly RideWindowPoint[];
  /** The speed "Dress for" uses (`ridingSpeedMph`); the wind chill is felt at it. */
  readonly speedMph: number;
  readonly nowMs: number;
  readonly horizonHours?: number;
}

/** One departure, as the rider would feel the ride. */
export interface RideCandidate {
  readonly departureMs: number;
  /** The highest rain chance at any sample, percent. */
  readonly rainPct: number;
  /** The coldest felt temperature at riding speed, °F, rounded. */
  readonly feelsF: number;
  /** The warmest air on the ride, °F, rounded. */
  readonly warmestF: number;
  /** The coldest air on the ride, °F, rounded. */
  readonly coldestF: number;
  readonly windMph: number;
  /** Seconds of low sun ahead under a sky that would show it. */
  readonly glareSeconds: number;
  readonly wet: boolean;
  /** Freezing air or a bitter wind chill: never offered, like wet. */
  readonly cold: boolean;
  /** Lower is better. */
  readonly score: number;
}

/** A run of good departures on one day around the best of them. */
export interface RideWindow {
  readonly fromMs: number;
  readonly toMs: number;
  readonly best: RideCandidate;
}

export type RideWindowAnswer =
  | {
      readonly status: "ok";
      readonly best: RideWindow;
      /** The best window on another day, when there is one. */
      readonly other: RideWindow | null;
      /** Every daylight departure scored, so the planned one can be compared without asking again. */
      readonly candidates: readonly RideCandidate[];
    }
  | { readonly status: "none"; readonly reason: "wet" | "cold" | "dark" | "unknown"; readonly candidates: readonly RideCandidate[] };

function rideDaylit(line: readonly Coordinate[], departureMs: number, durationSeconds: number): boolean {
  const start = line[0]!;
  const end = line.at(-1)!;
  const departure = new Date(departureMs).toISOString();
  const finishMs = departureMs + durationSeconds * 1000;
  // Both crossings of the departure's own day: a 1 am start must not borrow the next evening's sunset.
  const sunrise = sunriseOnDepartureDay(start, departure);
  const sunset = sunsetOnDepartureDay(end, departure);
  if (sunrise === null || sunset === null) return false;
  return departureMs >= Date.parse(sunrise) && finishMs <= Date.parse(sunset.sunset);
}

/** What a rain chance costs: nothing to 10%, then steeper past the 20% the strip calls rain. */
function rainCost(pct: number): number {
  if (pct <= 10) return 0;
  if (pct <= 20) return (pct - 10) * 1.5;
  if (pct < RIDE_WINDOW_WET_PCT) return 15 + (pct - 20) * 3;
  return 75 + (pct - RIDE_WINDOW_WET_PCT) * 4;
}

/** The ride leaving at `departureMs`, or `null` when any sample has no forecast then. */
export function rideCandidate(input: RideWindowInput, departureMs: number): RideCandidate | null {
  let rainPct = 0;
  let feels = Number.POSITIVE_INFINITY;
  let warmest = Number.NEGATIVE_INFINITY;
  let coldest = Number.POSITIVE_INFINITY;
  let windMph = 0;
  let stormy = false;
  const skies: { readonly atMs: number; readonly words: string }[] = [];
  for (const point of input.points) {
    if (point.periods === null) return null;
    const atMs = departureMs + point.elapsedSeconds * 1000;
    const period = forecastForInstant(point.periods, atMs);
    const temp = period?.temperatureF;
    const rain = period?.precipChance;
    if (period === null || typeof temp !== "number" || !Number.isFinite(temp) || typeof rain !== "number" || !Number.isFinite(rain)) return null;
    rainPct = Math.max(rainPct, rain);
    feels = Math.min(feels, windChillF(temp, input.speedMph));
    warmest = Math.max(warmest, temp);
    coldest = Math.min(coldest, temp);
    if (typeof period.windMph === "number" && Number.isFinite(period.windMph)) windMph = Math.max(windMph, period.windMph);
    if (STORMY.test(period.shortForecast)) stormy = true;
    skies.push({ atMs, words: period.shortForecast });
  }
  if (skies.length === 0) return null;
  const glare = sunGlareAlong({ line: input.line, departureMs, durationSeconds: input.durationSeconds });
  // A low sun counts only under a sky that would show it at that hour.
  const glareSeconds = (glare?.ahead ?? []).reduce((total, stretch) => {
    const sky = skies.reduce((near, entry) => (Math.abs(entry.atMs - stretch.startMs) < Math.abs(near.atMs - stretch.startMs) ? entry : near));
    return skyHidesSun(sky.words) ? total : total + (stretch.endMs - stretch.startMs) / 1000;
  }, 0);
  const feelsF = Math.round(feels);
  const warmestF = Math.round(warmest);
  const coldestF = Math.round(coldest);
  const wet = stormy || rainPct >= RIDE_WINDOW_WET_PCT;
  const cold = coldestF <= RIDE_WINDOW_ICE_AIR_F || feelsF <= RIDE_WINDOW_TOO_COLD_FEELS_F;
  const score =
    rainCost(rainPct)
    + (stormy ? 100 : 0)
    + Math.max(0, 55 - feelsF) * 1.2
    + Math.max(0, 32 - feelsF) * 2
    + Math.max(0, warmestF - 86) * 1.5
    + Math.max(0, windMph - 15)
    + (glareSeconds / 60) * 1.5;
  return { departureMs, rainPct, feelsF, warmestF, coldestF, windMph, glareSeconds, wet, cold, score: Math.round(score * 10) / 10 };
}

function dayKey(ms: number, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** The run of good departures around `best` on its own day (consecutive hours only). */
function windowAround(best: RideCandidate, good: readonly RideCandidate[], timeZone: string | null): RideWindow {
  const day = dayKey(best.departureMs, timeZone);
  const fits = (candidate: RideCandidate | undefined): candidate is RideCandidate =>
    candidate !== undefined && !candidate.wet && !candidate.cold && candidate.score <= best.score + RIDE_WINDOW_TOLERANCE && dayKey(candidate.departureMs, timeZone) === day;
  const byHour = new Map(good.map((candidate) => [candidate.departureMs, candidate]));
  let fromMs = best.departureMs;
  while (fits(byHour.get(fromMs - HOUR_MS))) fromMs -= HOUR_MS;
  let toMs = best.departureMs;
  while (fits(byHour.get(toMs + HOUR_MS))) toMs += HOUR_MS;
  return { fromMs, toMs, best };
}

/**
 * Every whole-hour departure from the current hour to the horizon, scored; the
 * best dry daylight window, and the best on another day. The current hour (a
 * few minutes gone) stands for leaving now, so a "now" plan always has a scored
 * hour to compare. `timeZone` decides what a "day" is for grouping (the
 * rider's own), and is optional.
 */
export function bestRideWindows(input: RideWindowInput, timeZone: string | null): RideWindowAnswer {
  const horizon = input.horizonHours ?? RIDE_WINDOW_HORIZON_HOURS;
  const first = Math.floor(input.nowMs / HOUR_MS) * HOUR_MS;
  const candidates: RideCandidate[] = [];
  let daylit = 0;
  for (let departureMs = first; departureMs <= input.nowMs + horizon * HOUR_MS; departureMs += HOUR_MS) {
    if (!rideDaylit(input.line, departureMs, input.durationSeconds)) continue;
    daylit += 1;
    const candidate = rideCandidate(input, departureMs);
    if (candidate !== null) candidates.push(candidate);
  }
  if (daylit === 0) return { status: "none", reason: "dark", candidates };
  const dry = candidates.filter((candidate) => !candidate.wet && !candidate.cold);
  if (dry.length === 0) {
    // "Wet" or "too cold" every hour only when every daylight hour was read; a gap is unknown.
    const reason = candidates.length < daylit ? "unknown" : candidates.some((candidate) => !candidate.wet) ? "cold" : "wet";
    return { status: "none", reason, candidates };
  }
  // Best score first; a tie goes to the sooner ride.
  const ranked = [...dry].sort((a, b) => a.score - b.score || a.departureMs - b.departureMs);
  const best = windowAround(ranked[0]!, dry, timeZone);
  const bestDay = dayKey(best.best.departureMs, timeZone);
  const runnerUp = ranked.find((candidate) => dayKey(candidate.departureMs, timeZone) !== bestDay);
  return {
    status: "ok",
    best,
    other: runnerUp === undefined ? null : windowAround(runnerUp, dry, timeZone),
    candidates,
  };
}

function hourWord(ms: number, timeZone: string | null, withDay: boolean): string {
  try {
    return new Intl.DateTimeFormat("en-US", { ...(withDay ? { weekday: "short" } : {}), hour: "numeric", hour12: true, ...(timeZone ? { timeZone } : {}) })
      .format(new Date(ms)).replace(/\s?(AM|PM)$/i, (suffix) => ` ${suffix.trim().toLowerCase()}`);
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

/**
 * "Sat 10 am – 1 pm", or "Sat 11 am" for a single hour; "today"/"tomorrow" when
 * they fit, and "now – 1 pm" for a window that has already opened.
 */
export function rideWindowWhen(window: Pick<RideWindow, "fromMs" | "toMs">, nowMs: number, timeZone: string | null): string {
  if (window.fromMs <= nowMs) return window.toMs <= nowMs ? "now" : `now – ${hourWord(window.toMs, timeZone, false)}`;
  const today = dayKey(nowMs, timeZone);
  const tomorrow = dayKey(nowMs + 24 * HOUR_MS, timeZone);
  const day = dayKey(window.fromMs, timeZone);
  const prefix = day === today ? "today " : day === tomorrow ? "tomorrow " : "";
  const start = hourWord(window.fromMs, timeZone, prefix === "");
  if (window.toMs === window.fromMs) return `${prefix}${start}`;
  const end = hourWord(window.toMs, timeZone, false);
  // "10 am – 1 pm", but "1 – 3 pm" when both are afternoon.
  const sameHalf = start.slice(-2) === end.slice(-2);
  return `${prefix}${sameHalf ? start.slice(0, -3) : start} – ${end}`;
}

/** "dry · feels 52°F at 45 mph · light wind · no low sun in your eyes". */
export function rideWindowWhy(candidate: RideCandidate, speedMph: number): string {
  const rain = candidate.rainPct <= 10 ? "dry" : `rain chance ${Math.round(candidate.rainPct)}%`;
  const temp = candidate.feelsF < 65 ? `feels ${candidate.feelsF}°F at ${speedMph} mph` : `up to ${candidate.warmestF}°F`;
  const wind = candidate.windMph <= 10 ? "light wind" : `wind up to ${Math.round(candidate.windMph)} mph`;
  const minutes = Math.round(candidate.glareSeconds / 60);
  const sun = minutes === 0 ? "no low sun in your eyes" : `low sun ahead ${minutes} min`;
  return [rain, temp, wind, sun].join(" · ");
}

/** The scored departure nearest `departureMs`, within half an hour; `null` for a dark or unscored hour. */
export function candidateNear(candidates: readonly RideCandidate[], departureMs: number): RideCandidate | null {
  let nearest: RideCandidate | null = null;
  for (const candidate of candidates) {
    const gap = Math.abs(candidate.departureMs - departureMs);
    if (gap <= HOUR_MS / 2 && (nearest === null || gap < Math.abs(nearest.departureMs - departureMs))) nearest = candidate;
  }
  return nearest;
}

/**
 * Whether the best window is worth a line the rider sees without a tap: the
 * planned departure is wet or freezing, or clearly worse than the best one.
 */
export function worthMovingFor(current: RideCandidate | null, best: RideCandidate): boolean {
  return current !== null && (current.wet || current.cold || current.score - best.score >= RIDE_WINDOW_WORTH_MOVING);
}

/** True when `departureMs` sits inside the window (to the hour). */
export function departureInWindow(window: Pick<RideWindow, "fromMs" | "toMs">, departureMs: number): boolean {
  return departureMs >= window.fromMs - HOUR_MS / 2 && departureMs <= window.toMs + HOUR_MS / 2;
}
