/**
 * Does a route actually ride a record's road? Route-corridor matching for
 * road-authority records (§6 lane A): one spatial pass per candidate over an
 * already-fetched snapshot, never a remote call per route point (§11).
 *
 * `traverses` means the route runs along the record's line for a real
 * distance, which is the only match strong enough for a hard gate. Passing
 * near a point, or crossing a line, is at most `touches`.
 */

import { haversine } from "@/domain/geometry/analysis";
import { boundingBoxOf, boxesIntersect, padBox, type BoundingBox, type RouteIndex } from "@/domain/geometry/line-index";
import type { Coordinate } from "@/domain/ride/types";

import type { RoadAuthorityGeometry } from "./types";

/** A route point within this of a record's line rides that road. */
export const ON_ROAD_METERS = 20;
/** A point record this close to the route is on it. */
export const NEAR_POINT_METERS = 30;
/**
 * A designated road (game lands, state and national forest) counts as ridden
 * only this near and for this long. Pennsylvania's map draws a thousand closed
 * driveways of 40 to 150 m off open highways; taken for the highway they
 * blocked PA 949 to everyone (2026-12-23).
 */
const ON_DESIGNATED_METERS = 12;
const DESIGNATED_RIDDEN_METERS = 150;
/** Pieces of one road meet end to end. */
const JOINED_METERS = 5;
/** Record lines are sampled at most this far apart. */
const SAMPLE_METERS = 25;

export interface RouteMatch {
  readonly strength: "traverses" | "touches" | "none";
  /** Length of the record's line the route runs along. */
  readonly overlapMeters: number;
}

/** Records come from a shared snapshot and outlive the plan, so each box is worked out once. */
const recordBoxes = new WeakMap<readonly Coordinate[], BoundingBox>();
function recordBox(line: readonly Coordinate[]): BoundingBox {
  let box = recordBoxes.get(line);
  if (box === undefined) { box = padBox(boundingBoxOf(line), ON_ROAD_METERS); recordBoxes.set(line, box); }
  return box;
}

/** The record's line as evenly spaced samples, each standing for its share of length. */
function samples(line: readonly Coordinate[]): { readonly points: Coordinate[]; readonly lengthMeters: number } {
  const points: Coordinate[] = [];
  let lengthMeters = 0;
  if (line.length > 0) points.push(line[0]!);
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1]!;
    const end = line[index]!;
    const meters = haversine(start, end);
    lengthMeters += meters;
    const steps = Math.max(1, Math.ceil(meters / SAMPLE_METERS));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      points.push({ lon: start.lon + (end.lon - start.lon) * t, lat: start.lat + (end.lat - start.lat) * t });
    }
  }
  return { points, lengthMeters };
}

function overlap(route: RouteIndex, line: readonly Coordinate[], meters: number) {
  const { points, lengthMeters } = samples(line);
  const each = points.length <= 1 ? 0 : lengthMeters / (points.length - 1);
  let onRoad = 0;
  for (const point of points) if (route.passesWithin(point, meters)) onRoad += 1;
  return { onRoad, overlapMeters: Math.max(0, onRoad - 1) * each, lengthMeters };
}

export interface DesignatedRoad {
  /** Pieces add up only when they share this: one source, one rule. */
  readonly rule: string;
  readonly line: readonly Coordinate[];
}

/** Which designated roads the route rides, their joined pieces counted together. */
export function matchDesignated(route: RouteIndex, roads: readonly DesignatedRoad[]): readonly RouteMatch[] {
  const matches: RouteMatch[] = roads.map(() => ({ strength: "none", overlapMeters: 0 }));
  const ridden: { readonly index: number; readonly rule: string; readonly ends: readonly Coordinate[]; readonly meters: number }[] = [];
  roads.forEach(({ rule, line }, index) => {
    if (line.length < 2 || !boxesIntersect(recordBox(line), route.box)) return;
    const { overlapMeters } = overlap(route, line, ON_DESIGNATED_METERS);
    if (overlapMeters > 0) ridden.push({ index, rule, ends: [line[0]!, line.at(-1)!], meters: overlapMeters });
  });
  const left = new Set(ridden);
  for (const first of ridden) {
    if (!left.delete(first)) continue;
    const road = [first];
    // The list grows while it is walked: each piece brings the ones it meets.
    for (const piece of road) for (const other of left) {
      if (other.rule !== piece.rule || !piece.ends.some((end) => other.ends.some((start) => haversine(end, start) <= JOINED_METERS))) continue;
      left.delete(other);
      road.push(other);
    }
    const meters = road.reduce((sum, piece) => sum + piece.meters, 0);
    for (const piece of road) matches[piece.index] = { strength: meters >= DESIGNATED_RIDDEN_METERS ? "traverses" : "touches", overlapMeters: piece.meters };
  }
  return matches;
}

export function matchRecord(route: RouteIndex, geometry: RoadAuthorityGeometry): RouteMatch {
  if (geometry.type === "point") {
    const near = route.passesWithin(geometry.coordinate, geometry.withinMeters ?? NEAR_POINT_METERS);
    return { strength: near ? "touches" : "none", overlapMeters: 0 };
  }
  if (geometry.coordinates.length < 2) return { strength: "none", overlapMeters: 0 };
  if (!boxesIntersect(recordBox(geometry.coordinates), route.box)) {
    return { strength: "none", overlapMeters: 0 };
  }
  const { onRoad, overlapMeters, lengthMeters } = overlap(route, geometry.coordinates, ON_ROAD_METERS);
  if (onRoad === 0) return { strength: "none", overlapMeters: 0 };
  // Riding along it for a real distance, not crossing it at a junction.
  const needed = Math.max(40, Math.min(150, lengthMeters * 0.6));
  return { strength: overlapMeters >= needed ? "traverses" : "touches", overlapMeters };
}
