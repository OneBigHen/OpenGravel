/**
 * What a rider meets in the coming hour: the sky where they will be, when they
 * will be there, and how cold the road itself is. One or two short facts, the
 * worst first. Nothing here says a road is safe, and what nobody measured is
 * left out, never called dry or clear.
 */

import { formatDistance } from "@/application/planner/measurements";
import type { LineStretch } from "@/application/route-intelligence/line-check";
import { spokenDistance } from "@/application/free-ride/opportunity";
import { formatManeuverDistance } from "@/application/ride-session/ride-focus-view-model";
import type { WaterCrossings } from "@/application/water/crossings";
import type { RideItemId } from "@/application/ride-session/ride-shown";
import type { Coordinate } from "@/domain/ride/types";

export interface AheadPoint extends Coordinate { readonly inSeconds: number }

/** The sky at one of the asked places at its own time; `null` where the forecast has no number. */
export interface SkySample {
  readonly inSeconds: number;
  readonly tempF: number | null;
  /** Water falling in that quarter of an hour. */
  readonly rainMm: number | null;
  readonly snow: boolean;
  readonly thunder: boolean;
  readonly gustMph: number | null;
  /** Cloud thick enough to hide the sun, 0 to 100; absent from an older answer. */
  readonly cloudPct?: number | null;
}
/** The coldest road surface measured by a roadside station near the ride. */
export interface ColdRoad { readonly inSeconds: number; readonly tempF: number; readonly dry: boolean; readonly name: string }
/** `place`: where the Weather Service says it is; often the ridges and not the valley road below them. */
export interface SkyWarning { readonly inSeconds: number; readonly event: string; readonly place?: string }

export interface AheadReport {
  readonly askedAtMs: number;
  /** `null`: the forecast did not answer. */
  readonly sky: readonly SkySample[] | null;
  /** `null`: no station near, or none answered. */
  readonly road: ColdRoad | null;
  /** `null`: the Weather Service did not answer. */
  readonly warnings: readonly SkyWarning[] | null;
}

const isNumberOrNull = (value: unknown): boolean => value === null || (typeof value === "number" && Number.isFinite(value));
export function isAheadReport(value: unknown): value is AheadReport {
  const said = value as Partial<AheadReport> | null;
  return typeof said === "object" && said !== null && typeof said.askedAtMs === "number"
    && (said.sky === null || (Array.isArray(said.sky) && said.sky.every((sample) => typeof sample?.inSeconds === "number" && [sample.tempF, sample.rainMm, sample.gustMph].every(isNumberOrNull))))
    && (said.road === null || (typeof said.road?.tempF === "number" && typeof said.road.inSeconds === "number"))
    && (said.warnings === null || (Array.isArray(said.warnings) && said.warnings.every((warning) => typeof warning?.event === "string" && typeof warning.inSeconds === "number")));
}

export interface AheadFact {
  readonly kind: "warning" | "thunder" | "water" | "work" | "trouble" | "bends" | "rails" | "deck" | "ice" | "snow" | "rain" | "wind" | "dark" | "deer" | "fair";
  readonly text: string;
  readonly tone: "danger" | "warn" | "plain";
  /** Said aloud once; `null`: shown only. */
  readonly say: string | null;
  /** Which one of its kind, where each is news of its own. */
  readonly nth?: number;
}

/** Less rain than this in a quarter hour does not wet a road; any snow counts. */
const RAIN_MM = 0.2;
const wet = (sample: SkySample): boolean => sample.snow || (sample.rainMm ?? 0) >= RAIN_MM;
const GUST_MPH = 35;
/** Water freezes on it; a station's own thermometer is a degree or so out. */
export const COLD_ROAD_F = 33;
/** An answer older than this is about roads already ridden. */
export const AHEAD_KEEP_MS = 45 * 60_000;
const DARK_MINUTES = 60;

