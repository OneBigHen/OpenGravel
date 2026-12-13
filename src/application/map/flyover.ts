/**
 * The route flyover (owner 2026-12-13: "before you ride, the map flies along
 * the route, showing the twisties and climbs"). Pure: given a route line and
 * how far along the flight is, where the camera looks and which way it faces.
 * The renderer only applies the frames.
 */

import { haversine } from "@/domain/geometry/analysis";
import { bearingDegrees } from "@/domain/geometry/nearest-road";
import type { Coordinate } from "@/domain/ride/types";

/** How far ahead the camera aims, so it turns into a bend before reaching it. */
const LOOK_AHEAD_METERS = 1_200;
/** The flight lasts about this long per 10 km, kept between the bounds below. */
const MS_PER_10_KM = 2_200;
export const FLYOVER_MIN_MS = 12_000;
export const FLYOVER_MAX_MS = 30_000;
export const FLYOVER_PITCH = 62;
export const FLYOVER_ZOOM = 13.4;

export interface FlyoverPath {
  readonly line: readonly Coordinate[];
  readonly cumulative: readonly number[];
  readonly totalMeters: number;
}

export interface FlyoverFrame {
  readonly center: Coordinate;
  /** Degrees clockwise from north. */
  readonly bearing: number;
}

export function flyoverPath(line: readonly Coordinate[]): FlyoverPath | null {
  if (line.length < 2) return null;
  const cumulative = [0];
  for (let index = 1; index < line.length; index += 1) {
    cumulative.push(cumulative[index - 1]! + haversine(line[index - 1]!, line[index]!));
  }
  const totalMeters = cumulative.at(-1)!;
  return totalMeters > 50 ? { line, cumulative, totalMeters } : null;
}

export function flyoverDurationMs(path: FlyoverPath): number {
  return Math.round(Math.min(FLYOVER_MAX_MS, Math.max(FLYOVER_MIN_MS, (path.totalMeters / 10_000) * MS_PER_10_KM)));
}

function pointAt(path: FlyoverPath, meters: number): Coordinate {
  const target = Math.min(path.totalMeters, Math.max(0, meters));
  let low = 0;
  let high = path.cumulative.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (path.cumulative[mid]! < target) low = mid;
    else high = mid;
  }
  const span = path.cumulative[high]! - path.cumulative[low]!;
  const t = span > 0 ? (target - path.cumulative[low]!) / span : 0;
  const a = path.line[low]!;
  const b = path.line[high]!;
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
}

/** Eases in and out, so the flight starts and lands gently. */
export function flyoverEase(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
}

/** Turns from `from` toward `to` by at most `step` degrees, the short way round. */
export function turnToward(from: number, to: number, step: number): number {
  const delta = ((to - from + 540) % 360) - 180;
  const turned = from + Math.max(-step, Math.min(step, delta));
  return (turned + 360) % 360;
}

/** The camera at `progress` (0 to 1) of the flight. */
export function flyoverFrame(path: FlyoverPath, progress: number): FlyoverFrame {
  const meters = flyoverEase(progress) * path.totalMeters;
  const center = pointAt(path, meters);
  const ahead = pointAt(path, meters + LOOK_AHEAD_METERS);
  const behind = pointAt(path, meters - 1);
  const bearing = haversine(center, ahead) > 5 ? bearingDegrees(center, ahead) : bearingDegrees(behind, center);
  return { center, bearing };
}
