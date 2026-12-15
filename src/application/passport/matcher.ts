/**
 * The passport matcher: pure geometry, no clock, no network.
 *
 * `stampTraces` finds, for each place, the first recorded ride that passed
 * within its collection's radius. `placesAlongRoute` does the same question for
 * a planned line. Distance is point-to-segment (a ride that passes between two
 * fixes still stamps), and a grid over the places keeps a long track cheap: each
 * segment only looks at the few cells it touches.
 */

import { collectionRadiusMeters, PASSPORT_MAX_RADIUS_METERS } from "./collections";
import type { PassportPlace, PassportStamp, PassportTrace } from "./types";

const EARTH_RADIUS_METERS = 6_371_008.8;
const METERS_PER_DEGREE = (Math.PI * EARTH_RADIUS_METERS) / 180;
const CELL_DEGREES = 0.02;

/**
 * A recorded segment longer than this is a gap in the GPS signal (a tunnel, a
 * phone that slept), not a road. The straight jump across it proves nothing.
 */
export const PASSPORT_GAP_METERS = 2_000;

interface Point {
  readonly lon: number;
  readonly lat: number;
}

interface PlaceIndex {
  readonly places: readonly PassportPlace[];
  readonly cells: ReadonlyMap<string, readonly number[]>;
}

const cellKey = (x: number, y: number): string => `${x}:${y}`;

function validPoint(point: Point): boolean {
  return Number.isFinite(point.lon) && Math.abs(point.lon) <= 180 && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90;
}

function buildIndex(places: readonly PassportPlace[]): PlaceIndex {
  const cells = new Map<string, number[]>();
  places.forEach((place, index) => {
    if (!validPoint(place)) return;
    const key = cellKey(Math.floor(place.lon / CELL_DEGREES), Math.floor(place.lat / CELL_DEGREES));
    const cell = cells.get(key);
    if (cell === undefined) cells.set(key, [index]);
    else cell.push(index);
  });
  return { places, cells };
}

const indexCache = new WeakMap<readonly PassportPlace[], PlaceIndex>();
function indexOf(places: readonly PassportPlace[]): PlaceIndex {
  let index = indexCache.get(places);
  if (index === undefined) {
    index = buildIndex(places);
    indexCache.set(places, index);
  }
  return index;
}

/** Metres from `place` to the segment a-b, on a flat projection around the place. */
function distanceToSegmentMeters(place: Point, a: Point, b: Point): number {
  const cosLat = Math.cos((place.lat * Math.PI) / 180);
  const ax = (a.lon - place.lon) * cosLat * METERS_PER_DEGREE;
  const ay = (a.lat - place.lat) * METERS_PER_DEGREE;
  const bx = (b.lon - place.lon) * cosLat * METERS_PER_DEGREE;
  const by = (b.lat - place.lat) * METERS_PER_DEGREE;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

function segmentLengthMeters(a: Point, b: Point): number {
  const cosLat = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((b.lon - a.lon) * cosLat * METERS_PER_DEGREE, (b.lat - a.lat) * METERS_PER_DEGREE);
}

/**
 * Calls `visit` with every (place, segment) pair whose distance is inside the
 * place's radius. `visit` returns true when it is done with that place for this
 * line, so the walk does not test it again.
 */
function walkLine(
  index: PlaceIndex,
  line: readonly Point[],
  maxSegmentMeters: number,
  visit: (placeIndex: number, segmentIndex: number) => boolean,
  skip: (placeIndex: number) => boolean,
): void {
  if (index.cells.size === 0) return;
  const padLat = PASSPORT_MAX_RADIUS_METERS / METERS_PER_DEGREE;
  const done = new Set<number>();
  for (let i = 0; i < line.length - 1; i += 1) {
    const a = line[i]!;
    const b = line[i + 1]!;
    if (!validPoint(a) || !validPoint(b)) continue;
    if (segmentLengthMeters(a, b) > maxSegmentMeters) continue;
    const padLon = padLat / Math.max(0.2, Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180));
    const x0 = Math.floor((Math.min(a.lon, b.lon) - padLon) / CELL_DEGREES);
    const x1 = Math.floor((Math.max(a.lon, b.lon) + padLon) / CELL_DEGREES);
    const y0 = Math.floor((Math.min(a.lat, b.lat) - padLat) / CELL_DEGREES);
    const y1 = Math.floor((Math.max(a.lat, b.lat) + padLat) / CELL_DEGREES);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        const cell = index.cells.get(cellKey(x, y));
        if (cell === undefined) continue;
        for (const placeIndex of cell) {
          if (done.has(placeIndex) || skip(placeIndex)) continue;
          const place = index.places[placeIndex]!;
          if (distanceToSegmentMeters(place, a, b) > collectionRadiusMeters(place.collection)) continue;
          if (visit(placeIndex, i)) done.add(placeIndex);
        }
      }
    }
  }
}

function timeOf(trace: PassportTrace): number {
  return Date.parse(trace.riddenAt);
}

/**
 * Stamps earned by recorded rides. The first ride to pass a place (oldest
 * `riddenAt`, ties by ride id) owns its stamp. A trace without a valid time, or
 * with fewer than two points, stamps nothing.
 */
export function stampTraces(places: readonly PassportPlace[], traces: readonly PassportTrace[]): readonly PassportStamp[] {
  const index = indexOf(places);
  const ordered = traces
    .filter((trace) => Number.isFinite(timeOf(trace)) && trace.geometry.length >= 2)
    .sort((left, right) => timeOf(left) - timeOf(right) || left.rideId.localeCompare(right.rideId));
  const stamped = new Map<number, PassportStamp>();
  for (const trace of ordered) {
    walkLine(
      index,
      trace.geometry,
      PASSPORT_GAP_METERS,
      (placeIndex) => {
        stamped.set(placeIndex, { placeId: index.places[placeIndex]!.id, rideId: trace.rideId, stampedAt: trace.riddenAt });
        return true;
      },
      (placeIndex) => stamped.has(placeIndex),
    );
  }
  return [...stamped.values()];
}

export interface PlacesAlongRoute {
  /** On the line and not yet stamped, in the order the line reaches them. */
  readonly fresh: readonly PassportPlace[];
  /** On the line and already stamped, in the order the line reaches them. */
  readonly stamped: readonly PassportPlace[];
}

/** Passport places within their radius of a planned line, split by the rider's stamps. */
export function placesAlongRoute(
  places: readonly PassportPlace[],
  line: readonly Point[],
  stamps: readonly Pick<PassportStamp, "placeId">[],
): PlacesAlongRoute {
  const index = indexOf(places);
  const have = new Set(stamps.map((stamp) => stamp.placeId));
  const reached = new Map<number, number>();
  // A planned line is the router's own, so a long segment is a straight road, not a gap.
  walkLine(
    index,
    line,
    Number.POSITIVE_INFINITY,
    (placeIndex, segmentIndex) => {
      reached.set(placeIndex, segmentIndex);
      return true;
    },
    () => false,
  );
  const inOrder = [...reached.entries()].sort((left, right) => left[1] - right[1] || left[0] - right[0]).map(([placeIndex]) => index.places[placeIndex]!);
  return {
    fresh: inOrder.filter((place) => !have.has(place.id)),
    stamped: inOrder.filter((place) => have.has(place.id)),
  };
}
