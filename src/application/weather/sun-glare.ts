/**
 * "Low sun ahead": where a planned ride points straight into a low sun, and
 * when the rider gets there.
 *
 * A low sun dead ahead is the glare a visor cannot block: the road, a deer, a
 * car waiting to turn all disappear into it. The same sun low *behind* the
 * rider is the other half of the danger: oncoming drivers look straight into
 * it, and a motorcycle is the thing they fail to see. Both are geometry, not
 * weather: the road's heading at each stretch, the time the rider is there,
 * and NOAA's sun position (`solarPositionAt`) for that place and minute.
 *
 * Honest limits, kept on purpose:
 *
 * - **Clouds are not known here.** This says where the sun *would* be in the
 *   rider's eyes; an overcast day simply has none. Callers word it as "low sun",
 *   never as a promise of glare.
 * - **Terrain and trees are not known.** A ridge can hide a low sun; this never
 *   claims it will be visible, only that the road points at it.
 * - **Times come from the route's own duration**, spread evenly over its
 *   distance, the same rule the weather strip uses. A stretch is reported to
 *   the minute only when the caller gives a time zone.
 *
 * Pure: no clock, no provider.
 */

import { solarPositionAt } from "@/application/map/solar-position";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Above this the helmet's peak, the visor's tint or a sun visor shades it. */
export const GLARE_MAX_ALTITUDE_DEG = 20;
/** The sun must be up (geometric centre above the horizon) to be in anyone's eyes. */
export const GLARE_MIN_ALTITUDE_DEG = 0;
/** "Ahead" is the sun within this many degrees either side of the way the road heads. */
export const GLARE_HALF_ANGLE_DEG = 30;
/** Behind the rider, a slightly lower sun is what blinds oncoming drivers. */
export const BEHIND_MAX_ALTITUDE_DEG = 15;
/** Heading is measured over this much road, so a wiggle in a village does not flip it. */
export const GLARE_STEP_METERS = 200;
/** Two glare stretches closer than this are one for the rider. */
const MERGE_GAP_METERS = 400;
/** A stretch shorter than this in time is a glance, not a hazard worth a line. */
const MIN_STRETCH_SECONDS = 45;

export interface SunStretch {
  readonly fromMeters: number;
  readonly toMeters: number;
  /** Epoch milliseconds when the rider enters and leaves the stretch. */
  readonly startMs: number;
  readonly endMs: number;
  /** Index of the route vertex at the start of the stretch (for the road's name). */
  readonly vertexIndex: number;
  /** The lowest the sun sits over the stretch, in degrees. */
  readonly lowestAltitude: number;
}

export interface SunGlare {
  /** Stretches with a low sun ahead, in travel order. */
  readonly ahead: readonly SunStretch[];
  /** Stretches with a low sun behind (oncoming drivers face it), in travel order. */
  readonly behind: readonly SunStretch[];
  readonly aheadSeconds: number;
  readonly behindSeconds: number;
}

export interface SunGlareInput {
  readonly line: readonly Coordinate[];
  readonly departureMs: number;
  readonly durationSeconds: number;
}

function radians(value: number): number {
  return value * Math.PI / 180;
}

/** Initial great-circle bearing, degrees clockwise from north, 0–360. */
export function headingDegrees(from: Coordinate, to: Coordinate): number {
  const fromLat = radians(from.lat);
  const toLat = radians(to.lat);
  const deltaLon = radians(to.lon - from.lon);
  const y = Math.sin(deltaLon) * Math.cos(toLat);
  const x = Math.cos(fromLat) * Math.sin(toLat) - Math.sin(fromLat) * Math.cos(toLat) * Math.cos(deltaLon);
  return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
}

/** Smallest angle between two bearings, 0–180. */
export function angleBetween(first: number, second: number): number {
  const difference = Math.abs(((first - second) % 360 + 540) % 360 - 180);
  return difference;
}

interface Cursor {
  readonly line: readonly Coordinate[];
  readonly cumulative: readonly number[];
  index: number;
}

