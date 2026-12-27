import type { PlaceMatch } from "@/application/geocoding/place-search";
import { openingAt } from "@/application/places/opening-hours";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Nearer than this, the ride still ends at the place that was picked. */
const SAME_SPOT_METERS = 60;

/**
 * "Closed when you get there", for the place the rider picked as the end of the
 * trip. `null` when it is open then, when nobody has its hours, or when the trip
 * has since been given another end.
 */
export function shutOnArrival(place: PlaceMatch | null, finish: Coordinate | null, leavesMs: number | null, rideSeconds: number | undefined): string | null {
  if (place === null || finish === null || leavesMs === null || rideSeconds === undefined || haversine(place.coordinate, finish) > SAME_SPOT_METERS) return null;
  return openingAt(place.hours, leavesMs + rideSeconds * 1_000)?.open === false ? "Closed when you get there" : null;
}
