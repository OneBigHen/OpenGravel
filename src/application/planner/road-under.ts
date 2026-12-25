/**
 * The road under a ridden line. A phone's trace drifts and cuts the corners of
 * a switchback, so a ride along that road would seem to leave it. The router
 * says which road it was; its line is used only where the two are plainly the
 * same road, and the rider's own line stands whenever they are not.
 */

import type { Coordinate } from "@/domain/ride/types";
import { distanceToLineMeters } from "@/domain/road/spans";
import { routeDistanceMeters } from "@/domain/sharing/privacy";
import { roadCoordinates } from "./start-with-turns";

export type RoadUnder = (line: readonly Coordinate[]) => Promise<readonly Coordinate[] | null>;

/** Longer lines are whole rides, not a stretch of one. */
export const MAX_ROAD_UNDER_POINTS = 600;
/** The rider is waiting for a ride to open. */
const WAIT_MS = 6_000;
/** A corner cut on a hairpin is off the road by this much for a moment. */
export const SAME_ROAD_METERS = 70;
/** All along, a phone is off by less than this; a road beside the one ridden is off by more. */
const MEAN_METERS = 18;
/** The road is a little longer than a trace that cuts its corners, and never much shorter. */
const LENGTH_SHARE = { least: 0.93, most: 1.25 };

export function sameRoad(ridden: readonly Coordinate[], road: readonly Coordinate[]): boolean {
  if (ridden.length < 2 || road.length < 2) return false;
  const share = routeDistanceMeters({ segments: [road] }) / routeDistanceMeters({ segments: [ridden] });
  if (!(share >= LENGTH_SHARE.least && share <= LENGTH_SHARE.most)) return false;
  const near = (points: readonly Coordinate[], line: readonly Coordinate[]): boolean => {
    const away = points.map((point) => distanceToLineMeters(point, line));
    return away.every((meters) => meters <= SAME_ROAD_METERS) && away.reduce((sum, meters) => sum + meters, 0) / away.length <= MEAN_METERS;
  };
  return near(ridden, road) && near(road, ridden)
    // Ridden this way, not the other.
    && distanceToLineMeters(ridden[0]!, road.slice(0, 2)) <= SAME_ROAD_METERS && distanceToLineMeters(ridden.at(-1)!, road.slice(-2)) <= SAME_ROAD_METERS;
}

/** `/api/line-turns`; no signal, no answer or another road is `null`. */
export async function fetchRoadUnder(line: readonly Coordinate[], fetcher: typeof fetch = fetch): Promise<readonly Coordinate[] | null> {
  if (line.length < 2 || line.length > MAX_ROAD_UNDER_POINTS) return null;
  try {
    const response = await fetcher("/api/line-turns", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(WAIT_MS),
      body: JSON.stringify({ line: line.map(({ lon, lat }) => [lon, lat]) }),
    });
    if (!response.ok) return null;
    const road = roadCoordinates(((await response.json()) as { readonly road?: unknown }).road);
    return road !== null && sameRoad(line, road) ? road : null;
  } catch {
    return null;
  }
}