/** The point `meters` along the line; `cursor.index` only moves forward. */
function pointAt(cursor: Cursor, meters: number): { readonly coordinate: Coordinate; readonly vertexIndex: number } {
  const { line, cumulative } = cursor;
  while (cursor.index < line.length - 2 && cumulative[cursor.index + 1]! < meters) cursor.index += 1;
  const before = line[cursor.index]!;
  const after = line[cursor.index + 1] ?? before;
  const span = cumulative[cursor.index + 1]! - cumulative[cursor.index]!;
  const share = span <= 0 ? 0 : Math.min(1, Math.max(0, (meters - cumulative[cursor.index]!) / span));
  return {
    coordinate: { lon: before.lon + (after.lon - before.lon) * share, lat: before.lat + (after.lat - before.lat) * share },
    vertexIndex: cursor.index,
  };
}

interface Step {
  readonly fromMeters: number;
  readonly toMeters: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly vertexIndex: number;
  readonly altitude: number;
}

function stretches(steps: readonly Step[]): SunStretch[] {
  const merged: SunStretch[] = [];
  for (const step of steps) {
    const last = merged.at(-1);
    if (last !== undefined && step.fromMeters - last.toMeters <= MERGE_GAP_METERS) {
      merged[merged.length - 1] = {
        ...last,
        toMeters: step.toMeters,
        endMs: step.endMs,
        lowestAltitude: Math.min(last.lowestAltitude, step.altitude),
      };
      continue;
    }
    merged.push({
      fromMeters: step.fromMeters,
      toMeters: step.toMeters,
      startMs: step.startMs,
      endMs: step.endMs,
      vertexIndex: step.vertexIndex,
      lowestAltitude: step.altitude,
    });
  }
  return merged.filter((stretch) => (stretch.endMs - stretch.startMs) / 1000 >= MIN_STRETCH_SECONDS);
}

function seconds(list: readonly SunStretch[]): number {
  return list.reduce((sum, stretch) => sum + (stretch.endMs - stretch.startMs) / 1000, 0);
}

/**
 * Where the low sun sits ahead of, or behind, the rider along `line` when the
 * ride leaves at `departureMs` and takes `durationSeconds`. `null` when the
 * input cannot place a time on the road (no length, no duration, bad instant).
 */
