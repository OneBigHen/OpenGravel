/**
 * Does this overlook look into the sunset (or the sunrise), and when does the
 * sun go down behind its far ridge (or first clear it)?
 *
 * A viewpoint is only a sunset view when it looks toward where the sun sets
 * that day, and the sun is still above the far skyline near the end.
 * OpenStreetMap says which way a viewpoint faces for about one in six of them
 * (`direction`), so the rest are read from the terrain: a build step
 * (`scripts/build-viewpoint-horizons.ts`) measures, in 72 directions out to
 * 15 km, how high the skyline sits, how far the ground drops at the rim
 * (120–400 m) and how far the valley lies below (0.4–2 km).
 *
 * - **Faces the sunset** when OSM's own `direction` points within
 *   {@link TAGGED_FACING_DEG}° of it or a mapped `from-to` sector holds it (a
 *   mapper stood there), or, with no tag,
 *   when the rim drops toward it nearly as steeply as it drops anywhere
 *   ({@link RIM_SHARE} of its steepest) and the valley lies at least
 *   {@link VALLEY_METERS} below. Checked against the 79 viewpoints whose
 *   mappers gave a direction, that terrain rule agrees with 81% of their
 *   directions and wrongly calls about 10% of the other ways a view. A
 *   climbable lookout tower sees every way (its tag names the highlight). A
 *   tagged direction that points elsewhere wins over the terrain.
 * - **Last sun** is the last minute the top of the sun (refraction included)
 *   clears the measured skyline at its own azimuth: a high ridge ends the day
 *   early. A skyline below level never stretches the day past the standard
 *   sunset, because the ground beyond 15 km is not measured. **First sun** is
 *   the same in the morning: the first minute the top of the sun clears it,
 *   never before the standard sunrise.
 *
 * Honest limits: the terrain is bare earth (trees are not in it); with no tag
 * and no rim toward the sunset, the answer is "not a sunset view", never a
 * guess.
 *
 * Pure: no clock, no provider.
 */

import { solarPositionAt } from "@/application/map/solar-position";
import type { Coordinate } from "@/domain/ride/types";

/** Degrees between the measured directions (72 of them). */
export const HORIZON_STEP_DEG = 5;
export const HORIZON_DIRECTIONS = 360 / HORIZON_STEP_DEG;
/** The rim must drop at least this far toward the sunset (120–400 m out). */
export const RIM_METERS = 10;
/** …and nearly as steeply as the viewpoint's steepest rim. */
export const RIM_SHARE = 0.75;
/** The valley in front (0.4–2 km out) must lie at least this far below the eye. */
export const VALLEY_METERS = 25;
/** An OSM `direction` bearing this close to the sunset azimuth faces it (a bearing is the middle of a view). */
export const TAGGED_FACING_DEG = 45;
/** A mapped sector is the view's own edges: only this much past them still counts. */
const ARC_MARGIN_DEG = 10;
/** The terrain is read this far either side of the sunset azimuth. */
const TERRAIN_FACING_DEG = 10;
/** The standard sunset: the sun's centre 0.833° below a flat horizon (refraction and radius). */
const SUNSET_ALTITUDE_DEG = -0.833;
const MINUTE_MS = 60_000;

/** One viewpoint's measured horizon, as the build step writes it. */
export interface ViewpointHorizon {
  /** Horizon angle per direction from north, in tenths of a degree (negative: the land falls away to the sky). */
  readonly h: readonly number[];
  /** How far the ground lies below the eye 120–400 m out (the rim) per direction, in metres. */
  readonly n: readonly number[];
  /** How far the ground lies below the eye 0.4–2 km out (the valley) per direction, in metres. */
  readonly f: readonly number[];
  /** The OSM `direction` tag's single bearings, when the mapper gave them. */
  readonly dir?: readonly number[];
  /** The OSM `direction` tag's `from-to` sectors (clockwise), when the mapper gave them. */
  readonly arc?: readonly (readonly [number, number])[];
  /** A lookout tower open to climb: above the trees, so every direction is a view. */
  readonly tower?: boolean;
}

