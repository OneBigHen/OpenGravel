/**
 * Measure a viewpoint's horizon from a terrain model.
 *
 * For each of {@link HORIZON_DIRECTIONS} directions this walks out to 15 km and
 * keeps two numbers a rider can use:
 *
 * - `h`: how high the far skyline sits above level, in tenths of a degree
 *   (the earth's curve and normal refraction included). The sun sets behind
 *   it, so a ridge 2° high ends the day about 10 minutes early in summer.
 * - `n`: how far the ground 120–400 m out lies below the eye, in metres: the
 *   rim. An overlook's view opens where its own ground drops away steepest
 *   (trees below a rim do not block it), so this says which way it looks.
 * - `f`: how far the ground 0.4–2 km out lies below the eye, in metres: the
 *   valley in front.
 *
 * The eye is the highest ground within {@link SUMMIT_RADIUS_M} of the mapped
 * point (a viewpoint node is often a few metres off the rim) plus eye height.
 * Bare earth only: trees and buildings are not in the model.
 *
 * Pure: the caller hands in a synchronous height sampler, so tests can build a
 * terrain in a line and the build script can serve it from downloaded tiles.
 */

import { HORIZON_DIRECTIONS, HORIZON_STEP_DEG, type ViewpointHorizon } from "@/application/discover/sunset-view";
import type { Coordinate } from "@/domain/ride/types";

/**
 * Height in metres at a point, or `null` when the model has none there.
 * `distance` (metres from the eye) lets a caller read far ground from a
 * coarser model: a skyline 10 km out needs no 30 m detail.
 */
export type HeightSampler = (at: Coordinate, distance: number) => number | null;

export const HORIZON_REACH_M = 15_000;
const FIRST_STEP_M = 120;
const STEP_GROWTH = 1.03;
/** Where the rim ends and the valley begins. */
const FALL_FROM_M = 400;
const FALL_TO_M = 2_000;
const SUMMIT_RADIUS_M = 80;
const EYE_HEIGHT_M = 1.5;
const EARTH_RADIUS_M = 6_371_008.8;
/** Normal atmospheric refraction lifts a distant skyline by about 13% of the earth's drop. */
const REFRACTION = 0.13;

/** The point `distance` metres from `from` toward `bearing` (degrees from north). */
export function destination(from: Coordinate, bearing: number, distance: number): Coordinate {
  const angular = distance / EARTH_RADIUS_M;
  const theta = (bearing * Math.PI) / 180;
  const lat1 = (from.lat * Math.PI) / 180;
  const lon1 = (from.lon * Math.PI) / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(theta));
  const lon2 = lon1 + Math.atan2(Math.sin(theta) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: (lat2 * 180) / Math.PI, lon: ((((lon2 * 180) / Math.PI) + 540) % 360) - 180 };
}

/** The distances walked out along each direction: fine near the eye, coarser far away. */
export function horizonDistances(): readonly number[] {
  const out: number[] = [];
  for (let distance = FIRST_STEP_M; distance <= HORIZON_REACH_M; distance *= STEP_GROWTH) out.push(distance);
  return out;
}

function eyeHeight(sample: HeightSampler, at: Coordinate): number | null {
  let best = sample(at, 0);
  for (const bearing of [0, 45, 90, 135, 180, 225, 270, 315]) {
    for (const distance of [SUMMIT_RADIUS_M / 2, SUMMIT_RADIUS_M]) {
      const height = sample(destination(at, bearing, distance), distance);
      if (height !== null && (best === null || height > best)) best = height;
    }
  }
  return best === null ? null : best + EYE_HEIGHT_M;
}

/** The horizon and fall in every direction, or `null` where the model has no ground under the eye. */
export function measureHorizon(sample: HeightSampler, at: Coordinate): Pick<ViewpointHorizon, "h" | "f" | "n"> & { readonly eye: number } | null {
  const eye = eyeHeight(sample, at);
  if (eye === null) return null;
  const distances = horizonDistances();
  const h: number[] = [];
  const f: number[] = [];
  const n: number[] = [];
  for (let index = 0; index < HORIZON_DIRECTIONS; index += 1) {
    const bearing = index * HORIZON_STEP_DEG;
    let highest = Number.NEGATIVE_INFINITY;
    let fallSum = 0;
    let fallCount = 0;
    let nearSum = 0;
    let nearCount = 0;
    for (const distance of distances) {
      const ground = sample(destination(at, bearing, distance), distance);
      if (ground === null) continue;
      const drop = ((distance * distance) / (2 * EARTH_RADIUS_M)) * (1 - REFRACTION);
      const angle = (Math.atan2(ground - drop - eye, distance) * 180) / Math.PI;
      if (angle > highest) highest = angle;
      if (distance < FALL_FROM_M) {
        nearSum += eye - ground;
        nearCount += 1;
      }
      if (distance >= FALL_FROM_M && distance <= FALL_TO_M) {
        fallSum += eye - ground;
        fallCount += 1;
      }
    }
    h.push(Number.isFinite(highest) ? Math.round(highest * 10) : 0);
    f.push(fallCount > 0 ? Math.round(fallSum / fallCount) : 0);
    n.push(nearCount > 0 ? Math.round(nearSum / nearCount) : 0);
  }
  return { h, f, n, eye: Math.round(eye) };
}

const COMPASS_DEG: Record<string, number> = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5,
};

/** A mapper's `direction`: single bearings (the middle of a view), and `from-to` sectors (clockwise). */
export interface MappedDirection {
  readonly dir?: readonly number[];
  readonly arc?: readonly (readonly [number, number])[];
}

/** OSM `direction`: degrees, compass letters, a `;` list, or a `from-to` sector; `undefined` when it says nothing readable. */
export function parseDirection(raw: string | undefined): MappedDirection | undefined {
  if (raw === undefined) return undefined;
  const dir: number[] = [];
  const arc: [number, number][] = [];
  const one = (part: string): number | null => {
    const trimmed = part.trim().toUpperCase();
    if (trimmed in COMPASS_DEG) return COMPASS_DEG[trimmed]!;
    const number = Number(trimmed);
    return trimmed !== "" && Number.isFinite(number) ? Math.round(((number % 360) + 360) % 360) : null;
  };
  for (const part of raw.split(";")) {
    const sector = /^\s*([^-]+?)\s*-\s*([^-]+?)\s*$/u.exec(part);
    if (sector !== null) {
      const from = one(sector[1]!);
      const to = one(sector[2]!);
      if (from !== null && to !== null) arc.push([from, to]);
      continue;
    }
    const single = one(part);
    if (single !== null && !dir.includes(single)) dir.push(single);
  }
  if (dir.length === 0 && arc.length === 0) return undefined;
  return { ...(dir.length > 0 ? { dir } : {}), ...(arc.length > 0 ? { arc } : {}) };
}
