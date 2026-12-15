/**
 * Sunset and sunrise overlooks for the "Ride out for… Sunset / Sunrise" runs.
 *
 * The overlooks are the viewpoints of the Discover OSM index
 * (`OGV_DISCOVER_OSM_PLACES`), each with its measured horizon from
 * `viewpoint-horizons.json` beside that index (built by
 * `scripts/build-viewpoint-horizons.ts`). A viewpoint with no measured horizon
 * is left out: whether it faces the sunset is unknown, never assumed.
 *
 * For a rider this answers the overlooks within reach whose view faces the
 * next sunset (or sunrise), each with its last (first) minute of sun over its
 * own skyline, and the forecast sky then where the rider is (one hourly
 * forecast, cached by the shared weather cache).
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { normalizedName } from "@/application/discover/dedupe";
import { dropToward, HORIZON_DIRECTIONS, mappedToward, nextSunriseMs, nextSunsetMs, sunriseViewAt, sunsetViewAt, type ViewpointHorizon } from "@/application/discover/sunset-view";
import type { FoodRunPlace, SunsetSky } from "@/application/places/food-runs";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { HourlyForecastSource } from "@/server/weather/forecast-source";

type Env = Readonly<Record<string, string | undefined>>;

export const HORIZONS_FILE = "viewpoint-horizons.json";
/** A little past the 40 mi a run means: the browser trims to road miles' worth. */
const REACH_METERS = 45 * 1609.344;
const TWIN_METERS = 500;
/** A bare name ("North Lookout", "View") says nothing on its own: it borrows the nearest named landmark this close. */
const LANDMARK_METERS = 1_200;
const GENERIC_NAME = /^(?:the\s+)?(?:scenic\s+)?(?:(?:north|south|east|west|northeast|northwest|southeast|southwest|upper|lower|main)\s+)?(?:view|viewpoint|vista|overlook|lookout|overlook point|observation (?:deck|tower|point|platform)|scenic (?:view|overlook|vista|area))s?$/i;
/** Landmarks that place an overlook for a rider (a park, a summit, a falls); art pieces, oddities and other overlooks do not. */
const LANDMARK_KINDS = new Set(["nature", "scenic", "recreation", "history", "museum", "architecture", "waterfall", "bridge", "ruins", "camping"]);
const NOT_A_LANDMARK = new Set(["viewpoint", "public-art", "quirky", "roadside"]);

/** "North Lookout" → "North Lookout, Hawk Mountain Sanctuary": a bare name with the nearest named landmark, when one is close. */
function placedName(name: string, at: Coordinate, landmarks: readonly { readonly name: string; readonly at: Coordinate }[]): string {
  if (!GENERIC_NAME.test(name)) return name;
  let best: { readonly name: string; readonly meters: number } | null = null;
  for (const landmark of landmarks) {
    const meters = haversine(at, landmark.at);
    if (meters <= LANDMARK_METERS && (best === null || meters < best.meters)) best = { name: landmark.name, meters };
  }
  return best === null ? name : `${name}, ${best.name}`;
}
const READY_TTL_MS = 10 * 60_000;
const MISSING_TTL_MS = 60_000;

export interface OverlookSpot {
  readonly id: string;
  readonly name: string;
  readonly at: Coordinate;
  readonly horizon: ViewpointHorizon;
}

export type OverlookSpots =
  | { readonly status: "ok"; readonly spots: readonly OverlookSpot[] }
  | { readonly status: "unavailable"; readonly reason: string };

function numbers(value: unknown): readonly number[] | null {
  return Array.isArray(value) && value.length === HORIZON_DIRECTIONS && value.every((item) => typeof item === "number" && Number.isFinite(item))
    ? (value as number[])
    : null;
}

