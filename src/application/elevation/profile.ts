/**
 * The elevation profile of a route (UX rework phase 3).
 *
 * Pure: the line is resampled at even distances, the source answers one
 * elevation per sample, and this module turns the pair into what the rider
 * reads — climb, descent, lowest and highest point, and the steepest sustained
 * grade. Elevations are provider data about the route, never ride state.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Samples per profile: fine enough for a 200-mile ride, cheap for the tile source. */
export const ELEVATION_SAMPLES = 160;

/**
 * Climb is counted only once the line has risen this far from its last turning
 * point, so DEM noise on a flat road never adds up to phantom feet.
 */
const CLIMB_HYSTERESIS_METERS = 4;

/** The steepest grade is measured over this run, not between two noisy pixels. */
const GRADE_RUN_METERS = 400;

export interface ElevationSample {
  readonly coordinate: Coordinate;
  readonly distanceMeters: number;
}

export type ElevationResult =
  | { readonly availability: "available"; readonly elevationsMeters: readonly number[] }
  | { readonly availability: "unavailable"; readonly reason: string };

/** The elevation port: one elevation per point, or an honest unavailable. */
export interface ElevationSource {
  elevations(points: readonly Coordinate[], signal?: AbortSignal): Promise<ElevationResult>;
}

export interface ElevationProfile {
  readonly points: readonly {
    readonly distanceMeters: number;
    readonly elevationMeters: number;
    /** Where on the line this sample is, for the map's scrub marker. */
    readonly coordinate: Coordinate;
  }[];
  readonly totalMeters: number;
  readonly climbMeters: number;
  readonly descentMeters: number;
  readonly minMeters: number;
  readonly maxMeters: number;
  /** Steepest sustained grade uphill, as a percentage; `null` on a short line. */
  readonly steepestGradePercent: number | null;
  /**
   * Where the steepest run sits, as a 0–1 share of the ride (its midpoint), so
   * the chart can annotate the climb the percentage is about. `null` when no
   * sustained run exists.
   */
  readonly steepestGradeShare: number | null;
}

/** `count` points evenly spaced along the line by distance, both ends included. */
export function sampleLine(line: readonly Coordinate[], count: number = ELEVATION_SAMPLES): readonly ElevationSample[] {
  if (line.length < 2 || count < 2) return [];
  const cumulative: number[] = [0];
  for (let index = 1; index < line.length; index += 1) {
    cumulative.push(cumulative[index - 1]! + haversine(line[index - 1]!, line[index]!));
  }
  const total = cumulative[cumulative.length - 1]!;
  if (total <= 0) return [];
  const samples: ElevationSample[] = [];
  let segment = 1;
  for (let step = 0; step < count; step += 1) {
    const target = (total * step) / (count - 1);
    while (segment < line.length - 1 && cumulative[segment]! < target) segment += 1;
    const start = cumulative[segment - 1]!;
    const length = cumulative[segment]! - start;
    const t = length <= 0 ? 0 : Math.min(1, Math.max(0, (target - start) / length));
    const a = line[segment - 1]!;
    const b = line[segment]!;
    samples.push({
      coordinate: { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t },
      distanceMeters: target,
    });
  }
  return samples;
}

/** Climb and descent with hysteresis, so DEM noise is not counted as climbing. */
function climbAndDescent(elevations: readonly number[]): { climb: number; descent: number } {
  let climb = 0;
  let descent = 0;
  let anchor = elevations[0] ?? 0;
  for (const elevation of elevations) {
    const delta = elevation - anchor;
    if (delta >= CLIMB_HYSTERESIS_METERS) {
      climb += delta;
      anchor = elevation;
    } else if (delta <= -CLIMB_HYSTERESIS_METERS) {
      descent -= delta;
      anchor = elevation;
    }
  }
  return { climb, descent };
}

interface SteepestGrade {
  readonly percent: number;
  readonly share: number;
}

