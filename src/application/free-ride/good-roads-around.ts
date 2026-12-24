/**
 * The rated roads around a moving rider, read once per area: the list is asked
 * for again only when they near the edge of what is already here.
 */

import { haversineMeters, METERS_PER_MILE } from "@/application/map-layers/along";
import { boundsAround } from "@/application/map-layers/good-roads";
import type { InfoFeature, LngLat, MapLayersSource } from "@/application/map-layers/types";
import type { Coordinate } from "@/domain/ride/types";

const AREA_METERS = 14 * METERS_PER_MILE;
/** Past this from the middle, roads seven miles ahead would be off the edge. */
const MOVED_METERS = 6 * METERS_PER_MILE;

export function createGoodRoadsAround(source: Pick<MapLayersSource, "load">) {
  let area: { readonly middle: LngLat; readonly roads: readonly InfoFeature[] } | null = null;
  /** `null` when the list can't be read, which is not the same as having no roads here. */
  return async ({ lon, lat }: Coordinate, signal: AbortSignal): Promise<readonly InfoFeature[] | null> => {
    const here: LngLat = [lon, lat];
    if (area !== null && haversineMeters(area.middle, here) < MOVED_METERS) return area.roads;
    const result = await source.load(boundsAround(here, AREA_METERS), ["great-roads", "gravel"], signal);
    if (result.unavailable.includes("roads")) return area?.roads ?? null;
    area = { middle: here, roads: result.features };
    return area.roads;
  };
}
