/**
 * Ride out for the stars: overlooks a ride away whose sky is dark, for a night
 * the moon leaves dark, under a sky the forecast calls clear.
 *
 * The server sends the overlooks with their estimated darkness
 * (`application/sky/sky-glow.ts`) and the week's nights with their moon and
 * forecast; this turns them into rows ("Leave by 5:40 · full dark 6:21 pm"),
 * the first line ("Tonight: waning crescent, 9% lit…") and, when tonight is
 * cloudy or moonlit, the clearer, darker night this week a tap away.
 */

import { compassWord } from "@/application/discover/sunset-view";
import { THIN_MOON } from "@/application/sky/night-sky";
import { RIDE_WINDOW_ICE_AIR_F } from "@/application/weather/ride-window";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import { runClock, runDayPrefix, runLongWeekday, skyScore, type FoodRunPlace, type FoodRunRow, type SunOutlookPick, type SunsetSky } from "./food-runs";

export interface DarkFacts {
  /** The estimated sky brightness, magnitudes per square arcsecond (higher is darker). */
  readonly sqm: number;
  readonly words: string;
  /** Where most of what glow there is comes from. */
  readonly glowFrom?: { readonly name: string; readonly bearing: number };
}

export interface NightFacts {
  readonly nth: number;
  /** Full dark begins and ends (the sun 18° down). */
  readonly duskUtc: string;
  readonly dawnUtc: string;
  /** The longest stretch the moon leaves dark; `null` when a bright moon is up all night. */
  readonly darkFromUtc: string | null;
  readonly darkToUtc: string | null;
  readonly moon: { readonly name: string; readonly percent: number };
  readonly moonRiseUtc: string | null;
  readonly moonSetUtc: string | null;
  /** The forecast sky when the dark begins, when the forecast reaches it. */
  readonly sky?: SunsetSky;
}

const METERS_PER_MILE = 1609.344;
export const DARK_MIN_MILES = 8;
export const DARK_MAX_MILES = 60;
/** Overlooks sit up back roads: about 1.4× the crow-flies miles at 35 mph, as for a sunset. */
const ROAD_FACTOR = 1.4;
const MPH = 35;
/** Getting there with less than this much dark left is not worth the ride. */
const MIN_DARK_LEFT_MS = 45 * 60_000;
/** A night worth planning for: this much moonless dark at least. */
const GOOD_DARK_MS = 2 * 3_600_000;
const MAX_ROWS = 8;

function clockAt(ms: number, timeZone: string | undefined): string {
  return runClock(new Date(ms).toISOString(), timeZone) ?? "";
}

/** "Tonight", "Tomorrow night", "Friday night": the night that starts at `duskMs`. */
export function nightName(duskMs: number, nowMs: number, timeZone: string | undefined): string {
  // A night already under way (after midnight) is still tonight.
  if (duskMs <= nowMs) return "Tonight";
  const day = runDayPrefix(duskMs, nowMs, timeZone);
  return day === "" ? "Tonight" : day === "Tomorrow: " ? "Tomorrow night" : `${runLongWeekday(duskMs, timeZone)} night`;
}

/** The overlooks for one night, darkest first among those the rider can reach in the dark. */
export function rankDarkSky(candidates: readonly FoodRunPlace[], night: NightFacts | undefined, at: Coordinate, nowMs: number, timeZone?: string): FoodRunRow[] {
  const darkFrom = night?.darkFromUtc ? Date.parse(night.darkFromUtc) : Number.NaN;
  const darkTo = night?.darkToUtc ? Date.parse(night.darkToUtc) : Number.NaN;
  const dusk = night ? Date.parse(night.duskUtc) : Number.NaN;
  const rows = candidates.flatMap((candidate) => {
    const dark = candidate.dark;
    if (dark === undefined) return [];
    const mile = haversine(at, candidate.place.coordinate) / METERS_PER_MILE;
    if (mile < DARK_MIN_MILES || mile > DARK_MAX_MILES) return [];
    const rideMs = (mile * ROAD_FACTOR / MPH) * 3_600_000;
    let open: boolean | undefined;
    let hours: string;
    let timing: { readonly leaveAtMs: number; readonly arriveByMs: number } | null = null;
    if (night === undefined) {
      open = undefined; hours = "Night times unknown";
    } else if (!Number.isFinite(darkFrom) || !Number.isFinite(darkTo)) {
      open = false; hours = "A bright moon is up all night";
    } else if (nowMs + rideMs > darkTo - MIN_DARK_LEFT_MS) {
      open = false; hours = "The dark is over before you get there";
    } else {
      open = true;
      const what = darkFrom === dusk ? "full dark" : "moon down";
      const leaveBy = Math.floor((darkFrom - rideMs) / 60_000) * 60_000;
      if (leaveBy <= nowMs) {
        hours = `Go now · dark till ${clockAt(darkTo, timeZone)}`;
      } else {
        // The night by its name, even when its dark starts past midnight: tonight's moonset at 12:10 am is still tonight.
        const name = nightName(dusk, nowMs, timeZone);
        const day = name === "Tonight" ? "" : `${name}: `;
        const darkClock = clockAt(darkFrom, timeZone);
        // "4:32 · full dark 6:21 pm": the half of day is said once.
        const leaveClock = clockAt(leaveBy, timeZone);
        const leaveTime = leaveClock.includes(":") ? leaveClock : leaveClock.replace(/ (am|pm)$/, ":00 $1");
        const leave = leaveTime.slice(-2) === darkClock.slice(-2) ? leaveTime.slice(0, -3) : leaveTime;
        hours = `${day}${day ? "leave" : "Leave"} by ${leave} · ${what} ${darkClock}`;
        timing = { leaveAtMs: leaveBy, arriveByMs: Math.floor(darkFrom / 60_000) * 60_000 };
      }
    }
    const glow = dark.glowFrom ? ` · a glow low to the ${compassWord(dark.glowFrom.bearing)}, from ${dark.glowFrom.name}` : "";
    const rank = (open === true ? 0 : open === undefined ? 1 : 2) * 1000 - dark.sqm * 10 + mile / 10;
    const row: FoodRunRow & { readonly rank: number } = {
      // Another night's ride arrives when it is planned to, not a ride's length from now.
      place: candidate.place, mile, extra: null, arrival: timing?.arriveByMs ?? nowMs + rideMs, open, hours, rank,
      reason: "The darkest sky a ride away",
      note: `${dark.words}${glow}`,
      ...(timing ?? {}),
    };
    return [row];
  });
  return rows.sort((a, b) => a.rank - b.rank).slice(0, MAX_ROWS).map(({ rank, ...row }) => { void rank; return row; });
}

