/**
 * The next turn, drawn on the road itself: a short stretch of the ride's own line
 * through the junction, which the map paints as one white arrow. A rider sees
 * which way out of the junction is theirs without matching the card's little
 * arrow to the roads on the map.
 *
 * Pure: the geometry is the line's own, so the arrow can never point down a road
 * the ride does not take.
 */

import { haversine } from "@/domain/geometry/analysis";
import { bearingBetween } from "@/application/map/ride-camera";
import type { Coordinate } from "@/domain/ride/types";

/** How much of the road before and after the junction the arrow covers. */
export const TURN_BEFORE_METERS = 38;
export const TURN_AFTER_METERS = 44;
/** Shorter than this after the junction there is no way out to point along. */
const TURN_LEAST_AFTER_METERS = 12;

/** A turn is read over this much road on each side, and bends at least this much. */
const ANGLE_METERS = 18;
const TURN_LEAST_DEGREES = 20;

/** The point `meters` from `index`, going `step` along the line, and the vertices on the way. */
function walk(line: readonly Coordinate[], index: number, step: 1 | -1, meters: number): { readonly points: readonly Coordinate[]; readonly walked: number } {
  const points: Coordinate[] = [];
  let walked = 0;
  for (let at = index; line[at + step] !== undefined; at += step) {
    const from = line[at]!;
    const to = line[at + step]!;
    const length = haversine(from, to);
    if (walked + length >= meters) {
      const share = length === 0 ? 0 : (meters - walked) / length;
      points.push({ lat: from.lat + (to.lat - from.lat) * share, lon: from.lon + (to.lon - from.lon) * share });
      return { points, walked: meters };
    }
    walked += length;
    points.push(to);
  }
  return { points, walked };
}

/**
 * The arrow's line through the junction at `index`, in travel order, or `null` when
 * nothing is left to point along. With another turn right behind it (`nextIndex`)
 * the arrow ends before that one: its head must name this road, not the one after.
 */
export function turnOnRoad(line: readonly Coordinate[], index: number, nextIndex: number | null = null): readonly Coordinate[] | null {
  const corner = line[index];
  if (corner === undefined) return null;
  const between = nextIndex === null ? Infinity : lineLength(line.slice(index, nextIndex + 1));
  const after = walk(line, index, 1, Math.min(TURN_AFTER_METERS, between * 0.8));
  if (after.walked < TURN_LEAST_AFTER_METERS) return null;
  const before = walk(line, index, -1, TURN_BEFORE_METERS);
  // An instruction where the road simply goes on: an arrow there would invent a turn.
  const [from, to] = [walk(line, index, -1, ANGLE_METERS).points.at(-1), walk(line, index, 1, ANGLE_METERS).points.at(-1)];
  if (from !== undefined && to !== undefined && bendAt(from, corner, to) < TURN_LEAST_DEGREES) return null;
  return smoothLine([...before.points].reverse().concat(corner, after.points));
}

const lineLength = (line: readonly Coordinate[]): number => line.reduce((sum, point, at) => (at === 0 ? 0 : sum + haversine(line[at - 1]!, point)), 0);

/** How far the line bends at `corner`, in degrees. */
function bendAt(before: Coordinate, corner: Coordinate, after: Coordinate): number {
  return Math.abs(((bearingBetween(corner, after) - bearingBetween(before, corner) + 540) % 360) - 180);
}

/** Straighter than this, a joint does not show. */
const CORNER_DEGREES = 4;

/** A corner is rounded over at most this much of the road on each side of it. */
const ROUND_METERS = 7;

/**
 * The same line with its corners rounded, the way a wheel takes them. Each corner
 * is cut twice, never more than {@link ROUND_METERS} away from it, so the line
 * stays on its road; both ends stay exactly where they were.
 */
export function smoothLine(line: readonly Coordinate[]): readonly Coordinate[] {
  let current = line;
  for (const reach of [ROUND_METERS, ROUND_METERS / 2.5]) {
    if (current.length < 3) return current;
    const next: Coordinate[] = [current[0]!];
    for (let at = 1; at + 1 < current.length; at += 1) {
      const corner = current[at]!;
      if (bendAt(current[at - 1]!, corner, current[at + 1]!) < CORNER_DEGREES) { next.push(corner); continue; }
      for (const other of [current[at - 1]!, current[at + 1]!]) {
        const length = haversine(corner, other);
        const share = length === 0 ? 0 : Math.min(0.3, reach / length);
        next.push({ lat: corner.lat + (other.lat - corner.lat) * share, lon: corner.lon + (other.lon - corner.lon) * share });
      }
    }
    next.push(current[current.length - 1]!);
    current = next;
  }
  return current;
}
