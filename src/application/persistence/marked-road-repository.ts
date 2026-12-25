/** Device-only storage for the rider's own roads (`marked-roads.ts`). Nothing here leaves the phone. */

import { MARKED_ROADS_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { currentRiderReportRings } from "@/application/persistence/rider-report-repository";
import { parseMarkedRoads, replacedBy, stayOffRings, withMark, type MarkedRoad, type RoadMark, type StayOffRide } from "@/application/roads/marked-roads";
import type { Coordinate } from "@/domain/ride/types";

const NONE: readonly MarkedRoad[] = [];
const listeners = new Set<() => void>();
/** The last text read and what it says, so a screen asking again gets the same list. */
let read: { readonly text: string | null; readonly roads: readonly MarkedRoad[] } = { text: null, roads: NONE };

export function subscribeMarkedRoads(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function markedRoads(): readonly MarkedRoad[] {
  try {
    const text = window.localStorage.getItem(MARKED_ROADS_STORAGE_KEY);
    if (text !== read.text) read = { text, roads: text === null ? NONE : parseMarkedRoads(text) };
    return read.roads;
  } catch {
    return NONE;
  }
}

export const noMarkedRoads = (): readonly MarkedRoad[] => NONE;

function save(roads: readonly MarkedRoad[]): boolean {
  try {
    if (roads.length === 0) window.localStorage.removeItem(MARKED_ROADS_STORAGE_KEY);
    else window.localStorage.setItem(MARKED_ROADS_STORAGE_KEY, JSON.stringify(roads, (key, value: unknown) => ((key === "lon" || key === "lat") && typeof value === "number" ? Math.round(value * 1e5) / 1e5 : value)));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

/** Marks a road and says how to take it back: the marks as they were. `null` when the phone would not store it. */
export function markRoad(mark: RoadMark, name: string | null, line: readonly Coordinate[]): { readonly road: MarkedRoad; readonly undo: () => void } | null {
  const before = markedRoads();
  const road: MarkedRoad = { id: `road_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, mark, name, line, markedAtMs: Date.now() };
  const gone = replacedBy(before, road);
  // Only what this mark did is undone: one made or taken away since stays that way.
  return save(withMark(before, road)) ? { road, undo: () => { save([...gone, ...markedRoads().filter(({ id }) => id !== road.id)]); } } : null;
}

export function forgetRoad(id: string): boolean {
  return save(markedRoads().filter((road) => road.id !== id));
}

/** What keeps a ride between these places off the roads never wanted. */
export const ringsOffMarkedRoads = (ride: StayOffRide): readonly (readonly Coordinate[])[] => stayOffRings(markedRoads(), ride);

/** All a plan on this phone stays out of: spots reported lately, then roads never wanted again. */
export const currentAvoidRings = (ride: StayOffRide): readonly (readonly Coordinate[])[] => [...currentRiderReportRings(), ...ringsOffMarkedRoads(ride)];