const minutesUntil = (inSeconds: number, report: AheadReport, nowMs: number): number => Math.max(0, Math.round((report.askedAtMs + inSeconds * 1000 - nowMs) / 60_000));
/** To five minutes: a forecast is not a clock. */
const when = (minutes: number): string => (minutes < 5 ? "now" : `in ${Math.round(minutes / 5) * 5} min`);
/** Where the rider already is, the fact needs no time. */
const later = (minutes: number): string => (minutes < 5 ? "" : ` ${when(minutes)}`);
const said = (minutes: number): string => (minutes < 5 ? "about now" : `in about ${Math.round(minutes / 5) * 5} minutes`);

export interface AheadContext {
  readonly nowMs: number;
  /** Today's sunset where the rider is, and when the ride ends; `null` when unknown. */
  readonly sunsetMs: number | null;
  readonly endsMs: number | null;
  /** Road work reported on this ride, and how far along it the rider is. */
  readonly work?: readonly LineStretch[] | undefined;
  /** Crashes, floods, ice and the like reported on it. */
  readonly trouble?: readonly LineStretch[] | undefined;
  /** The water crossings mapped on this ride. */
  readonly water?: WaterCrossings | null | undefined;
  readonly alongMeters?: number | null;
  /** What the rider switched off. The next thing takes its place on the line. */
  readonly hidden?: ReadonlySet<string>;
}

const GROUP: Readonly<Record<AheadFact["kind"], RideItemId>> = {
  warning: "storms", thunder: "storms", water: "hazards", work: "hazards", trouble: "hazards", bends: "hazards", rails: "hazards", deck: "hazards",
  ice: "weather", snow: "weather", rain: "weather", wind: "weather", dark: "weather", deer: "weather", fair: "weather",
};

const METERS_PER_MILE = 1609.344;
/** Time to slow down and look, and near enough to matter. */
const WORK_AHEAD_METERS = 2 * METERS_PER_MILE;
/** A single reported spot stays up until the rider is well past its sign. */
const WORK_PAST_METERS = 150;
const HERE_METERS = 150;

/** The next reported road work, or trouble on the road. What nobody reported is never called clear. */
function reportedFact(kind: "work" | "trouble", context: AheadContext): AheadFact | null {
  const { [kind]: reported, alongMeters } = context;
  const name = kind === "work" ? "Road work" : "Road trouble";
  if (reported === undefined || alongMeters == null) return null;
  const job = reported.find(({ toMeters }) => toMeters + WORK_PAST_METERS > alongMeters);
  if (job === undefined || job.fromMeters - alongMeters > WORK_AHEAD_METERS) return null;
  const [away, left] = [job.fromMeters - alongMeters, job.toMeters - alongMeters];
  const text = away > HERE_METERS ? `${name} in ${formatDistance(away)}` : left > METERS_PER_MILE / 2 ? `${name} for ${formatDistance(left)}` : `${name} here`;
  return { kind, tone: "warn", nth: job.fromMeters, text, say: `${name} reported ${away > HERE_METERS ? `in ${spokenDistance(away)}` : "here"}.` };
}

const WATER_AHEAD_METERS = METERS_PER_MILE;
/** Through it and out the other side. */
const WATER_PAST_METERS = 30;
/** Fords this close together are told as one run of them. */
const SAME_WATER_METERS = 800;

