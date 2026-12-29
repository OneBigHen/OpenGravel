/**
 * How far along the leaves are, from the date, the latitude and the height: a
 * wood in January is not drawn in its summer leaves. It is the usual year of the
 * Mid-Atlantic, not a report from this wood, and says nothing about snow.
 */

import type { Coordinate } from "@/domain/ride/types";

/** Shares of winter, spring, summer and autumn, together 1. */
export type LeafSeason = readonly [winter: number, spring: number, summer: number, autumn: number];

export const IN_FULL_LEAF: LeafSeason = [0, 0, 1, 0];

/** Where the rule was worked out for. Elsewhere the woods keep the leaves the photo shows. */
const KNOWN = { south: 35, north: 44, west: -86, east: -70 } as const;

export function dayOfYear(date: Date): number {
  return Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 1)) / 86_400_000) + 1;
}

/** `metres` is the ground's height; a mountain wood is weeks behind its valley in spring and ahead of it in autumn. */
export function leafSeason(day: number, { lat, lon }: Coordinate, metres = 250): LeafSeason {
  if (lat < KNOWN.south || lat > KNOWN.north || lon < KNOWN.west || lon > KNOWN.east) return IN_FULL_LEAF;
  const late = Math.min(24, Math.max(-14, 2 * (lat - 39) + 0.012 * (metres - 250)));
  const by = (from: number, to: number): number => {
    const share = Math.min(1, Math.max(0, (day - from) / (to - from)));
    return share * share * (3 - 2 * share);
  };
  const bud = by(82 + late, 116 + late);
  const full = by(119 + late, 151 + late);
  const turning = by(254 - late, 292 - late);
  const bare = by(295 - late, 333 - late);
  return [1 - bud + bare, bud - full, full - turning, turning - bare];
}