export function sunGlareAlong(input: SunGlareInput): SunGlare | null {
  const { line, departureMs, durationSeconds } = input;
  if (line.length < 2 || !Number.isFinite(departureMs) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const cumulative: number[] = [0];
  for (let index = 1; index < line.length; index += 1) {
    cumulative.push(cumulative[index - 1]! + haversine(line[index - 1]!, line[index]!));
  }
  const total = cumulative.at(-1)!;
  if (!(total > 0)) return null;
  const metersPerMs = total / (durationSeconds * 1000);
  const cursor: Cursor = { line, cumulative, index: 0 };
  const ahead: Step[] = [];
  const behind: Step[] = [];
  let measured = false;
  for (let from = 0; from < total; from += GLARE_STEP_METERS) {
    const to = Math.min(total, from + GLARE_STEP_METERS);
    if (to - from < 20) break;
    const start = pointAt(cursor, from);
    const middle = pointAt({ ...cursor }, (from + to) / 2);
    const end = pointAt({ ...cursor }, to);
    const startMs = departureMs + from / metersPerMs;
    const endMs = departureMs + to / metersPerMs;
    const sun = solarPositionAt(middle.coordinate, (startMs + endMs) / 2);
    if (sun === null) continue;
    measured = true;
    if (sun.altitude <= GLARE_MIN_ALTITUDE_DEG) continue;
    const heading = headingDegrees(start.coordinate, end.coordinate);
    const step = { fromMeters: from, toMeters: to, startMs, endMs, vertexIndex: start.vertexIndex, altitude: sun.altitude };
    if (sun.altitude <= GLARE_MAX_ALTITUDE_DEG && angleBetween(sun.azimuth, heading) <= GLARE_HALF_ANGLE_DEG) ahead.push(step);
    else if (sun.altitude <= BEHIND_MAX_ALTITUDE_DEG && angleBetween(sun.azimuth, (heading + 180) % 360) <= GLARE_HALF_ANGLE_DEG) behind.push(step);
  }
  if (!measured) return null;
  const aheadStretches = stretches(ahead);
  const behindStretches = stretches(behind);
  return {
    ahead: aheadStretches,
    behind: behindStretches,
    aheadSeconds: seconds(aheadStretches),
    behindSeconds: seconds(behindStretches),
  };
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;

/** "west", "southwest": the way a rider says a heading. */
export function compassWord(bearing: number): (typeof COMPASS)[number] {
  return COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

export interface SunGlareWords {
  /** "Low sun in your eyes" / "Low sun behind you". */
  readonly title: string;
  /** "9 min from mile 31 (4:32 pm) on PA 183". */
  readonly detail: string;
  readonly kind: "ahead" | "behind";
  /** When the rider reaches the longest stretch, epoch ms, so a caller can ask the sky about it. */
  readonly atMs: number;
}

const METERS_PER_MILE = 1609.344;

/** Overcast, rain, snow or fog: a sky that hides a low sun. "Partly cloudy" and "mostly sunny" do not. */
export function skyHidesSun(shortForecast: string | null | undefined): boolean {
  if (!shortForecast) return false;
  if (/partly|mostly sunny|mostly clear|sunny|clear/i.test(shortForecast) && !/rain|showers|snow|drizzle|storm|fog/i.test(shortForecast)) return false;
  return /cloudy|overcast|rain|showers|drizzle|snow|sleet|fog|storm|thunder/i.test(shortForecast);
}

function minutesWord(totalSeconds: number): string {
  const minutes = Math.max(1, Math.round(totalSeconds / 60));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

function clock(ms: number, timeZone: string | null): string | null {
  if (timeZone === null) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone })
      .format(new Date(ms)).replace(/\s?(AM|PM)$/i, (suffix) => suffix.toLowerCase());
  } catch {
    return null;
  }
}

/** The sentence a low sun behind the rider adds: the danger is the oncoming driver's. */
export const SUN_BEHIND_NOTE = ". Drivers coming toward you look into it.";

/**
 * The words for the card. The longest stretch names the place and time; the
 * total says how much of the ride it is. `roadNameAt` maps a route vertex to
 * the road's name when instructions supplied one.
 */

export function sunGlareWords(
  glare: SunGlare | null,
  timeZone: string | null,
  roadNameAt: (vertexIndex: number) => string | null = () => null,
): SunGlareWords | null {
  if (glare === null) return null;
  const kind = glare.ahead.length > 0 ? "ahead" : glare.behind.length > 0 ? "behind" : null;
  if (kind === null) return null;
  const list = kind === "ahead" ? glare.ahead : glare.behind;
  const totalSeconds = kind === "ahead" ? glare.aheadSeconds : glare.behindSeconds;
  const longest = [...list].sort((a, b) => (b.endMs - b.startMs) - (a.endMs - a.startMs))[0]!;
  const mile = longest.fromMeters / METERS_PER_MILE;
  const where = mile < 0.5 ? "at the start" : `from mile ${Math.round(mile)}`;
  const at = clock(longest.startMs, timeZone);
  const road = roadNameAt(longest.vertexIndex);
  const parts = [
    list.length > 1 ? `${minutesWord(totalSeconds)} in all, the longest ${where}` : `${minutesWord(totalSeconds)} ${where}`,
    at === null ? "" : ` (${at})`,
    road === null ? "" : ` on ${road}`,
  ];
  const detail = parts.join("") + (kind === "behind" ? SUN_BEHIND_NOTE : "");
  return { title: kind === "ahead" ? "Low sun in your eyes" : "Low sun behind you", detail, kind, atMs: longest.startMs };
}
