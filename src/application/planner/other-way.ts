/**
 * "Ride it the other way": the same loop, ridden round the other way.
 *
 * Which way round decides where the rider is when the rain comes through and
 * whether the evening sun is in their eyes. The two ways are compared only on
 * readings both of them have, at the times each would pass; a forecast is never
 * turned into a promise.
 */

import { skyHidesSun, type SunGlare } from "@/application/weather/sun-glare";
import type { RouteWeatherSample } from "@/application/weather/route-weather";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import { createLineIndex, cumulativeMeters, sampleLine } from "@/domain/sketch/snap";

export interface WayOutlook {
  /** The sky along it, or `null` when no forecast could be read. */
  readonly samples: readonly Pick<RouteWeatherSample, "eta" | "tempF" | "rainChancePct" | "shortForecast">[] | null;
  readonly glare: SunGlare | null;
}

export interface WayVerdict {
  readonly kind: "better" | "worse" | "mixed" | "same" | "unknown";
  readonly title: string;
  /** Both ways' own numbers, or `null` when there is nothing to put beside each other. */
  readonly detail: string | null;
}

/** Forecasts come in steps of a few percent; less than this is the same forecast. */
const RAIN_POINTS = 15;
/** Less low sun than this is not worth turning a ride round for. */
const SUN_SECONDS = 5 * 60;
/** From here on it is worth asking how the other way looks without being told to. */
const WET_ENOUGH = 30;

const STORMS = /thunder|t-storm/i;
const ICE = /snow|sleet|freezing|\b(?:ice|icy)\b/i;

function rainPeak({ samples }: WayOutlook): number | null {
  if (samples === null || samples.length === 0 || samples.some(({ rainChancePct }) => rainChancePct === null)) return null;
  return Math.round(Math.max(...samples.map(({ rainChancePct }) => rainChancePct!)));
}

const forecasts = ({ samples }: WayOutlook, sky: RegExp): boolean => samples?.some(({ shortForecast }) => sky.test(shortForecast ?? "")) === true;

/** Low sun ahead, counted only where the forecast does not hide it. */
function lowSunSeconds({ samples, glare }: WayOutlook): number {
  if (glare === null) return 0;
  const timed = (samples ?? []).filter(({ eta }) => eta !== null);
  return glare.ahead.reduce((sum, stretch) => {
    const nearest = timed.reduce<(typeof timed)[number] | null>((best, each) => (best === null
      || Math.abs(Date.parse(each.eta!) - stretch.startMs) < Math.abs(Date.parse(best.eta!) - stretch.startMs) ? each : best), null);
    return skyHidesSun(nearest?.shortForecast) ? sum : sum + (stretch.endMs - stretch.startMs) / 1000;
  }, 0);
}

/** This way has something the other way might spare the rider. */
export function worthTurning(here: WayOutlook): boolean {
  return (rainPeak(here) ?? 0) >= WET_ENOUGH || forecasts(here, STORMS) || lowSunSeconds(here) >= SUN_SECONDS;
}

/** How `there`, the other way round, compares with `here`, the ride as it stands. */
export function compareWays(here: WayOutlook, there: WayOutlook): WayVerdict {
  const good: string[] = [];
  const bad: string[] = [];
  const facts: string[] = [];
  const [rain, otherRain] = [rainPeak(here), rainPeak(there)];
  const skies = rain !== null && otherRain !== null;
  if (skies) {
    for (const [sky, words] of [[STORMS, "storm risk"], [ICE, "ice risk"]] as const) {
      if (forecasts(here, sky) !== forecasts(there, sky)) (forecasts(here, sky) ? good : bad).push(words);
    }
    if (Math.abs(rain - otherRain) >= RAIN_POINTS) (otherRain < rain ? good : bad).push("rain");
    facts.push(rain === otherRain ? `Rain up to ${rain}% either way` : `Rain up to ${otherRain}%, not ${rain}%`);
  }
  // One way's clouds say nothing about the other's: without both skies, the sun is compared as if neither had any.
  const [sun, otherSun] = skies ? [lowSunSeconds(here), lowSunSeconds(there)] : [lowSunSeconds({ ...here, samples: null }), lowSunSeconds({ ...there, samples: null })];
  if (Math.abs(sun - otherSun) >= SUN_SECONDS) {
    (otherSun < sun ? good : bad).push("low sun");
    const [now, then] = [minutes(sun), minutes(otherSun)];
    facts.push(then === 0 ? `No low sun in your eyes, not ${now} min of it` : `${then} min of low sun in your eyes, ${now === 0 ? "none" : `${now} min`} this way`);
  }
  const detail = facts.length === 0 ? null : facts.join(" · ");
  if (good.length > 0 && bad.length > 0) return { kind: "mixed", title: `Less ${list(good)} the other way, but more ${list(bad)}`, detail };
  if (good.length > 0) return { kind: "better", title: `Less ${list(good)} the other way`, detail };
  if (bad.length > 0) return { kind: "worse", title: `More ${list(bad)} the other way`, detail };
  return skies ? { kind: "same", title: "Much the same sky either way", detail } : { kind: "unknown", title: "No forecast to compare the two ways", detail: null };
}

