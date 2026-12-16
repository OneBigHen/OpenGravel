/**
 * The night sky for a dark-sky ride: when full dark comes and goes (the sun
 * 18° down), where the moon is and how much of it is lit, and the stretch of
 * the night the moon leaves dark.
 *
 * The moon is the standard low-precision series (Meeus, "Astronomical
 * Algorithms", ch. 47, reduced to its largest terms): good to a fraction of a
 * degree, a few minutes on a moonrise, which is all a ride needs. The sun is
 * the app's own NOAA position (`solarPositionAt`). Pure: no clock is read.
 */

import { solarPositionAt } from "@/application/map/solar-position";
import type { Coordinate } from "@/domain/ride/types";

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const J1970 = 2_440_587.5;
const J2000 = 2_451_545;
/** The obliquity of the ecliptic. */
const OBLIQUITY = 23.4397 * RAD;
/** Where the sun's centre is at the end of astronomical twilight: full dark. */
export const FULL_DARK_ALTITUDE = -18;
/**
 * The moon's centre, computed from the earth's centre, is this high when its
 * top edge clears a level horizon: parallax lowers it about 0.95°, refraction
 * and its own half-width raise it about 0.83°.
 */
const MOONRISE_ALTITUDE = 0.125;
/** A moon this thin (lit share) hardly dims the stars. */
export const THIN_MOON = 0.15;
const STEP_MS = 5 * 60_000;

function daysSinceJ2000(ms: number): number {
  return ms / DAY_MS + J1970 - J2000;
}

function rightAscension(longitude: number, latitude: number): number {
  return Math.atan2(Math.sin(longitude) * Math.cos(OBLIQUITY) - Math.tan(latitude) * Math.sin(OBLIQUITY), Math.cos(longitude));
}

function declination(longitude: number, latitude: number): number {
  return Math.asin(Math.sin(latitude) * Math.cos(OBLIQUITY) + Math.cos(latitude) * Math.sin(OBLIQUITY) * Math.sin(longitude));
}

function sunCoordinates(days: number) {
  const anomaly = RAD * (357.5291 + 0.98560028 * days);
  const centre = RAD * (1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly));
  const longitude = anomaly + centre + RAD * 102.9372 + Math.PI;
  return { ra: rightAscension(longitude, 0), dec: declination(longitude, 0) };
}

function moonCoordinates(days: number) {
  const meanLongitude = RAD * (218.316 + 13.176396 * days);
  const anomaly = RAD * (134.963 + 13.064993 * days);
  const node = RAD * (93.272 + 13.22935 * days);
  const longitude = meanLongitude + RAD * 6.289 * Math.sin(anomaly);
  const latitude = RAD * 5.128 * Math.sin(node);
  return { ra: rightAscension(longitude, latitude), dec: declination(longitude, latitude), km: 385_001 - 20_905 * Math.cos(anomaly) };
}

/** The moon over `at` at `ms`: degrees above the horizon (from the earth's centre) and bearing from north. */
export function moonPosition(at: Coordinate, ms: number): { readonly altitude: number; readonly azimuth: number } {
  const days = daysSinceJ2000(ms);
  const moon = moonCoordinates(days);
  const phi = RAD * at.lat;
  const hour = RAD * (280.16 + 360.9856235 * days) + RAD * at.lon - moon.ra;
  const altitude = Math.asin(Math.sin(phi) * Math.sin(moon.dec) + Math.cos(phi) * Math.cos(moon.dec) * Math.cos(hour));
  const azimuth = Math.atan2(Math.sin(hour), Math.cos(hour) * Math.sin(phi) - Math.tan(moon.dec) * Math.cos(phi)) + Math.PI;
  return { altitude: altitude / RAD, azimuth: ((azimuth / RAD) % 360 + 360) % 360 };
}

export interface MoonLight {
  /** The share of the disc lit, 0 (new) to 1 (full). */
  readonly fraction: number;
  /** True from new moon to full. */
  readonly waxing: boolean;
  /** "new moon", "waxing crescent", "first quarter", "full moon" … */
  readonly name: string;
}

