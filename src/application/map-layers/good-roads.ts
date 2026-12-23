/**
 * The twisty roads worth riding from here, for a rider who has no road in mind:
 * the catalogue's own named roads, nearer and bendier and longer ones first.
 * It only sorts what the `great-roads` layer already knows.
 */

import { haversineMeters, lineLengthMeters, METERS_PER_MILE } from "./along";
import type { InfoFeature, LngLat, MapLayerBounds } from "./types";

export interface GoodRoad {
  readonly id: string;
  readonly name: string;
  /** "Twisty · 4.1 mi", as its card on the map says. */
  readonly detail: string | null;
  readonly line: readonly LngLat[];
  /** To the nearest point of the road, as the crow flies. */
  readonly awayMeters: number;
}

/** Shorter than this a road is over before it is worth the way there: often an estate's own loop. */
const SHORTEST_MILES = 1.25;
/** Longer than this a road is no better a reason to go. */
const LONG_ENOUGH_MILES = 6;
/** A road this far off is worth half of one at the door. */
const HALF_WORTH_MILES = 8;
/** What the layer calls a road the map has no name for: nothing to ask for by name. */
const NAMELESS = "Twisty road";

export function boundsAround([lon, lat]: LngLat, meters: number): MapLayerBounds {
  const dLat = meters / 111_320;
  const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return { west: lon - dLon, south: lat - dLat, east: lon + dLon, north: lat + dLat };
}

/** Up to `count` named roads within `reachMeters` of `from`, best first, each name once. `skip`: names already in the ride. */
export function goodRoadsNear(features: readonly InfoFeature[], from: LngLat, reachMeters: number, count: number, skip: readonly string[] = []): readonly GoodRoad[] {
  const seen = new Set([NAMELESS, ...skip]);
  return features
    .flatMap((feature) => {
      if (feature.layerId !== "great-roads" || feature.geometry.type !== "LineString" || feature.weight === null) return [];
      const line = feature.geometry.coordinates;
      const awayMeters = line.reduce((least, point) => Math.min(least, haversineMeters(from, point)), Infinity);
      const miles = lineLengthMeters(line) / METERS_PER_MILE;
      if (miles < SHORTEST_MILES || awayMeters > reachMeters) return [];
      const worth = (feature.weight * Math.min(LONG_ENOUGH_MILES, miles)) / (1 + awayMeters / METERS_PER_MILE / HALF_WORTH_MILES);
      return [{ worth, road: { id: feature.id, name: feature.name, detail: feature.detail, line, awayMeters } }];
    })
    .sort((a, b) => b.worth - a.worth)
    .filter(({ road }) => !seen.has(road.name) && seen.add(road.name))
    .slice(0, count)
    .map(({ road }) => road);
}