/** The next mapped water crossing: how deep it is nobody knows, so nothing here says it can be ridden. */
function waterFact({ water, alongMeters }: AheadContext): AheadFact | null {
  if (water == null || alongMeters == null) return null;
  const all = [...water.alongMeters].sort((a, b) => a - b);
  const next = all.findIndex((meters) => meters + WATER_PAST_METERS > alongMeters);
  if (next < 0 || all[next]! - alongMeters > WATER_AHEAD_METERS) return null;
  let [first, last] = [next, next];
  while (first > 0 && all[first]! - all[first - 1]! <= SAME_WATER_METERS) first -= 1;
  while (last + 1 < all.length && all[last + 1]! - all[last]! <= SAME_WATER_METERS) last += 1;
  const count = last - next + 1;
  const name = count === 1 ? "Water crossing" : `${count} water crossings`;
  const away = all[next]! - alongMeters;
  const near = formatManeuverDistance(Math.max(0, away)) === "now";
  const high = water.river?.level === "high" || water.river?.level === "very-high";
  return {
    kind: "water", tone: high ? "danger" : "warn", nth: all[first]!,
    text: `${name} ${near ? "here" : `in ${formatManeuverDistance(away)}`}${high ? ", rivers are high" : ""}`,
    say: `${name} ${near ? "here" : `in ${spokenDistance(away)}`}.${high ? " Rivers near this ride are high today." : ""}`,
  };
}

/** Time to slow and square up to it; sooner it would be forgotten. */
const GRIP_AHEAD_METERS = METERS_PER_MILE / 2;
const GRIP_PAST_METERS = 20;
/** A street with a tram in it crosses its rails again and again: one run of them is told once. */
const SAME_GRIP_METERS = 400;

/** The next rails at a sharp angle or bare steel deck, whichever is nearer. Wet, both are far slicker. */
function gripFact({ water, alongMeters }: AheadContext, wetNow: boolean): AheadFact | null {
  if (water?.grip === undefined || alongMeters == null) return null;
  const { rails, decks } = water.grip;
  const next = ([["rails", rails], ["deck", decks]] as const).flatMap(([kind, places]) => {
    const all = [...places].sort((a, b) => a - b);
    const at = all.findIndex((meters) => meters + GRIP_PAST_METERS > alongMeters);
    if (at < 0 || all[at]! - alongMeters > GRIP_AHEAD_METERS) return [];
    let first = at;
    while (first > 0 && all[first]! - all[first - 1]! <= SAME_GRIP_METERS) first -= 1;
    return [{ kind, away: all[at]! - alongMeters, nth: all[first]! }];
  }).sort((a, b) => a.away - b.away)[0];
  if (next === undefined) return null;
  const near = formatManeuverDistance(Math.max(0, next.away)) === "now";
  const [text, say] = next.kind === "rails" ? ["Angled tracks", "Railroad tracks cross at an angle"] : ["Steel bridge", "Steel bridge deck"];
  return {
    kind: next.kind, tone: "warn", nth: next.nth,
    text: `${text} ${near ? "here" : `in ${formatManeuverDistance(next.away)}`}${wetNow ? ", wet" : ""}`,
    say: `${say} ${near ? "here" : `in ${spokenDistance(next.away)}`}.${wetNow ? " It could be wet." : ""}`,
  };
}

/** Time to roll off before the first of them. */
const BENDS_AHEAD_METERS = METERS_PER_MILE / 2;

/** The next bends where motorcycles crashed again and again. What the reports say, and nothing about the rest of the road. */
function bendsFact({ water, alongMeters }: AheadContext, wetNow: boolean): AheadFact | null {
  if (water?.bends === undefined || alongMeters == null) return null;
  const spot = water.bends.spots.find(({ toMeters }) => toMeters > alongMeters);
  if (spot === undefined || spot.fromMeters - alongMeters > BENDS_AHEAD_METERS) return null;
  const away = spot.fromMeters - alongMeters;
  const near = formatManeuverDistance(Math.max(0, away)) === "now";
  return {
    kind: "bends", tone: "warn", nth: spot.fromMeters,
    text: `Crash bends ${near ? "here" : `in ${formatManeuverDistance(away)}`}${wetNow ? ", wet" : ""}`,
    say: `Take care on the bends ${near ? "here" : `in ${spokenDistance(away)}`}. ${spot.crashes} motorcycle crashes were reported there.${wetNow ? " It could be wet." : ""}`,
  };
}

