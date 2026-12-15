/**
 * Will the dirt be greasy? The forecast says what falls on the ride; a gravel
 * rider also needs what already fell on the dirt. Pennsylvania clay and shale
 * stay slick for a day or more after a soaking, and nothing else in the app (or
 * a rival app) says so for the dirt miles of this route.
 *
 * Pure: the caller supplies, for a few points on the route's unpaved stretches,
 * the rain measured there over the last 48 hours and how long ago it last
 * rained. Rules that keep it honest:
 *
 * - **Unknown is never dry.** "Dirt should be dry" needs a reading at every
 *   point. Missing readings say so; they never lower the verdict.
 * - **The wettest dirt decides.** One soaked stretch is the one that drops a bike.
 * - **Words, not a model.** The thresholds are rider rules of thumb (a quarter
 *   inch softens the top, three quarters turns clay to grease, rain in the last
 *   few hours leaves standing water), stated in the line so a rider can judge.
 * - **It advises; it never changes the route.** Picking a paved style is the
 *   rider's call.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Less unpaved than this and the route has no dirt worth a line. */
export const DIRT_AFTER_RAIN_MIN_MILES = 0.5;
/** A soaking: clay and shale turn to grease. */
export const GREASY_INCHES = 0.75;
/** Enough to soften the top and leave puddles. */
export const SOFT_INCHES = 0.3;
/** Rain this recent leaves the surface wet whatever the total. */
export const FRESH_RAIN_HOURS = 6;
/** Below this a "last rain" is a trace, not rain. */
export const TRACE_INCHES = 0.02;

/** Rain at one point on the route's dirt; `null` fields were not measured. */
export interface DirtRainReading {
  /** Inches over the last 48 hours. */
  readonly inches48h: number | null;
  /** Hours since the last hour with measurable rain; `null` when none fell in 48 h or unknown. */
  readonly hoursSinceRain: number | null;
}

export type DirtCondition = "greasy" | "soft" | "damp" | "dry" | "unknown";

export interface DirtAfterRain {
  readonly condition: DirtCondition;
  /** The headline, e.g. "Dirt likely greasy". */
  readonly verdict: string;
  /** The evidence, e.g. "0.8 in of rain in the last 48 h on 9.4 mi of unpaved road". */
  readonly detail: string;
  /** Some points had no reading. */
  readonly partial: boolean;
  /** The wettest measured point, in inches; `null` when nothing was measured. */
  readonly wettestInches: number | null;
}

function inches(value: number): string {
  return value < 0.05 ? "under 0.1 in" : `${value.toFixed(1)} in`;
}

