/**
 * A stop added to a ride keeps the ride.
 *
 * Planning a loop again "through this stop" finds a different loop: a rider who
 * added fuel to a ride with seven miles of gravel got a paved one back
 * (2026-12-23). So the ride on screen travels with the request, the stop is
 * worked into its line, and the router follows that line the way it follows a
 * drawn one. The answer is still the engine's own route on today's roads and
 * passes every gate; nothing here is shown as it is.
 */

import { findDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import type { Coordinate } from "@/domain/ride/types";
import { createLineIndex, cumulativeMeters, resampleSketchCorridor, shapeAwareSketchAnchors, sliceLineByAlong } from "@/domain/sketch/snap";
import { MAX_PROVIDER_SKETCH_CORRIDOR_POINTS, type ProviderRouteRequest } from "./route-provider";
import { MAX_SKETCH_REQUEST_ANCHORS } from "@/domain/sketch/types";

/** A stop this close to the ride is on it. */
const ON_THE_RIDE_METERS = 60;
/** The way to a stop leaves the ride this much earlier than it is away, and never less than the least. */
const LEAVE_FACTOR = 1.2;
const LEAVE_LEAST_METERS = 500;
/** Past this a stop is somewhere else, and the ride is planned around it instead. */
const MAX_AWAY_METERS = 8_000;
const MAX_LONGER = 1.35;
/** Via points this close to a stop would only fight it over which side of the road to use. */
const CLEAR_OF_STOP_METERS = 200;

/** Asks the router for a way through three points: off the ride, the stop, back on. */
export type WayThrough = (from: Coordinate, stop: Coordinate, to: Coordinate) => Promise<readonly Coordinate[] | null>;

export interface RideWithStops {
  readonly line: readonly Coordinate[];
  /** How far along `line` each stop is, in the ride's order. */
  readonly stopsAlong: readonly number[];
}

/** The ride's own line, led off to each stop and back; `null` when the stops ask for another ride. */
export async function rideWithStops(line: readonly Coordinate[], stops: readonly Coordinate[], wayThrough: WayThrough): Promise<RideWithStops | null> {
  if (line.length < 2) return null;
  const total = cumulativeMeters(line).at(-1) ?? 0;
  const index = createLineIndex(line);
  const woven: Coordinate[] = [];
  const at: number[] = [];
  let cursor = 0;
  const ride = (to: number): void => { woven.push(...sliceLineByAlong(line, cursor, to)); cursor = to; };
  for (const stop of stops) {
    const hit = index.nearest(stop, cursor);
    if (hit.distanceMeters > MAX_AWAY_METERS) return null;
    if (hit.distanceMeters <= ON_THE_RIDE_METERS) {
      ride(hit.alongMeters);
      at.push(woven.length - 1);
      continue;
    }
    const reach = Math.max(LEAVE_LEAST_METERS, hit.distanceMeters * LEAVE_FACTOR);
    ride(Math.max(cursor, hit.alongMeters - reach));
    const back = Math.min(total, hit.alongMeters + reach);
    const from = woven[woven.length - 1];
    const to = sliceLineByAlong(line, back, total)[0];
    if (from === undefined || to === undefined) return null;
    const way = await wayThrough(from, stop, to);
    if (way === null || way.length < 2) return null;
    const visit = createLineIndex(way).nearest(stop, 0).alongMeters;
    woven.push(...sliceLineByAlong(way, 0, visit));
    at.push(woven.length - 1);
    woven.push(...sliceLineByAlong(way, visit, Number.POSITIVE_INFINITY));
    cursor = back;
  }
  ride(total);
  const along = cumulativeMeters(woven);
  if ((along.at(-1) ?? 0) > total * MAX_LONGER) return null;
  return { line: woven, stopsAlong: at.map((vertex) => along[vertex] ?? 0) };
}

/** The same request for one fixed ride: no loop to look for, and one answer. */
export function fixedRequest(request: ProviderRouteRequest): ProviderRouteRequest {
  const fixed: { -readonly [Key in keyof ProviderRouteRequest]: ProviderRouteRequest[Key] } = { ...request, options: { ...request.options, includeAlternatives: false } };
  delete fixed.discovery;
  delete fixed.keepLine;
  return fixed;
}

/** The request that follows `ride`: a drawn route's anchors and band, with the stops visited in their places. */
export function followRideRequest(request: ProviderRouteRequest, ride: RideWithStops): ProviderRouteRequest {
  const anchors = shapeAwareSketchAnchors(ride.line, { maxAnchors: MAX_SKETCH_REQUEST_ANCHORS })
    .filter((anchor, index, all) => index === 0 || index === all.length - 1 || ride.stopsAlong.every((along) => Math.abs(along - anchor.alongMeters) > CLEAR_OF_STOP_METERS));
  return {
    ...fixedRequest(request),
    sketch: {
      anchors: anchors.map((anchor) => anchor.at),
      stopsAfter: ride.stopsAlong.map((along) => anchors.filter((anchor, index) => index < anchors.length - 1 && anchor.alongMeters <= along).length),
      corridor: resampleSketchCorridor(ride.line, MAX_PROVIDER_SKETCH_CORRIDOR_POINTS),
      endpointPolicy: "preserve-existing",
      nearLoop: false,
      topologyHints: [],
      derivedEndpoints: null,
    },
  };
}

/** Cutting one dead end off can bare the shorter one it branched from. */
const MAX_CUTS = 3;

/**
 * The ride's line with every dead-end road it rides down and back left off;
 * `null` when there is none, or when cutting does not clear them.
 */
export function rideWithoutDeadEnds(line: readonly Coordinate[]): readonly Coordinate[] | null {
  let rest = line;
  for (let cut = 0; cut <= MAX_CUTS; cut += 1) {
    const spurs = findDeadEndSpurs(rest);
    if (spurs.length === 0) return cut === 0 || rest.length < 2 ? null : rest;
    const kept: Coordinate[] = [];
    let cursor = 0;
    for (const { turnaroundMeters, oneWayMeters } of spurs) {
      const leave = turnaroundMeters - oneWayMeters;
      if (leave > cursor) kept.push(...sliceLineByAlong(rest, cursor, leave));
      cursor = Math.max(cursor, turnaroundMeters + oneWayMeters);
    }
    kept.push(...sliceLineByAlong(rest, cursor, Number.POSITIVE_INFINITY));
    rest = kept;
  }
  return null;
}
