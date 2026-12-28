/**
 * Gas, food and coffee along a ride, kept with it for no signal: the same stops
 * the ride screen asks for, asked for while the map downloads. A kind nobody
 * answered for is left out, never kept as "none here".
 */

import type { MapLayerId, MapLayersSource } from "@/application/map-layers";
import { alongStopsToRideInterest } from "@/application/ride-interest/normalize";
import type { RideInterestPoint } from "@/application/ride-interest/types";
import type { Coordinate } from "@/domain/ride/types";

const KEPT_STOPS: readonly MapLayerId[] = ["fuel", "food", "coffee"];

export async function stopsToKeep(source: Pick<MapLayersSource, "along">, line: readonly Coordinate[], signal: AbortSignal): Promise<readonly RideInterestPoint[]> {
  const points = line.map(({ lon, lat }) => [lon, lat] as const);
  const answers = await Promise.all(KEPT_STOPS.map(async (layerId) => {
    const answer = await source.along?.(points, layerId, signal).catch(() => null);
    return answer?.available === true ? alongStopsToRideInterest(answer.stops, layerId) : [];
  }));
  return answers.flat();
}

/** What was found today, and for each kind it holds nothing of, what was kept with the ride. */
export function withKeptStops(found: readonly RideInterestPoint[], kept: readonly RideInterestPoint[] | undefined): readonly RideInterestPoint[] {
  if (kept === undefined || kept.length === 0) return found;
  const kinds = new Set(found.map(({ kind }) => kind));
  const missing = kept.filter(({ kind }) => !kinds.has(kind));
  return missing.length === 0 ? found : [...found, ...missing];
}
