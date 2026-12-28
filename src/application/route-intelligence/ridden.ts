/**
 * Where a ride runs along a reported road, measured on the ride: a road only
 * crossed is near it for a few meters, a road ridden for longer.
 */

import { haversine } from "@/domain/geometry/analysis";
import { indexRoute } from "@/domain/geometry/line-index";
import type { Coordinate } from "@/domain/ride/types";

import { NEAR_POINT_METERS, ON_ROAD_METERS } from "./match";
import type { RoadAuthorityGeometry } from "./types";

/** The ride is looked at this often along its length. */
export const SAMPLE_METERS = 15;
/** A closed road is only crossed, not ridden, when the ride is on it for less. */
const RIDDEN_METERS = 30;
/** Road work under a bridge or across a junction is within reach for about 40 m of the ride, at most angles: that is not work on its road. */
export const WORKED_METERS = 60;
/** Pieces of one closure this close together are one. */
const JOIN_METERS = 60;

export type Sample = { readonly meters: number; readonly point: Coordinate };

export function sampled(route: readonly Coordinate[]): readonly Sample[] {
  const out: { meters: number; point: Coordinate }[] = [];
  let travelled = 0;
  for (let index = 1; index < route.length; index += 1) {
    const [start, end] = [route[index - 1]!, route[index]!];
    const meters = haversine(start, end);
    const steps = Math.max(1, Math.ceil(meters / SAMPLE_METERS));
    for (let step = index === 1 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      out.push({ meters: travelled + meters * t, point: { lon: start.lon + (end.lon - start.lon) * t, lat: start.lat + (end.lat - start.lat) * t } });
    }
    travelled += meters;
  }
  return out;
}

/** Where the ride is on this road or at this spot, first to last. A road only crossed is not ridden. */
export function riddenOf(geometry: RoadAuthorityGeometry, samples: readonly Sample[], ridden = RIDDEN_METERS): readonly (readonly Sample[])[] {
  const road = indexRoute(geometry.type === "point" ? [geometry.coordinate] : geometry.coordinates);
  const within = geometry.type === "point" ? geometry.withinMeters ?? NEAR_POINT_METERS : ON_ROAD_METERS;
  const runs: Sample[][] = [];
  for (const sample of samples) {
    if (!road.passesWithin(sample.point, within)) continue;
    const run = runs.at(-1);
    if (run === undefined || sample.meters - run.at(-1)!.meters > JOIN_METERS) runs.push([sample]);
    else run.push(sample);
  }
  return geometry.type === "point" ? runs : runs.filter((run) => run.at(-1)!.meters - run[0]!.meters >= ridden);
}