/** Pure: the overlooks of a parsed OSM index that have a measured horizon. */
export function overlookSpotsFrom(index: unknown, horizons: unknown): OverlookSpot[] {
  const places = (index as { places?: unknown } | null)?.places;
  const measured = (horizons as { places?: unknown } | null)?.places;
  if (!Array.isArray(places) || typeof measured !== "object" || measured === null) return [];
  const spots: OverlookSpot[] = [];
  const sameName = new Map<string, OverlookSpot[]>();
  let landmarks: { readonly name: string; readonly at: Coordinate }[] | null = null;
  const landmarksOnce = () => landmarks ??= (places as readonly { name?: unknown; c?: unknown; at?: unknown }[]).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || typeof entry.name !== "string" || entry.name.trim() === "" || !Array.isArray(entry.c) || !Array.isArray(entry.at)) return [];
    const kinds = entry.c.map(String);
    if (kinds.some((category) => NOT_A_LANDMARK.has(category)) || !kinds.some((category) => LANDMARK_KINDS.has(category))) return [];
    const lon = Number(entry.at[0]);
    const lat = Number(entry.at[1]);
    return Number.isFinite(lon) && Number.isFinite(lat) ? [{ name: entry.name.trim(), at: { lon, lat } }] : [];
  });
  for (const entry of places as readonly { id?: unknown; name?: unknown; c?: unknown; at?: unknown }[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, name, c, at } = entry;
    if (typeof id !== "string" || typeof name !== "string" || name.trim() === "" || !Array.isArray(c) || !c.includes("viewpoint") || !Array.isArray(at)) continue;
    const raw = (measured as Record<string, unknown>)[id] as Record<string, unknown> | undefined;
    const h = numbers(raw?.["h"]);
    const n = numbers(raw?.["n"]);
    const f = numbers(raw?.["f"]);
    if (raw === undefined || h === null || n === null || f === null) continue;
    const lon = Number(at[0]);
    const lat = Number(at[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const dirRaw = raw["dir"];
    const dir = Array.isArray(dirRaw) ? dirRaw.filter((value): value is number => typeof value === "number" && Number.isFinite(value)) : [];
    const arcRaw = raw["arc"];
    const arc = Array.isArray(arcRaw)
      ? arcRaw.filter((value): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every((end) => typeof end === "number" && Number.isFinite(end)))
      : [];
    const horizon: ViewpointHorizon = {
      h, n, f,
      ...(dir.length > 0 ? { dir } : {}),
      ...(arc.length > 0 ? { arc } : {}),
      ...(raw["tower"] === true ? { tower: true } : {}),
    };
    const where = { lon, lat };
    const spot = { id, name: GENERIC_NAME.test(name.trim()) ? placedName(name.trim(), where, landmarksOnce()) : name.trim(), at: where, horizon };
    // OSM often maps one overlook twice (a node and its platform way): one row.
    const key = normalizedName(spot.name).replace(/\s+/g, "");
    if (sameName.get(key)?.some((other) => haversine(other.at, spot.at) <= TWIN_METERS)) continue;
    spots.push(spot);
    sameName.set(key, [...(sameName.get(key) ?? []), spot]);
  }
  return spots;
}

let cached: { readonly key: string; readonly expiresAt: number; readonly value: OverlookSpots } | null = null;

export function clearOverlookCache(): void {
  cached = null;
}

export interface OverlookLoadDeps {
  readonly env?: Env;
  readonly now?: () => number;
  readonly read?: (path: string) => Promise<string>;
}

/** The overlooks with horizons, read once per ten minutes; a missing file is retried after a minute. */
export async function loadOverlookSpots(deps: OverlookLoadDeps = {}): Promise<OverlookSpots> {
  const now = (deps.now ?? Date.now)();
  const indexPath = (deps.env ?? process.env)["OGV_DISCOVER_OSM_PLACES"]?.trim() ?? "";
  if (cached !== null && cached.key === indexPath && cached.expiresAt > now) return cached.value;
  const read = deps.read ?? ((file: string) => readFile(file, "utf8"));
  let value: OverlookSpots;
  let ttl = MISSING_TTL_MS;
  if (indexPath === "") {
    value = { status: "unavailable", reason: "Overlooks aren't set up on this server." };
  } else {
    try {
      const [index, horizons] = await Promise.all([read(indexPath), read(join(dirname(indexPath), HORIZONS_FILE))]);
      const spots = overlookSpotsFrom(JSON.parse(index), JSON.parse(horizons));
      value = spots.length > 0 ? { status: "ok", spots } : { status: "unavailable", reason: "No measured overlooks on this server yet." };
      if (spots.length > 0) ttl = READY_TTL_MS;
    } catch {
      value = { status: "unavailable", reason: "Overlooks aren't set up on this server." };
    }
  }
  cached = { key: indexPath, expiresAt: now + ttl, value };
  return value;
}

/**
 * Pure: the overlooks within reach of `at` whose view faces the next sunset
 * after `fromMs`, as food-run candidates carrying their sunset facts.
 */
export function sunsetCandidates(spots: readonly OverlookSpot[], at: Coordinate, fromMs: number): FoodRunPlace[] {
  const out: FoodRunPlace[] = [];
  for (const spot of spots) {
    if (haversine(at, spot.at) > REACH_METERS) continue;
    const view = sunsetViewAt(spot.horizon, spot.at, fromMs);
    if (view === null || !view.faces) continue;
    out.push({
      place: overlookPlace(spot),
      sunset: {
        lastSunUtc: new Date(view.lastSunMs).toISOString(),
        sunsetUtc: new Date(view.sunsetMs).toISOString(),
        ...facing(spot, view),
      },
    });
  }
  return out;
}

/**
 * Pure: the overlooks within reach of `at` whose view faces the next sunrise
 * after `fromMs`, as food-run candidates carrying their sunrise facts.
 */
export function sunriseCandidates(spots: readonly OverlookSpot[], at: Coordinate, fromMs: number): FoodRunPlace[] {
  const out: FoodRunPlace[] = [];
  for (const spot of spots) {
    if (haversine(at, spot.at) > REACH_METERS) continue;
    const view = sunriseViewAt(spot.horizon, spot.at, fromMs);
    if (view === null || !view.faces) continue;
    out.push({
      place: overlookPlace(spot),
      sunrise: {
        firstSunUtc: new Date(view.firstSunMs).toISOString(),
        sunriseUtc: new Date(view.sunriseMs).toISOString(),
        ...(view.dawnMs === null ? {} : { dawnUtc: new Date(view.dawnMs).toISOString() }),
        ...facing(spot, view),
      },
    });
  }
  return out;
}

function overlookPlace(spot: OverlookSpot): FoodRunPlace["place"] {
  return { id: spot.id, name: spot.name, label: spot.name, context: "Overlook", coordinate: spot.at, provider: "places" };
}

/** Which way the overlook looks at the sun, in the facts' shared words. */
function facing(spot: OverlookSpot, view: { readonly azimuth: number; readonly ridgeMinutes: number; readonly evidence: "tagged" | "tower" | "terrain" }) {
  const toward = view.evidence === "tagged" ? mappedToward(spot.horizon, view.azimuth) : undefined;
  const valley = dropToward(spot.horizon, view.azimuth)?.valley ?? 0;
  return {
    azimuth: view.azimuth,
    ridgeMinutes: view.ridgeMinutes,
    evidence: view.evidence,
    valleyMeters: Math.max(0, Math.round(valley)),
    ...(toward === undefined ? {} : { mappedToward: toward }),
  };
}

/** The next `count` standard sunsets (or sunrises) at `at` after `fromMs`, soonest first. */
export function upcomingSunMoments(at: Coordinate, fromMs: number, phase: "sunset" | "sunrise", count: number): number[] {
  const next = phase === "sunset" ? nextSunsetMs : nextSunriseMs;
  const moments: number[] = [];
  let from = fromMs;
  while (moments.length < count) {
    const moment = next(at, from);
    if (moment === null) break;
    moments.push(moment);
    from = moment + 60_000;
  }
  return moments;
}

/**
 * The forecast sky at each of `moments` where the rider is, from one hourly
 * forecast: an entry per moment the forecast covers, `nth` its place in the
 * list. Empty when the forecast cannot say.
 */
export async function skyOutlook(source: HourlyForecastSource, at: Coordinate, moments: readonly number[], signal?: AbortSignal): Promise<SunsetSky[]> {
  if (moments.length === 0) return [];
  try {
    const periods = await source.forecast(at.lat, at.lon, signal ? { signal } : undefined);
    return moments.flatMap((moment, nth): SunsetSky[] => {
      const period = periods.find((entry) => Date.parse(entry.startTime) <= moment && moment < Date.parse(entry.endTime));
      if (period === undefined) return [];
      return [{
        nth,
        atUtc: new Date(moment).toISOString(),
        forecast: period.shortForecast,
        ...(typeof period.precipChance === "number" ? { precipChance: period.precipChance } : {}),
        ...(typeof period.temperatureF === "number" ? { temperatureF: period.temperatureF } : {}),
      }];
    });
  } catch {
    return [];
  }
}

/** The forecast sky at the next sunset (or sunrise) after `fromMs` where the rider is; `null` when the forecast cannot say. */
export async function skyAtSunset(source: HourlyForecastSource, at: Coordinate, fromMs: number, signal?: AbortSignal, phase: "sunset" | "sunrise" = "sunset"): Promise<SunsetSky | null> {
  const [sky] = await skyOutlook(source, at, upcomingSunMoments(at, fromMs, phase, 1), signal);
  if (sky === undefined) return null;
  const { nth, ...rest } = sky;
  void nth;
  return rest;
}