const list = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
const minutes = (seconds: number): number => Math.round(seconds / 60);

/** What turning round costs or saves in time, once it is more than a rider would notice. */
export function timeAgainst(seconds: number, before: number): string | null {
  const minutes = Math.round((seconds - before) / 60);
  return Math.abs(minutes) < 5 ? null : `${Math.abs(minutes)} min ${minutes > 0 ? "longer" : "shorter"}`;
}

/** Its stops in the other order, and no say in which way it sets off: the ride as it stands decides that. */
export function turnedRound(intent: RideIntent): RideIntent {
  return { ...intent, stops: [...intent.stops].reverse(), loopHeading: "any" };
}

/** One-way streets and turns that are not allowed change a little of a ride turned round; past this it is another ride. */
const SAME_ROADS_SHARE = 0.9;
const SAME_LENGTH_SHARE = 0.12;
const SAME_ROAD_METERS = 80;
const PLACES = 60;
const STEP_METERS = 40;
/** A way round a one-way street moves the rest of the ride along by a little. */
const DRIFT_SHARE = 0.08;

/**
 * `ride` is at the places of `line` when `line` is: the same roads, and the
 * same way along them. Told by how far round each place is, because a loop is
 * at its start twice.
 */
export function goesAlong(ride: readonly Coordinate[], line: readonly Coordinate[], share = SAME_ROADS_SHARE): boolean {
  if (ride.length < 2 || line.length < 2) return false;
  const [length, wanted] = [ride, line].map((each) => cumulativeMeters(each).at(-1) ?? 0) as [number, number];
  if (Math.abs(length - wanted) > wanted * SAME_LENGTH_SHARE) return false;
  const stepsOf = (each: readonly Coordinate[], most: number): Coordinate[] => sampleLine(each, Math.max(1, (cumulativeMeters(each).at(-1) ?? 0) / most));
  const places = stepsOf(line, PLACES);
  const steps = stepsOf(ride, Math.max(PLACES, Math.ceil(length / STEP_METERS)));
  const drift = Math.ceil(steps.length * DRIFT_SHARE);
  const met = places.filter((place, at) => {
    const here = Math.round((at / Math.max(1, places.length - 1)) * (steps.length - 1));
    return steps.slice(Math.max(0, here - drift), here + drift + 1).some((step) => haversine(step, place) <= SAME_ROAD_METERS);
  });
  return met.length >= places.length * share;
}

/** `line` runs over the roads of `ride` the other way: as it was before the ride was turned round. */
export function runsAgainst(line: readonly Coordinate[], ride: readonly Coordinate[]): boolean {
  if (line.length < 2 || ride.length < 2) return false;
  const index = createLineIndex(ride);
  const met = sampleLine(line, Math.max(1, (cumulativeMeters(line).at(-1) ?? 0) / PLACES)).map((place) => index.nearest(place)).filter(({ distanceMeters }) => distanceMeters <= SAME_ROAD_METERS);
  const steps = met.slice(1).map(({ alongMeters }, at) => alongMeters - met[at]!.alongMeters);
  return steps.filter((step) => step < 0).length > steps.filter((step) => step > 0).length;
}

/** A loop with a line of the planner's own. Someone's own track, a drawing or a road kept in one direction goes the way it goes. */
export function canTurnRound(intent: RideIntent): boolean {
  return intent.shape === "loop" && intent.sketch === null && intent.breadcrumb == null && intent.shaping.length === 0 && intent.roadSpans.length === 0;
}