/** Deer move at dusk, and most in the fall. */
function deerHour({ nowMs, sunsetMs }: AheadContext): boolean {
  const month = new Date(nowMs).getMonth();
  return month >= 9 && sunsetMs !== null && nowMs > sunsetMs - 30 * 60_000 && nowMs < sunsetMs + 90 * 60_000;
}

/** The quarter hours still to come of an answer that is not too old. The one being ridden counts; what is behind does not. */
function skyToCome(report: AheadReport | null, nowMs: number): readonly SkySample[] {
  if (report === null || nowMs - report.askedAtMs >= AHEAD_KEEP_MS) return [];
  return (report.sky ?? []).filter(({ inSeconds }) => report.askedAtMs + inSeconds * 1000 > nowMs - 8 * 60_000);
}

/** Rain or snow where the rider is, now. `false` also when nobody knows: it only colours the map's sky, and says nothing. */
export function isWetNow(report: AheadReport | null, nowMs: number): boolean {
  const now = skyToCome(report, nowMs)[0];
  return now !== undefined && wet(now) && report!.askedAtMs + now.inSeconds * 1000 < nowMs + 5 * 60_000;
}

/** More cloud than this, and a low sun is more likely hidden than not. */
const SUN_THROUGH_PCT = 45;
/** Whether the sun can be seen from the road at that time. Only a forecast that says so is a yes: no answer, or an old one, is not. */
export function sunShows(report: AheadReport | null, atMs: number, nowMs: number): boolean {
  if (report === null || nowMs - report.askedAtMs >= AHEAD_KEEP_MS) return false;
  const off = (sample: SkySample): number => Math.abs(report.askedAtMs + sample.inSeconds * 1000 - atMs);
  const nearest = [...report.sky ?? []].sort((a, b) => off(a) - off(b))[0];
  return nearest !== undefined && off(nearest) <= 15 * 60_000 && !wet(nearest) && nearest.cloudPct != null && nearest.cloudPct <= SUN_THROUGH_PCT;
}

/** The last answer about the sky, kept where the voice can ask it. */
export function createSkyMemory() {
  let last: AheadReport | null = null;
  return {
    keep(report: AheadReport): void { last = report; },
    sunShows: (atMs: number, nowMs: number): boolean => sunShows(last, atMs, nowMs),
  };
}

