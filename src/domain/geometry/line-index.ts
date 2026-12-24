/** A line laid on a grid, so "does it pass here?" looks only next door. */

import type { Coordinate } from "@/domain/ride/types";

import { haversine, pointToSegmentDistanceMeters } from "./analysis";

/**
 * Grid squares of about 110 m by 85 m: every distance asked about is far
 * smaller, so whatever is near enough lies in a point's own square or one beside it.
 */
const CELL_DEGREES = 0.001;
/** One number per square; the world is 360,000 squares around. */
const ROW = 1_000_000;

export interface BoundingBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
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
