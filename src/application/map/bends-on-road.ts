/**
 * The next tight bends, marked on the road itself: a stripe along the outside of
 * each bend, doubled where it is a hairpin, the way a race track paints its kerbs.
 * A rider sees which bend is the sharp one while it is still ahead, on the map,
 * without a number to read.
 *
 * Pure: the stripe is the ride's own line, cut where the bend begins and ends.
 */

import type { MapBendMark } from "@/application/map/types";
import type { Bend } from "@/application/ride-session/curves-ahead";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import { smoothLine } from "./turn-on-road";

/** The map shows about this much road ahead; marks beyond it would only be redrawn. */
export const BEND_MARKS_AHEAD_METERS = 1200;
export const BEND_MARKS_MOST = 5;

/** The bends to mark from `alongMeters`: still ahead or being ridden, nearest first. */
export function bendsToMark(bends: readonly Bend[], alongMeters: number): readonly Bend[] {
  return bends.filter((bend) => bend.endMeters > alongMeters && bend.startMeters < alongMeters + BEND_MARKS_AHEAD_METERS).slice(0, BEND_MARKS_MOST);
}

/** The line between two distances along it. */
function cut(line: readonly Coordinate[], startMeters: number, endMeters: number): readonly Coordinate[] {
  const out: Coordinate[] = [];
  let walked = 0;
  for (let at = 1; at < line.length && walked < endMeters; at += 1) {
    const from = line[at - 1]!;
    const to = line[at]!;
    const length = haversine(from, to);
    if (length === 0) continue;
    const point = (meters: number): Coordinate => {
      const share = (meters - walked) / length;
      return { lat: from.lat + (to.lat - from.lat) * share, lon: from.lon + (to.lon - from.lon) * share };
    };
    if (walked + length > startMeters) {
      if (out.length === 0) out.push(point(Math.max(startMeters, walked)));
      out.push(walked + length > endMeters ? point(endMeters) : to);
    }
    walked += length;
  }
  return out;
}

export function bendMarks(line: readonly Coordinate[], bends: readonly Bend[]): readonly MapBendMark[] {
  // Cut from the line as it is drawn, corners rounded, so the stripe lies along it.
  return bends.flatMap((bend) => {
    const geometry = smoothLine(cut(line, bend.startMeters, bend.endMeters));
    return geometry.length < 2 ? [] : [{ geometry, outside: bend.direction === "right" ? "left" as const : "right" as const, hairpin: bend.severity === "hairpin" }];
  });
}
