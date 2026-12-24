/**
 * Does a route actually ride a record's road? Route-corridor matching for
 * road-authority records (§6 lane A): one spatial pass per candidate over an
 * already-fetched snapshot, never a remote call per route point (§11).
 *
 * `traverses` means the route runs along the record's line for a real
 * distance, which is the only match strong enough for a hard gate. Passing
 * near a point, or crossing a line, is at most `touches`.
 */

import { haversine, pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import type { BoundingBox, RoadAuthorityGeometry } from "./types";

/** A route point within this of a record's line rides that road. */
const ON_ROAD_METERS = 20;
/** A point record this close to the route is on it. */
const NEAR_POINT_METERS = 30;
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
/**
 * Grid squares of about 110 m by 85 m: every distance asked about is far
 * smaller, so whatever is near enough lies in a point's own square or one beside it.
 */
const CELL_DEGREES = 0.001;
/** One number per square; the world is 360,000 squares around. */
const ROW = 1_000_000;

export interface RouteMatch {
  readonly strength: "traverses" | "touches" | "none";
  /** Length of the record's line the route runs along. */
  readonly overlapMeters: number;
}

export interface RouteIndex {
  readonly box: BoundingBox;
  /** Whether the route passes within `meters` of a point. For road-width distances, up to 40 m. */
  passesWithin(point: Coordinate, meters: number): boolean;
}

export function boundingBoxOf(points: readonly Coordinate[]): BoundingBox {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    west = Math.min(west, point.lon);
    south = Math.min(south, point.lat);
    east = Math.max(east, point.lon);
    north = Math.max(north, point.lat);
  }
  return { west, south, east, north };
}

export function boxesIntersect(left: BoundingBox, right: BoundingBox): boolean {
  return left.west <= right.east && right.west <= left.east && left.south <= right.north && right.south <= left.north;
}

/** Grows a box by about `meters` on every side. */
export function padBox(box: BoundingBox, meters: number): BoundingBox {
  const latDegrees = meters / 111_320;
  const midLat = ((box.south + box.north) / 2) * Math.PI / 180;
  const lonDegrees = meters / (111_320 * Math.max(0.2, Math.cos(midLat)));
  return {
    west: box.west - lonDegrees,
    south: box.south - latDegrees,
    east: box.east + lonDegrees,
    north: box.north + latDegrees,
  };
}

/** A grid over the route's segments, so each lookup scans only its neighborhood. */
export function indexRoute(geometry: readonly Coordinate[]): RouteIndex {
  const cells = new Map<number, number[]>();
  const cell = (degrees: number): number => Math.floor(degrees / CELL_DEGREES);
  const add = (x: number, y: number, segment: number): void => {
    const key = x * ROW + y;
    const list = cells.get(key);
    if (list === undefined) cells.set(key, [segment]);
    else if (list.at(-1) !== segment) list.push(segment);
  };
  for (let index = 1; index < geometry.length; index += 1) {
    const start = geometry[index - 1]!;
    const end = geometry[index]!;
    // Column by column along the segment, so a long diagonal fills the squares it crosses and not its whole box.
    const [left, right] = start.lon <= end.lon ? [start, end] : [end, start];
    const upright = right.lon === left.lon;
    const rise = upright ? 0 : (right.lat - left.lat) / (right.lon - left.lon);
    for (let x = cell(left.lon); x <= cell(right.lon); x += 1) {
      const from = upright ? left.lat : left.lat + rise * (Math.max(left.lon, x * CELL_DEGREES) - left.lon);
      const to = upright ? right.lat : left.lat + rise * (Math.min(right.lon, (x + 1) * CELL_DEGREES) - left.lon);
      for (let y = cell(Math.min(from, to)); y <= cell(Math.max(from, to)); y += 1) add(x, y, index);
    }
  }
  const single = geometry.length === 1 ? geometry[0] : undefined;
  return {
    box: boundingBoxOf(geometry),
    passesWithin(point, meters) {
      if (single !== undefined) return haversine(point, single) <= meters;
      const x = cell(point.lon);
      const y = cell(point.lat);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (const segment of cells.get((x + dx) * ROW + y + dy) ?? []) {
            if (pointToSegmentDistanceMeters(point, geometry[segment - 1]!, geometry[segment]!) <= meters) return true;
          }
        }
      }
      return false;
    },
  };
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
