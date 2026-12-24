/**
 * The good road worth turning for in Free Ride.
 *
 * The rated roads the map already shows (`great-roads`, `gravel`), narrowed to
 * the ones a rider could turn onto from here without going back on themselves.
 * This only chooses what to ask the router about: it says nothing about whether
 * a road is open or allowed. The routed answer has to use the road, and the
 * normal ride constraints still apply to it.
 */

import { haversine, pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import { bearingBetween } from "@/application/map/ride-camera";
import { METERS_PER_MILE } from "@/application/map-layers/along";
import type { InfoFeature } from "@/application/map-layers/types";
import type { Coordinate } from "@/domain/ride/types";

export interface GoodRoadAhead {
  readonly id: string;
  /** `null` when the map's list has no name for it; the routed way there may. */
  readonly name: string | null;
  /** "Twisty · 4.1 mi": how the road rides, and how much of it is left from where the rider joins. */
  readonly detail: string;
  /** The road from where the rider would join it, in the direction they would ride it. */
  readonly line: readonly Coordinate[];
  readonly lengthMeters: number;
  readonly awayMeters: number;
}

/** Shorter than this and a road is over before it was worth turning for. */
const SHORTEST_METERS = 1.25 * METERS_PER_MILE;
/** Dirt comes in shorter pieces around here, and a rider who wants it takes them. */
const SHORTEST_GRAVEL_METERS = 0.7 * METERS_PER_MILE;
/** Longer than this a road is no better a reason to turn. */
const LONG_ENOUGH_METERS = 6 * METERS_PER_MILE;
/** Nearer than this there is no time to read the card; the rider may be on it already. */
const NEAREST_METERS = 350;
const FARTHEST_METERS = 7 * METERS_PER_MILE;
/** Past a mile off, getting there may take this many times the road itself: nobody rides five miles for one. */
const NEAR_ANYWAY_METERS = METERS_PER_MILE;
const LONGEST_WAY_PER_ROAD = 1.25;
/** A road this far off is worth half of one at the next corner. */
const HALF_WORTH_METERS = 3 * METERS_PER_MILE;
/** Ahead, or a turn off to the side: never back the way the rider came. */
const AHEAD_DEGREES = 65;
/** What the layer calls a road the map has no name for. */
const NAMELESS = new Set(["Twisty road", "Gravel road", "Dirt road", "Back road with dirt", ""]);

export function angleBetween(left: number, right: number): number {
  return Math.abs(((left - right + 540) % 360) - 180);
}

function lengthOf(line: readonly Coordinate[]): number {
  let meters = 0;
  for (let index = 1; index < line.length; index += 1) meters += haversine(line[index - 1]!, line[index]!);
  return meters;
}

/** Best first. `passed` holds the names (or ids) of roads the rider was already shown. */
export function goodRoadsAhead(
  features: readonly InfoFeature[],
  here: Coordinate,
  headingDegrees: number,
  passed: ReadonlySet<string>,
): readonly GoodRoadAhead[] {
  const best = new Map<string, { readonly worth: number; readonly road: GoodRoadAhead }>();
  for (const feature of features) {
    if (feature.geometry.type !== "LineString" || feature.weight === null) continue;
    const name = NAMELESS.has(feature.name) ? null : feature.name;
    const key = name ?? feature.id;
    if (passed.has(key)) continue;
    const whole = feature.geometry.coordinates.map(([lon, lat]) => ({ lon, lat }));
    let join = 0;
    for (let index = 1; index < whole.length; index += 1) {
      if (haversine(here, whole[index]!) < haversine(here, whole[join]!)) join = index;
    }
    // Joined in the middle, a road is ridden the longer way out.
    const onward = whole.slice(join);
    const back = whole.slice(0, join + 1).reverse();
    const line = lengthOf(onward) >= lengthOf(back) ? onward : back;
    const entry = line[0];
    if (entry === undefined) continue;
    const lengthMeters = lengthOf(line);
    const awayMeters = haversine(here, entry);
    if (
      lengthMeters < (feature.layerId === "gravel" ? SHORTEST_GRAVEL_METERS : SHORTEST_METERS) || awayMeters < NEAREST_METERS || awayMeters > FARTHEST_METERS ||
      awayMeters > Math.max(NEAR_ANYWAY_METERS, lengthMeters * LONGEST_WAY_PER_ROAD) ||
      angleBetween(bearingBetween(here, entry), headingDegrees) > AHEAD_DEGREES
    ) continue;
    // The two lists are rated on their own scales: bends to about 1,500, gravel to 1.
    const rating = feature.layerId === "gravel" ? 0.6 + 0.4 * Math.min(1, Math.max(0, feature.weight)) : Math.min(1.25, feature.weight / 1_200);
    const worth = (rating * Math.min(LONG_ENOUGH_METERS, lengthMeters)) / (1 + awayMeters / HALF_WORTH_METERS);
    if ((best.get(key)?.worth ?? 0) >= worth) continue;
    const words = feature.layerId === "gravel" ? "Gravel" : feature.detail?.split(" · ")[0] ?? "Twisty";
    best.set(key, {
      worth,
      road: {
        id: feature.id, name, line, lengthMeters, awayMeters,
        detail: `${words} · ${(lengthMeters / METERS_PER_MILE).toFixed(1)} mi`,
      },
    });
  }
  return [...best.values()].sort((a, b) => b.worth - a.worth).map(({ road }) => road);
}

/**
 * How much of `road` a routed line really rides, in the road's own direction.
 * Touching it, or riding it backwards, is not riding it: the match never moves
 * back along the route.
 */
export function shareRidden(route: readonly Coordinate[], road: readonly Coordinate[]): number {
  if (route.length < 2 || road.length < 2) return 0;
  const every = 120;
  const near = 140;
  const samples: Coordinate[] = [road[0]!];
  let carry = 0;
  for (let index = 1; index < road.length; index += 1) {
    const from = road[index - 1]!;
    const to = road[index]!;
    const meters = haversine(from, to);
    let at = every - carry;
    for (; at < meters; at += every) {
      const share = at / meters;
      samples.push({ lon: from.lon + (to.lon - from.lon) * share, lat: from.lat + (to.lat - from.lat) * share });
    }
    carry = meters - (at - every);
  }
  samples.push(road.at(-1)!);
  // Matched by distance along the route, not by segment: one long straight segment can be ridden either way.
  const starts = [0];
  for (let index = 1; index < route.length; index += 1) starts.push(starts[index - 1]! + haversine(route[index - 1]!, route[index]!));
  let cursor = 0;
  let along = 0;
  let ridden = 0;
  for (const sample of samples) {
    for (let index = cursor; index + 1 < route.length; index += 1) {
      const from = route[index]!;
      const to = route[index + 1]!;
      if (pointToSegmentDistanceMeters(sample, from, to) > near) continue;
      const at = starts[index]! + shareAlong(sample, from, to) * (starts[index + 1]! - starts[index]!);
      if (at < along - every / 2) continue;
      cursor = index;
      along = Math.max(along, at);
      ridden += 1;
      break;
    }
  }
  return ridden / samples.length;
}

/** Where between `from` and `to` (0 to 1) the point nearest `point` is. */
function shareAlong(point: Coordinate, from: Coordinate, to: Coordinate): number {
  const squash = Math.cos((from.lat * Math.PI) / 180);
  const dx = (to.lon - from.lon) * squash;
  const dy = to.lat - from.lat;
  const size = dx * dx + dy * dy;
  if (size === 0) return 0;
  return Math.max(0, Math.min(1, ((point.lon - from.lon) * squash * dx + (point.lat - from.lat) * dy) / size));
}