function miles(value: number): string {
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} mi`;
}

function hoursAgo(hours: number): string {
  if (hours <= 0) return "rain within the hour";
  if (hours < 1.5) return "rain an hour ago";
  return `rain ${Math.round(hours)} h ago`;
}

/** The dirt line for a route, or `null` when the route has no dirt worth one. */
export function dirtAfterRain(
  readings: readonly DirtRainReading[],
  unpavedMiles: number | null,
): DirtAfterRain | null {
  if (unpavedMiles === null || !Number.isFinite(unpavedMiles) || unpavedMiles < DIRT_AFTER_RAIN_MIN_MILES) return null;
  const on = `on ${miles(unpavedMiles)} of unpaved road`;
  const known = readings.filter((reading): reading is DirtRainReading & { readonly inches48h: number } =>
    reading.inches48h !== null && Number.isFinite(reading.inches48h) && reading.inches48h >= 0);
  if (known.length === 0) {
    return { condition: "unknown", verdict: "Dirt condition unknown", detail: `No recent rain reading ${on}`, partial: true, wettestInches: null };
  }
  const partial = known.length < readings.length;
  const wettest = Math.max(...known.map((reading) => reading.inches48h));
  const freshest = known
    .filter((reading) => reading.inches48h >= TRACE_INCHES && reading.hoursSinceRain !== null)
    .reduce<number | null>((soonest, reading) => soonest === null ? reading.hoursSinceRain : Math.min(soonest, reading.hoursSinceRain!), null);
  const fresh = freshest !== null && freshest <= FRESH_RAIN_HOURS;
  const fell = `${inches(wettest)} of rain in the last 48 h ${on}`;
  const when = freshest === null ? "" : ` · ${hoursAgo(freshest)}`;
  const note = partial ? " · some dirt unmeasured" : "";

  if (wettest >= GREASY_INCHES) {
    return { condition: "greasy", verdict: "Dirt likely greasy", detail: `${fell}${when}${note}`, partial, wettestInches: wettest };
  }
  if (wettest >= SOFT_INCHES) {
    return { condition: "soft", verdict: "Dirt may be soft in spots", detail: `${fell}${when}${note}`, partial, wettestInches: wettest };
  }
  if (fresh) {
    return { condition: "damp", verdict: "Dirt damp from fresh rain", detail: `${fell}${when}${note}`, partial, wettestInches: wettest };
  }
  if (partial) {
    // Dry where measured is not dry everywhere.
    return { condition: "unknown", verdict: "Dirt mostly dry where measured", detail: `${fell}${note}`, partial, wettestInches: wettest };
  }
  return { condition: "dry", verdict: "Dirt should be dry", detail: fell, partial, wettestInches: wettest };
}

/** One stretch of the route's surface, as shares of the line (`from`, `to` in `0..1`). */
export interface DirtRunShare {
  readonly kind: string;
  readonly from: number;
  readonly to: number;
}

/** At most this many places are asked about; the longest stretches win. */
export const DIRT_RAIN_MAX_POINTS = 6;

const UNPAVED = new Set(["gravel", "dirt"]);

/** Miles of gravel and dirt on a route of `distanceMeters`, or `null` when the route carries no runs. */
export function unpavedMilesOf(runs: readonly DirtRunShare[] | null | undefined, distanceMeters: number): number | null {
  if (runs === null || runs === undefined || runs.length === 0 || !(distanceMeters > 0)) return null;
  const share = runs.filter((run) => UNPAVED.has(run.kind)).reduce((sum, run) => sum + Math.max(0, run.to - run.from), 0);
  return (share * distanceMeters) / 1609.344;
}

function pointAt(line: readonly Coordinate[], fraction: number): Coordinate | null {
  const steps = line.slice(1).map((to, index) => haversine(line[index]!, to));
  const total = steps.reduce((sum, step) => sum + step, 0);
  if (!(total > 0)) return line[0] ?? null;
  const target = Math.min(1, Math.max(0, fraction)) * total;
  let walked = 0;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    if (walked + step >= target && step > 0) {
      const from = line[index]!, to = line[index + 1]!, t = (target - walked) / step;
      return { lon: from.lon + (to.lon - from.lon) * t, lat: from.lat + (to.lat - from.lat) * t };
    }
    walked += step;
  }
  return line.at(-1) ?? null;
}

/**
 * The middle of each unpaved stretch, longest first, at most
 * {@link DIRT_RAIN_MAX_POINTS}, in travel order: where the rain that matters fell.
 */
export function dirtRainPoints(
  line: readonly Coordinate[],
  runs: readonly DirtRunShare[] | null | undefined,
  max = DIRT_RAIN_MAX_POINTS,
): readonly Coordinate[] {
  if (runs === null || runs === undefined || line.length < 2) return [];
  return runs
    .filter((run) => UNPAVED.has(run.kind) && run.to > run.from)
    .sort((left, right) => (right.to - right.from) - (left.to - left.from))
    .slice(0, max)
    .sort((left, right) => left.from - right.from)
    .flatMap((run) => {
      const point = pointAt(line, (run.from + run.to) / 2);
      return point === null ? [] : [point];
    });
}
