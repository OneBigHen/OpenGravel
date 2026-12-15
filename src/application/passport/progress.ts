/** Collection counts and the "what to ride to next" list. Pure. */

import { haversine } from "@/domain/geometry/analysis";

import { PASSPORT_COLLECTIONS, type PassportCollectionId } from "./collections";
import type { PassportPlace, PassportStamp } from "./types";

export interface CollectionProgress {
  readonly id: PassportCollectionId;
  readonly total: number;
  readonly stamped: number;
}

/** One row per collection, in the fixed collection order; empty collections are kept (they read "0 of 0"). */
export function collectionProgress(places: readonly PassportPlace[], stamps: readonly Pick<PassportStamp, "placeId">[]): readonly CollectionProgress[] {
  const have = new Set(stamps.map((stamp) => stamp.placeId));
  return PASSPORT_COLLECTIONS.map((rule) => {
    const inCollection = places.filter((place) => place.collection === rule.id);
    return { id: rule.id, total: inCollection.length, stamped: inCollection.filter((place) => have.has(place.id)).length };
  });
}

/** The nearest not-yet-stamped places of one collection to a point, closest first. */
export function nearestUnstamped(
  places: readonly PassportPlace[],
  stamps: readonly Pick<PassportStamp, "placeId">[],
  collection: PassportCollectionId,
  from: { readonly lon: number; readonly lat: number },
  limit = 10,
): readonly { readonly place: PassportPlace; readonly meters: number }[] {
  const have = new Set(stamps.map((stamp) => stamp.placeId));
  return places
    .filter((place) => place.collection === collection && !have.has(place.id))
    .map((place) => ({ place, meters: haversine(from, place) }))
    .sort((left, right) => left.meters - right.meters || left.place.id.localeCompare(right.place.id))
    .slice(0, limit);
}