/** How much of the moon is lit at `ms`, and its phase in words. */
export function moonLight(ms: number): MoonLight {
  const days = daysSinceJ2000(ms);
  const sun = sunCoordinates(days);
  const moon = moonCoordinates(days);
  const sunKm = 149_598_000;
  const elongation = Math.acos(Math.sin(sun.dec) * Math.sin(moon.dec) + Math.cos(sun.dec) * Math.cos(moon.dec) * Math.cos(sun.ra - moon.ra));
  const incidence = Math.atan2(sunKm * Math.sin(elongation), moon.km - sunKm * Math.cos(elongation));
  const angle = Math.atan2(Math.cos(sun.dec) * Math.sin(sun.ra - moon.ra),
    Math.sin(sun.dec) * Math.cos(moon.dec) - Math.cos(sun.dec) * Math.sin(moon.dec) * Math.cos(sun.ra - moon.ra));
  const fraction = (1 + Math.cos(incidence)) / 2;
  const waxing = angle < 0;
  const name = fraction < 0.03 ? "new moon" : fraction > 0.97 ? "full moon"
    : fraction >= 0.4 && fraction <= 0.6 ? (waxing ? "first quarter" : "last quarter")
      : `${waxing ? "waxing" : "waning"} ${fraction < 0.4 ? "crescent" : "gibbous"}`;
  return { fraction, waxing, name };
}

export interface NightSky {
  /** Full dark begins: the sun 18° down. */
  readonly duskMs: number;
  /** Full dark ends. */
  readonly dawnMs: number;
  /** The moon that night, read at the middle of the dark. */
  readonly moon: MoonLight;
  /** When the moon comes up during the dark, if it does. */
  readonly moonRiseMs: number | null;
  /** When the moon goes down during the dark, if it does. */
  readonly moonSetMs: number | null;
  /**
   * The longest stretch of the dark the moon leaves alone (down, or too thin
   * to matter); `null` when a bright moon is up all night.
   */
  readonly dark: { readonly fromMs: number; readonly toMs: number } | null;
}

function sunAltitude(at: Coordinate, ms: number): number | null {
  return solarPositionAt(at, ms)?.altitude ?? null;
}

/**
 * The next night of full dark at `at` that begins after `fromMs`, with its
 * moon; `null` where the sun never gets 18° down (a short summer night far
 * north) within two days.
 */
export function nextNightSky(at: Coordinate, fromMs: number): NightSky | null {
  if (!Number.isFinite(fromMs) || !Number.isFinite(at.lat) || !Number.isFinite(at.lon)) return null;
  const end = fromMs + 2 * DAY_MS;
  let previous = sunAltitude(at, fromMs);
  if (previous === null) return null;
  let duskMs: number | null = null;
  for (let ms = fromMs + STEP_MS; ms <= end; ms += STEP_MS) {
    const altitude = sunAltitude(at, ms);
    if (altitude === null) return null;
    if (previous > FULL_DARK_ALTITUDE && altitude <= FULL_DARK_ALTITUDE) { duskMs = ms; break; }
    previous = altitude;
  }
  if (duskMs === null) return null;
  let dawnMs: number | null = null;
  for (let ms = duskMs + STEP_MS; ms <= duskMs + DAY_MS; ms += STEP_MS) {
    const altitude = sunAltitude(at, ms);
    if (altitude !== null && altitude > FULL_DARK_ALTITUDE) { dawnMs = ms; break; }
  }
  if (dawnMs === null) return null;
  const moon = moonLight((duskMs + dawnMs) / 2);
  const counts = moon.fraction >= THIN_MOON;
  let moonRiseMs: number | null = null, moonSetMs: number | null = null;
  let up = moonPosition(at, duskMs).altitude > MOONRISE_ALTITUDE;
  let runFrom: number | null = up && counts ? null : duskMs;
  let best: { fromMs: number; toMs: number } | null = null;
  const close = (toMs: number) => {
    if (runFrom !== null && toMs > runFrom && (best === null || toMs - runFrom > best.toMs - best.fromMs)) best = { fromMs: runFrom, toMs };
  };
  for (let ms = duskMs + STEP_MS; ms <= dawnMs; ms += STEP_MS) {
    const now = moonPosition(at, ms).altitude > MOONRISE_ALTITUDE;
    if (now !== up) {
      if (now) { moonRiseMs ??= ms; if (counts) { close(ms); runFrom = null; } }
      else { moonSetMs ??= ms; if (counts) runFrom = ms; }
      up = now;
    }
  }
  close(dawnMs);
  return { duskMs, dawnMs, moon, moonRiseMs, moonSetMs, dark: best };
}

/** The next `count` nights of full dark after `fromMs`, soonest first. */
export function upcomingNights(at: Coordinate, fromMs: number, count: number): NightSky[] {
  const nights: NightSky[] = [];
  let from = fromMs;
  while (nights.length < count) {
    const night = nextNightSky(at, from);
    if (night === null) break;
    nights.push(night);
    from = night.dawnMs + 60_000;
  }
  return nights;
}