function steepestGrade(points: ElevationProfile["points"]): SteepestGrade | null {
  const total = points[points.length - 1]?.distanceMeters ?? 0;
  if (total <= 0) return null;
  let steepest: SteepestGrade | null = null;
  let back = 0;
  for (let index = 1; index < points.length; index += 1) {
    const here = points[index]!;
    while (back < index && here.distanceMeters - points[back + 1]!.distanceMeters >= GRADE_RUN_METERS) back += 1;
    const from = points[back]!;
    const run = here.distanceMeters - from.distanceMeters;
    if (run < GRADE_RUN_METERS) continue;
    const grade = ((here.elevationMeters - from.elevationMeters) / run) * 100;
    if (steepest === null || grade > steepest.percent) {
      steepest = {
        percent: grade,
        share: (from.distanceMeters + here.distanceMeters) / 2 / total,
      };
    }
  }
  return steepest;
}

/** The sample nearest `share` of the way along the ride; `null` when unreadable. */
export function pointAtShare(
  profile: ElevationProfile,
  share: number,
): ElevationProfile["points"][number] | null {
  if (profile.points.length === 0 || profile.totalMeters <= 0 || !Number.isFinite(share)) return null;
  const target = Math.min(1, Math.max(0, share)) * profile.totalMeters;
  let best = profile.points[0]!;
  for (const point of profile.points) {
    if (Math.abs(point.distanceMeters - target) < Math.abs(best.distanceMeters - target)) best = point;
  }
  return best;
}

/** No road climbs like this from one sample to the next, and comes straight back down. */
const NO_ROAD_PERCENT = 25;
/** The hill over a tunnel, or a bad spot in the ground data, is at most this many samples wide. */
const NOT_ROAD_SAMPLES = 3;

/**
 * The height of the road, where the ground data is not it: over a tunnel, or at
 * a bad spot, the ground jumps up (or down) and straight back. The road runs
 * between the two sides (a ride said "max 45%", QA 2026-12-24). For roads only:
 * a trail can have a summit like that.
 */
export function roadHeights(samples: readonly ElevationSample[], elevationsMeters: readonly number[]): readonly number[] {
  if (samples.length !== elevationsMeters.length) return elevationsMeters;
  const heights = [...elevationsMeters];
  const grade = (from: number, to: number): number => {
    const run = samples[to]!.distanceMeters - samples[from]!.distanceMeters;
    return run > 0 ? ((heights[to]! - heights[from]!) / run) * 100 : 0;
  };
  for (let side = 0; side < heights.length - 2; side += 1) {
    const up = grade(side, side + 1);
    if (Math.abs(up) < NO_ROAD_PERCENT) continue;
    for (let back = side + 2; back <= Math.min(heights.length - 1, side + 1 + NOT_ROAD_SAMPLES); back += 1) {
      const down = grade(back - 1, back);
      if (Math.abs(down) < NO_ROAD_PERCENT || Math.sign(down) === Math.sign(up)) continue;
      const slope = grade(side, back) / 100;
      for (let index = side + 1; index < back; index += 1) heights[index] = heights[side]! + slope * (samples[index]!.distanceMeters - samples[side]!.distanceMeters);
      break;
    }
  }
  return heights;
}

/** The profile from samples and the source's answer; `null` if they disagree. */
export function buildElevationProfile(
  samples: readonly ElevationSample[],
  elevationsMeters: readonly number[],
): ElevationProfile | null {
  if (samples.length < 2 || samples.length !== elevationsMeters.length) return null;
  if (!elevationsMeters.every((value) => Number.isFinite(value))) return null;
  const points = samples.map((sample, index) => ({
    distanceMeters: sample.distanceMeters,
    elevationMeters: elevationsMeters[index]!,
    coordinate: sample.coordinate,
  }));
  const { climb, descent } = climbAndDescent(elevationsMeters);
  const steepest = steepestGrade(points);
  return {
    points,
    totalMeters: samples[samples.length - 1]!.distanceMeters,
    climbMeters: climb,
    descentMeters: descent,
    minMeters: Math.min(...elevationsMeters),
    maxMeters: Math.max(...elevationsMeters),
    steepestGradePercent: steepest?.percent ?? null,
    steepestGradeShare: steepest === null ? null : Math.min(1, Math.max(0, steepest.share)),
  };
}