export interface SunsetView {
  /** The standard sunset over a flat horizon. */
  readonly sunsetMs: number;
  /** The last minute the sun is above this viewpoint's own horizon. */
  readonly lastSunMs: number;
  /** Minutes the far ridge takes off the day (0 when the horizon is open). */
  readonly ridgeMinutes: number;
  /** The sun's azimuth at the last sun, degrees from north. */
  readonly azimuth: number;
  readonly faces: boolean;
  /** Why it faces (or does not): the mapper's tag, a tower, or the terrain. */
  readonly evidence: "tagged" | "tower" | "terrain";
}

function angleBetween(first: number, second: number): number {
  return Math.abs(((first - second) % 360 + 540) % 360 - 180);
}

function valueAt(list: readonly number[], azimuth: number): number | null {
  if (list.length !== HORIZON_DIRECTIONS) return null;
  const position = (((azimuth % 360) + 360) % 360) / HORIZON_STEP_DEG;
  const lower = Math.floor(position) % HORIZON_DIRECTIONS;
  const upper = (lower + 1) % HORIZON_DIRECTIONS;
  const share = position - Math.floor(position);
  const a = list[lower];
  const b = list[upper];
  return typeof a === "number" && typeof b === "number" ? a + (b - a) * share : null;
}

/** The horizon's angle toward `azimuth`, in degrees; `null` for a malformed horizon. */
export function horizonAngleAt(view: ViewpointHorizon, azimuth: number): number | null {
  const tenths = valueAt(view.h, azimuth);
  return tenths === null ? null : tenths / 10;
}

function bestNear(list: readonly number[], azimuth: number): number | null {
  let best: number | null = null;
  for (let offset = -TERRAIN_FACING_DEG; offset <= TERRAIN_FACING_DEG; offset += HORIZON_STEP_DEG) {
    const value = valueAt(list, azimuth + offset);
    if (value !== null && (best === null || value > best)) best = value;
  }
  return best;
}

/** How far the rim and the valley drop toward `azimuth` (best within {@link TERRAIN_FACING_DEG}°), in metres. */
export function dropToward(view: ViewpointHorizon, azimuth: number): { readonly rim: number; readonly valley: number } | null {
  const rim = bestNear(view.n, azimuth);
  const valley = bestNear(view.f, azimuth);
  return rim === null || valley === null ? null : { rim, valley };
}

function insideArc(azimuth: number, [from, to]: readonly [number, number]): boolean {
  const span = (to - from + 360) % 360;
  const offset = (azimuth - from + 360) % 360;
  return offset <= span || Math.min(angleBetween(azimuth, from), angleBetween(azimuth, to)) <= ARC_MARGIN_DEG;
}

/** The mapper's bearing nearest `azimuth` (inside a mapped sector, the azimuth itself); `undefined` with no tag. */
export function mappedToward(view: ViewpointHorizon, azimuth: number): number | undefined {
  const marks = [
    ...(view.dir ?? []),
    ...(view.arc ?? []).map(([from, to]) => {
      if ((azimuth - from + 360) % 360 <= (to - from + 360) % 360) return azimuth;
      return angleBetween(azimuth, from) < angleBetween(azimuth, to) ? from : to;
    }),
  ];
  return marks.length === 0 ? undefined : marks.reduce((best, mark) => (angleBetween(mark, azimuth) < angleBetween(best, azimuth) ? mark : best));
}

/** Whether the view looks toward `azimuth`, and on what evidence. */
export function facesAzimuth(view: ViewpointHorizon, azimuth: number): { readonly faces: boolean; readonly evidence: SunsetView["evidence"] } {
  // A climbable lookout tower sees over the trees every way; a direction on it names the highlight, not the limit.
  if (view.tower === true) return { faces: true, evidence: "tower" };
  if ((view.dir?.length ?? 0) + (view.arc?.length ?? 0) > 0) {
    const faces = (view.dir ?? []).some((direction) => angleBetween(direction, azimuth) <= TAGGED_FACING_DEG)
      || (view.arc ?? []).some((arc) => insideArc(azimuth, arc));
    return { faces, evidence: "tagged" };
  }
  const drop = dropToward(view, azimuth);
  const steepest = view.n.length === HORIZON_DIRECTIONS ? Math.max(...view.n) : Number.POSITIVE_INFINITY;
  const faces = drop !== null && drop.rim >= RIM_METERS && drop.rim >= RIM_SHARE * steepest && drop.valley >= VALLEY_METERS;
  return { faces, evidence: "terrain" };
}

