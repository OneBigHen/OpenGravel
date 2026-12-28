/**
 * What the ride being ridden has found out about the road ahead, kept on the
 * phone: an app that is closed and opened again in a valley with no signal still
 * knows what is shut and still has its ways off. One ride at a time, and only
 * for the very line it was found for.
 */

import { WAYS_OFF_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import type { LineCheck } from "@/application/route-intelligence/line-check";

import { isWaterCrossings, type WaterCrossings } from "@/application/water/crossings";
import type { WayOff } from "./ways-off";

export interface KnownAhead {
  /** The route it belongs to, and how many points its line has. */
  readonly routeKey: string;
  readonly points: number;
  /** What the road authorities said of the line, and when; `null` when nobody has answered. */
  readonly roads: { readonly check: LineCheck; readonly atMs: number } | null;
  /** The water crossings mapped on it; absent when nobody has answered. */
  readonly water?: WaterCrossings;
  /** Early ways home, the nearest first, and the places on the ride already asked about. */
  readonly homes: readonly WayOff[];
  readonly asked: readonly number[];
  readonly complete: boolean;
  /** Ways around a stretch, by its name; `null` where the router looked and there is none. */
  readonly around: Readonly<Record<string, WayOff | null>>;
}

export const nothingKnown = (routeKey: string, points: number): KnownAhead => ({ routeKey, points, roads: null, homes: [], asked: [], complete: false, around: {} });

const isWay = (way: WayOff | null): boolean => way === null || (Number.isFinite(way.leaveMeters) && Number.isFinite(way.checkedAtMs) && Array.isArray(way.skips) && Array.isArray(way.leg.geometry) && Array.isArray(way.leg.instructions));

/** Two ways that leave the ride this close together are one. */
const SAME_JUNCTION_METERS = 800;

/** Ways home with others added, the nearest first; of two at one junction the added one is newer and stays. */
export function withWaysHome(ways: readonly WayOff[], added: readonly WayOff[]): readonly WayOff[] {
  const same = (first: WayOff, second: WayOff): boolean => Math.abs(first.leaveMeters - second.leaveMeters) < SAME_JUNCTION_METERS;
  return [...ways.filter((way) => !added.some((newer) => same(way, newer))), ...added].sort((first, second) => first.leaveMeters - second.leaveMeters);
}

export function readAhead(routeKey: string, points: number): KnownAhead {
  try {
    const known = JSON.parse(window.localStorage.getItem(WAYS_OFF_STORAGE_KEY) ?? "null") as KnownAhead | null;
    if (known === null || known.routeKey !== routeKey || known.points !== points || !Array.isArray(known.homes) || !Array.isArray(known.asked)) return nothingKnown(routeKey, points);
    const whole = known.homes.every(isWay) && Object.values(known.around).every(isWay) && (known.roads === null || (Array.isArray(known.roads.check.notices) && Number.isFinite(known.roads.atMs)))
      && (known.water === undefined || isWaterCrossings(known.water));
    return whole ? known : nothingKnown(routeKey, points);
  } catch {
    return nothingKnown(routeKey, points);
  }
}

export function keepAhead(known: KnownAhead): void {
  try {
    window.localStorage.setItem(WAYS_OFF_STORAGE_KEY, JSON.stringify(known,
      (name, value: unknown) => ((name === "lon" || name === "lat") && typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value)));
  } catch { /* Kept for this visit only. */ }
}
