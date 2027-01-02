/**
 * Good roads a trip from A to B could swing through, chosen from the prize
 * index before the engine is asked (no router calls). A point-to-point search
 * only weighs the roads near its own line: the best bends or dirt a few miles
 * aside are never looked at. As with a loop's directions
 * (`prize-loop-headings`), this says where to look and nothing more: the
 * engine still builds the line, and the pick still holds it to the ride
 * budget and every hard gate.
 */

import type { Coordinate } from "@/domain/ride/types";
import { prizeCellOf, PRIZE_CELL_LAT_DEGREES, PRIZE_CELL_LON_DEGREES, type PrizeIndexPort } from "@/application/roads/prize-index";
import { corridorOf, kmBetween, openness, prizeNear } from "./prize-loop-headings";

/** Shorter trips have no room for a detour worth the name. */
const MIN_TRIP_KM = 8;
/** Two points change little of a longer one, and weighing them holds the server for half a second. */
const MAX_TRIP_KM = 130;
/** An anchor this near an end is the end. */
const MIN_ANCHOR_KM = 2;
const ANCHOR_SPACING_KM = 3;
const MAX_ANCHORS = 40;
/** Two ways whose anchors all lie this close are one way. */
const SAME_WAY_KM = 5;
/** A way that crosses more empty country than this is not a ride. */
const MAX_EMPTY_SHARE = 0.25;
/**
 * How long each asked way may be, in straight lines, against the trip itself.
 * Short on purpose: the good roads are far slower than the quickest way, so a
 * line 17% longer already takes half as long again (20 trips measured
 * 2027-01-02; 30% longer never fitted any ride budget).
 */
export const DETOUR_LENGTHS = [1.17, 1.09] as const;

export interface PrizeTripInput {
  readonly index: PrizeIndexPort;
  readonly origin: Coordinate;
  readonly destination: Coordinate;
  readonly kind: "dirt" | "curvy";
}

/** At most one way per entry of {@link DETOUR_LENGTHS}: the points to pass, in riding order. */
export function prizeTripDetours({ index, origin, destination, kind }: PrizeTripInput): readonly (readonly Coordinate[])[] {
  const direct = kmBetween(origin, destination);
  if (!index.availability().available || direct < MIN_TRIP_KM || direct > MAX_TRIP_KM) return [];
  const longest = direct * DETOUR_LENGTHS[0];

  // Every anchor inside the ellipse the longest way allows, the strongest first.
  const reach = (longest - direct) / 2 + Math.sqrt(longest ** 2 - direct ** 2) / 2;
  const padLat = reach / 111.2;
  const padLon = reach / (111.32 * Math.max(0.2, Math.cos((origin.lat * Math.PI) / 180)));
  const [lowRow, lowColumn] = prizeCellOf({ lat: Math.min(origin.lat, destination.lat) - padLat, lon: Math.min(origin.lon, destination.lon) - padLon });
  const rows = Math.ceil((Math.abs(origin.lat - destination.lat) + 2 * padLat) / PRIZE_CELL_LAT_DEGREES);
  const columns = Math.ceil((Math.abs(origin.lon - destination.lon) + 2 * padLon) / PRIZE_CELL_LON_DEGREES);
  const found: { readonly point: Coordinate; readonly prize: number; readonly from: number; readonly to: number }[] = [];
  for (let row = lowRow; row <= lowRow + rows; row += 1) {
    for (let column = lowColumn; column <= lowColumn + columns; column += 1) {
      const cell = index.cellAt(row, column);
      const point = kind === "dirt" ? cell?.dirtAnchor : cell?.curvyAnchor;
      if (point === undefined) continue;
      const [from, to] = [kmBetween(origin, point), kmBetween(point, destination)];
      if (from < MIN_ANCHOR_KM || to < MIN_ANCHOR_KM || from + to > longest) continue;
      found.push({ point, from, to, prize: prizeNear(index, point, kind) * openness(cell) });
    }
  }
  found.sort((a, b) => b.prize - a.prize);
  const anchors: typeof found = [];
  for (const anchor of found) {
    if (anchors.every((other) => kmBetween(other.point, anchor.point) > ANCHOR_SPACING_KM)) anchors.push(anchor);
    if (anchors.length >= MAX_ANCHORS) break;
  }

  // One anchor, or two passed in the order that is shorter.
  const ways: { readonly points: readonly Coordinate[]; readonly km: number; readonly score: number }[] = [];
  const consider = (points: readonly Coordinate[], km: number): void => {
    if (km > longest) return;
    const corridor = corridorOf(index, [origin, ...points, destination], kind);
    if (corridor.emptyShare > MAX_EMPTY_SHARE) return;
    const busyShare = corridor.road > 0 ? corridor.busy / corridor.road : 0;
    ways.push({ points, km, score: corridor.prize * (1 - 0.5 * busyShare) * (1 - corridor.emptyShare) * corridor.open });
  };
  anchors.forEach((first, at) => {
    consider([first.point], first.from + first.to);
    for (const second of anchors.slice(at + 1)) {
      const between = kmBetween(first.point, second.point);
      const [onward, back] = [first.from + between + second.to, second.from + between + first.to];
      consider(onward <= back ? [first.point, second.point] : [second.point, first.point], Math.min(onward, back));
    }
  });
  ways.sort((a, b) => b.score - a.score);

  const chosen: (readonly Coordinate[])[] = [];
  const same = (a: readonly Coordinate[], b: readonly Coordinate[]): boolean =>
    a.every((point) => b.some((other) => kmBetween(point, other) <= SAME_WAY_KM)) && b.every((point) => a.some((other) => kmBetween(point, other) <= SAME_WAY_KM));
  for (const length of DETOUR_LENGTHS) {
    const way = ways.find(({ points, km, score }) => score > 0 && km <= direct * length && !chosen.some((other) => same(points, other)));
    if (way !== undefined) chosen.push(way.points);
  }
  return chosen;
}