/** The sun's half-width: its top edge is the last sun. */
const SUN_SEMI_DIAMETER_DEG = 0.267;

/** Atmospheric refraction lifting a body seen at `altitude` degrees (Bennett, 1982), in degrees. */
function refractionAt(altitude: number): number {
  return 1 / Math.tan(((altitude + 7.31 / (altitude + 4.4)) * Math.PI) / 180) / 60;
}

function altitudeAt(at: Coordinate, ms: number): number {
  return solarPositionAt(at, ms)?.altitude ?? Number.NEGATIVE_INFINITY;
}

/** Civil dawn: the sun 6° below the horizon, light enough to ride without lights. */
const CIVIL_DAWN_ALTITUDE_DEG = -6;
/** A crossing is looked for this far ahead. */
const CROSSING_WINDOW_MS = 30 * 60 * MINUTE_MS;

/**
 * The first time after `fromMs` (within 30 hours) the sun's centre crosses
 * `altitude`, going down (`"set"`) or up (`"rise"`), to the half minute on
 * the side where the sun is still up (before a setting, after a rising), so
 * the time named always has the sun up. `null` in polar day or night.
 */
function nextCrossingMs(at: Coordinate, fromMs: number, altitude: number, way: "set" | "rise"): number | null {
  const step = 5 * MINUTE_MS;
  const up = (ms: number): boolean => altitudeAt(at, ms) > altitude;
  let previous = up(fromMs);
  for (let ms = fromMs + step; ms <= fromMs + CROSSING_WINDOW_MS; ms += step) {
    const now = up(ms);
    if (previous !== now && now === (way === "rise")) {
      let low = ms - step;
      let high = ms;
      while (high - low > 30_000) {
        const middle = (low + high) / 2;
        if (up(middle) === (way === "rise")) high = middle;
        else low = middle;
      }
      return way === "set" ? Math.floor(low / 30_000) * 30_000 : Math.ceil(high / 30_000) * 30_000;
    }
    previous = now;
  }
  return null;
}

/** The first standard sunset after `fromMs` (within 30 hours), to the half minute; `null` in polar day or night. */
export function nextSunsetMs(at: Coordinate, fromMs: number): number | null {
  return nextCrossingMs(at, fromMs, SUNSET_ALTITUDE_DEG, "set");
}

/** The first standard sunrise after `fromMs` (within 30 hours), to the half minute after; `null` in polar day or night. */
export function nextSunriseMs(at: Coordinate, fromMs: number): number | null {
  return nextCrossingMs(at, fromMs, SUNSET_ALTITUDE_DEG, "rise");
}

/** Civil dawn before the sunrise at `sunriseMs`: when a rider can see the road without lights. */
export function civilDawnBeforeMs(at: Coordinate, sunriseMs: number): number | null {
  const dawn = nextCrossingMs(at, sunriseMs - 3 * 60 * MINUTE_MS, CIVIL_DAWN_ALTITUDE_DEG, "rise");
  return dawn !== null && dawn <= sunriseMs ? dawn : null;
}

/** The altitude the top of the sun must clear over a skyline `horizon` degrees high (a level one: the standard sunrise/sunset). */
function clearsAt(horizon: number): number {
  return horizon === 0 ? SUNSET_ALTITUDE_DEG : horizon - SUN_SEMI_DIAMETER_DEG - refractionAt(horizon);
}