/** The first line: the night's moon, its dark, and the sky then. `null` with no night to speak of. */
export function darkSkyLeadLine(night: NightFacts | undefined, nowMs: number, timeZone?: string): string | null {
  if (night === undefined) return null;
  const name = nightName(Date.parse(night.duskUtc), nowMs, timeZone);
  const { moon } = night;
  const lit = `${moon.name}, ${moon.percent}% lit`;
  const dusk = Date.parse(night.duskUtc), dawn = Date.parse(night.dawnUtc);
  const from = night.darkFromUtc ? Date.parse(night.darkFromUtc) : null;
  const to = night.darkToUtc ? Date.parse(night.darkToUtc) : null;
  let moonLine: string;
  if (moon.percent < THIN_MOON * 100) {
    moonLine = `${name}: ${lit}, too thin to dim the stars. Full dark ${clockAt(dusk, timeZone)}–${clockAt(dawn, timeZone)}.`;
  } else if (from === null || to === null) {
    moonLine = `${name}: ${lit}, up all night. Only the brightest stars will show.`;
  } else if (from > dusk) {
    moonLine = `${name}: ${lit} till it sets at ${clockAt(from, timeZone)}, then dark till ${clockAt(to, timeZone)}.`;
  } else if (to < dawn) {
    moonLine = `${name}: full dark ${clockAt(from, timeZone)} till the ${moon.name} rises at ${clockAt(to, timeZone)}.`;
  } else {
    moonLine = `${name}: the ${moon.name} stays down. Full dark ${clockAt(dusk, timeZone)}–${clockAt(dawn, timeZone)}.`;
  }
  const sky = night.sky;
  const skyLine = sky === undefined || sky.forecast.trim() === "" ? ""
    : ` Sky then: ${sky.forecast}${typeof sky.temperatureF === "number" ? `, ${Math.round(sky.temperatureF)}°F` : ""}.${skyScore(sky) >= 2 ? " Clouds may hide the stars." : ""}`;
  return `${moonLine}${skyLine} Darkness is estimated from nearby towns.`;
}

function darkMs(night: NightFacts): number {
  return night.darkFromUtc && night.darkToUtc ? Date.parse(night.darkToUtc) - Date.parse(night.darkFromUtc) : 0;
}

/** A night good for stars: two hours of moonless dark under a clear or mostly clear sky. */
function starry(night: NightFacts): boolean {
  return darkMs(night) >= GOOD_DARK_MS && night.sky !== undefined && skyScore(night.sky) <= 1 && (night.sky.precipChance ?? 0) < 30;
}

/**
 * When the planned night is moonlit, short on dark or cloudy, the soonest
 * clear, dark night this week, above freezing (a night ride on ice is no
 * ride): "Friday night looks better: new moon, Clear, 41°F." `null` when the
 * planned night is good, or its sky is unknown.
 */
export function darkOutlookPick(nights: readonly NightFacts[] | undefined, plannedNth: number, nowMs: number, timeZone?: string): SunOutlookPick | null {
  const planned = nights?.find((night) => night.nth === plannedNth);
  if (nights === undefined || planned === undefined) return null;
  const poor = darkMs(planned) < GOOD_DARK_MS || (planned.sky !== undefined && skyScore(planned.sky) >= 2);
  if (!poor) return null;
  const others = nights.filter((night) => night.nth !== plannedNth && starry(night));
  const better = others.find((night) => typeof night.sky?.temperatureF === "number" && night.sky.temperatureF > RIDE_WINDOW_ICE_AIR_F);
  if (better === undefined) {
    if (others.some((night) => typeof night.sky?.temperatureF === "number" && night.sky.temperatureF <= RIDE_WINDOW_ICE_AIR_F)) {
      return { text: "The clear, dark nights this week are below freezing.", label: null, nth: null };
    }
    if (others.length > 0) return null;
    return nights.filter((night) => night.sky !== undefined).length >= 3 ? { text: "No clear, dark night in the forecast this week.", label: null, nth: null } : null;
  }
  const when = nightName(Date.parse(better.duskUtc), nowMs, timeZone);
  const sky = better.sky!;
  const warmth = typeof sky.temperatureF === "number" ? `, ${Math.round(sky.temperatureF)}°F` : "";
  return { text: `${when} looks better: ${better.moon.name}, ${sky.forecast}${warmth}.`, label: `Plan for ${when.toLowerCase()}`, nth: better.nth };
}