export function aheadFacts(report: AheadReport | null, context: AheadContext): readonly AheadFact[] {
  const { nowMs, sunsetMs, endsMs } = context;
  const wanted = ({ kind }: Pick<AheadFact, "kind">): boolean => context.hidden?.has(GROUP[kind]) !== true;
  const all: AheadFact[] = [];
  const facts = { get length() { return all.length; }, push: (...more: readonly AheadFact[]) => { all.push(...more.filter(wanted)); } };
  const fresh = report !== null && nowMs - report.askedAtMs < AHEAD_KEEP_MS ? report : null;
  const sky = skyToCome(report, nowMs);
  const wetNow = isWetNow(report, nowMs);
  const onRoad = [waterFact(context), bendsFact(context, wetNow), gripFact(context, wetNow), reportedFact("trouble", context), reportedFact("work", context)].filter((fact) => fact !== null);
  if (fresh !== null) {
    const at = (inSeconds: number): number => minutesUntil(inSeconds, fresh, nowMs);
    const warning = fresh.warnings?.[0];
    if (warning !== undefined) facts.push({ kind: "warning", tone: "danger", text: `${warning.event}${later(at(warning.inSeconds))}${warning.place === undefined ? "" : `: ${warning.place}`}`, say: `${warning.event} on your way${warning.place === undefined ? "" : ` for ${warning.place}`}, ${said(at(warning.inSeconds))}.` });
    const thunder = sky.find((sample) => sample.thunder);
    if (thunder !== undefined && warning === undefined) facts.push({ kind: "thunder", tone: "danger", text: `Thunderstorm ${when(at(thunder.inSeconds))}`, say: `Thunderstorm likely ${said(at(thunder.inSeconds))}.` });
    facts.push(...onRoad);
    const road = fresh.road;
    if (road !== null && road.tempF <= COLD_ROAD_F && !road.dry) {
      const degrees = Math.round(road.tempF);
      facts.push({ kind: "ice", tone: "warn", text: `Road ${degrees}°F${later(at(road.inSeconds))}, could be icy`, say: `The road ${at(road.inSeconds) < 5 ? "here" : "ahead"} measures ${degrees} degrees. It could be icy.` });
    }
    const first = sky.findIndex(wet);
    if (first >= 0 && (thunder === undefined || !wanted({ kind: "thunder" }))) {
      const { snow, inSeconds } = sky[first]!;
      const [kind, name] = snow ? ["snow", "Snow"] as const : ["rain", "Rain"] as const;
      const ends = sky.slice(first).find((sample) => sample.rainMm !== null && !wet(sample));
      facts.push(at(inSeconds) < 5 && first === 0
        ? { kind, tone: "warn", text: ends === undefined ? `${name} for the next hour` : `${name}, dry ${when(at(ends.inSeconds))}`, say: null }
        : { kind, tone: "warn", text: `${name} ${when(at(inSeconds))}`, say: `${name} ${said(at(inSeconds))}.` });
    }
    const gust = Math.max(-1, ...sky.map((sample) => sample.gustMph ?? -1));
    if (gust >= GUST_MPH) facts.push({ kind: "wind", tone: "warn", text: `Gusts to ${Math.round(gust)} mph`, say: `Wind gusts to ${Math.round(gust)} miles an hour.` });
  } else facts.push(...onRoad);
  if (deerHour(context)) facts.push({ kind: "deer", tone: "plain", text: "Deer hour", say: null });
  const darkIn = sunsetMs === null ? null : Math.round((sunsetMs - nowMs) / 60_000);
  if (darkIn !== null && darkIn > 0 && darkIn <= DARK_MINUTES && (endsMs === null || endsMs > sunsetMs!)) facts.push({ kind: "dark", tone: "plain", text: `Sunset ${when(darkIn)}`, say: null });
  const temps = sky.flatMap(({ tempF }) => (tempF === null ? [] : [tempF]));
  if (temps.length > 0 && facts.length < 2) {
    const degrees = `${Math.round(temps[0]!)}°F`;
    // Dry is said only when every quarter hour of it was answered.
    const dry = facts.length === 0 && sky.length > 3 && sky.every((sample) => sample.rainMm !== null && !wet(sample));
    facts.push({ kind: "fair", tone: "plain", text: dry ? `${degrees}, no rain for an hour` : degrees, say: null });
  }
  return all.slice(0, 2);
}

const STEP_SECONDS = 10 * 60;
const STEPS = 7;
/** Asked when the ride's own pace is unknown: 38 mph. */
const PACE_MPS = 17;

/** Where the rider is every ten minutes of the coming hour. Without a line, where they are now. */
export function pointsAhead({ here, line, along, alongMeters, remainingSeconds }: {
  readonly here: Coordinate;
  readonly line: readonly Coordinate[];
  /** How far into the ride each point of the line is. */
  readonly along: readonly number[];
  readonly alongMeters: number | null;
  readonly remainingSeconds: number | null;
}): readonly AheadPoint[] {
  const total = along.at(-1) ?? 0;
  const left = alongMeters === null ? 0 : total - alongMeters;
  const pace = remainingSeconds !== null && remainingSeconds > 60 && left > 500 ? left / remainingSeconds : PACE_MPS;
  return Array.from({ length: STEPS }, (_, step) => {
    const inSeconds = step * STEP_SECONDS;
    if (step === 0 || alongMeters === null || line.length < 2) return { ...here, inSeconds };
    const target = Math.min(total, alongMeters + pace * inSeconds);
    const index = along.findIndex((meters) => meters >= target);
    const { lon, lat } = line[index < 0 ? line.length - 1 : index]!;
    return { lon, lat, inSeconds };
  });
}