/** Whether the sun at `ms` is above this viewpoint's own skyline where it stands; `null` with no sun position. */
function sunClears(view: ViewpointHorizon, at: Coordinate, ms: number): boolean | null {
  const sun = solarPositionAt(at, ms);
  if (sun === null) return null;
  // Beyond the 15 km measured, a skyline below level is not known to stay low: it ends at the standard sunset.
  const horizon = Math.max(0, horizonAngleAt(view, sun.azimuth) ?? 0);
  return sun.altitude > clearsAt(horizon);
}

/**
 * The next sunset seen from this viewpoint after `fromMs`: whether the view
 * faces it and the last minute of sun over its own horizon; `null` when there
 * is no sunset to see (no horizon, or no sunset within 30 hours).
 */
export function sunsetViewAt(view: ViewpointHorizon, at: Coordinate, fromMs: number): SunsetView | null {
  const sunsetMs = nextSunsetMs(at, fromMs);
  if (sunsetMs === null || horizonAngleAt(view, 0) === null) return null;
  // Walk back from sunset to the last minute the sun clears the measured horizon.
  let lastSunMs: number | null = null;
  for (let ms = sunsetMs; ms >= sunsetMs - 150 * MINUTE_MS; ms -= MINUTE_MS) {
    const clears = sunClears(view, at, ms);
    if (clears === null) break;
    if (clears) {
      lastSunMs = ms;
      break;
    }
  }
  if (lastSunMs === null) return null;
  const azimuth = solarPositionAt(at, lastSunMs)?.azimuth ?? 0;
  const facing = facesAzimuth(view, azimuth);
  return {
    sunsetMs,
    lastSunMs,
    ridgeMinutes: Math.round((sunsetMs - lastSunMs) / MINUTE_MS),
    azimuth: Math.round(azimuth),
    faces: facing.faces,
    evidence: facing.evidence,
  };
}

export interface SunriseView {
  /** The standard sunrise over a flat horizon. */
  readonly sunriseMs: number;
  /** The first minute the sun is above this viewpoint's own horizon. */
  readonly firstSunMs: number;
  /** Civil dawn that morning: light enough to see the road; `null` when the sun never gets that low (a far-north summer). */
  readonly dawnMs: number | null;
  /** Minutes the far ridge holds the sun back (0 when the horizon is open). */
  readonly ridgeMinutes: number;
  /** The sun's azimuth at the first sun, degrees from north. */
  readonly azimuth: number;
  readonly faces: boolean;
  readonly evidence: "tagged" | "tower" | "terrain";
}

/**
 * The next sunrise seen from this viewpoint after `fromMs`: whether the view
 * faces it and the first minute of sun over its own horizon; `null` when there
 * is no sunrise to see (no horizon, or no sunrise within 30 hours).
 */
export function sunriseViewAt(view: ViewpointHorizon, at: Coordinate, fromMs: number): SunriseView | null {
  const sunriseMs = nextSunriseMs(at, fromMs);
  if (sunriseMs === null || horizonAngleAt(view, 0) === null) return null;
  const dawnMs = civilDawnBeforeMs(at, sunriseMs);
  // Walk on from sunrise to the first minute the sun clears the measured horizon.
  let firstSunMs: number | null = null;
  for (let ms = sunriseMs; ms <= sunriseMs + 150 * MINUTE_MS; ms += MINUTE_MS) {
    const clears = sunClears(view, at, ms);
    if (clears === null) break;
    if (clears) {
      firstSunMs = ms;
      break;
    }
  }
  if (firstSunMs === null) return null;
  const azimuth = solarPositionAt(at, firstSunMs)?.azimuth ?? 0;
  const facing = facesAzimuth(view, azimuth);
  return {
    sunriseMs,
    firstSunMs,
    dawnMs,
    ridgeMinutes: Math.round((firstSunMs - sunriseMs) / MINUTE_MS),
    azimuth: Math.round(azimuth),
    faces: facing.faces,
    evidence: facing.evidence,
  };
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;

/** "southwest": the way a rider says a bearing. */
export function compassWord(bearing: number): (typeof COMPASS)[number] {
  return COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}
