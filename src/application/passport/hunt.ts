/**
 * "Plan a loop through the closest few": a Passport hunt. From where the rider
 * rides from, the closest places of one collection not yet stamped, in the
 * order that makes the shortest loop out and back, as one ride the planner
 * opens: a Loop with the places as stops, so the route runs start → each
 * place → start. The start is the point the hunt was measured from (the
 * rider's Home, or where their last ride started), so the loop the planner
 * routes is the one the Passport sized.
 *
 * Of the eight closest, it takes the most that fit in one ride, then the
 * shortest loop among those. Places close enough to be collected together are
 * one stop.
 *
 * Distances here are estimates (straight lines × a road factor) used only to
 * keep the hunt to one ride's length; the router plans the real line.
 *
 * Pure: no clock, no provider.
 */

import { createRideDocument } from "@/domain/ride/create";
import { newCommandId, newPointId, newStopId } from "@/domain/ride/ids";
import { applyRideCommand } from "@/domain/ride/reducer";
import { deepFreeze } from "@/domain/util/freeze";
import { haversine } from "@/domain/geometry/analysis";
import type { BikeConstraintSnapshot, Coordinate, RideDocument, RidePoint } from "@/domain/ride/types";

import { collectionRadiusMeters, type PassportCollectionId } from "./collections";
import { nearestUnstamped } from "./progress";
import type { PassportPlace, PassportStamp } from "./types";

/** At most this many places in one loop: five stops is an afternoon, not a day. */
export const HUNT_MAX_STOPS = 5;
/** A loop needs at least two places; one is "Plan a ride there". */
export const HUNT_MIN_STOPS = 2;
/** An estimated loop longer than this is more than one ride: the farthest place is dropped. */
export const HUNT_MAX_MILES = 80;
/** Only places within this straight-line reach of the start are hunted. */
export const HUNT_REACH_MILES = 30;
/** The hunt picks from this many of the closest places: a tight group a little farther out beats a scattered few. */
export const HUNT_CANDIDATES = 8;
/** Roads run at least this much longer than the straight line between places (Lancaster 1.35, Allentown's falls 1.9). */
const ROAD_FACTOR = 1.4;
/** A mapped place with no name of its own, only where it is ("Covered bridge on Penn Grant Road"). */
const DESCRIBED = /^(covered bridge|waterfall|overlook|viewpoint|ruins) on /i;
const METERS_PER_MILE = 1609.344;

export interface HuntTour {
  readonly collection: PassportCollectionId;
  /** The places in riding order. */
  readonly places: readonly PassportPlace[];
  /**
   * The whole loop's estimated road miles, start to start: only a cap on the
   * hunt's size. Never shown: in the hills roads wind far past any factor
   * (Wellsboro's overlooks: estimated 58, routed 98), and the planner gives
   * the real figure one tap later.
   */
  readonly miles: number;
  /** The farthest stop's straight-line miles from the start, a fact the page can say. */
  readonly withinMiles: number;
}

function loopMeters(origin: Coordinate, order: readonly PassportPlace[]): number {
  let total = 0;
  let from: Coordinate = origin;
  for (const place of order) {
    total += haversine(from, place);
    from = place;
  }
  return total + haversine(from, origin);
}

function* permutations<T>(items: readonly T[]): Generator<readonly T[]> {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) yield [items[index]!, ...tail];
  }
}

/** The order of `places` that makes the shortest loop from `origin` and back (five places: 120 orders, all checked). */
function shortestLoop(origin: Coordinate, places: readonly PassportPlace[]): { readonly order: readonly PassportPlace[]; readonly meters: number } {
  let best: { readonly order: readonly PassportPlace[]; readonly meters: number } | null = null;
  for (const order of permutations(places)) {
    const meters = loopMeters(origin, order);
    // Ties keep the first order tried (closest place first): the same places always ride the same way.
    if (best === null || meters < best.meters - 1e-6) best = { order, meters };
  }
  return best ?? { order: [], meters: 0 };
}

/** Subsets of `items` with exactly `size` members, in input order. */
function* subsets<T>(items: readonly T[], size: number, from = 0): Generator<readonly T[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let index = from; index <= items.length - size; index += 1) {
    for (const rest of subsets(items, size - 1, index + 1)) yield [items[index]!, ...rest];
  }
}

/**
 * The hunt from `origin`: of the closest unstamped places of `collection`
 * (the eight closest within 30 mi), the most that fit in one ride (up to five,
 * an estimated loop of at most 110 mi), and of those the shortest loop, in its
 * riding order. `null` with fewer than two to hunt.
 */
export function huntTour(
  places: readonly PassportPlace[],
  stamps: readonly Pick<PassportStamp, "placeId">[],
  collection: PassportCollectionId,
  origin: Coordinate,
): HuntTour | null {
  const reach = HUNT_REACH_MILES * METERS_PER_MILE;
  const radius = collectionRadiusMeters(collection);
  // A place within stamping reach of a closer one is collected at that stop
  // (a bridge mapped twice, falls along one trail): it is not a stop of its own.
  const closest: PassportPlace[] = [];
  for (const { place, meters } of nearestUnstamped(places, stamps, collection, origin, HUNT_CANDIDATES * 4)) {
    if (meters > reach || closest.length === HUNT_CANDIDATES) break;
    const twin = closest.findIndex((kept) => haversine(kept, place) <= radius);
    if (twin < 0) closest.push(place);
    // The stop stays where it is but takes the place's own name over a
    // description ("Covered bridge on Penn Grant Road" is Neff's Mill).
    else if (DESCRIBED.test(closest[twin]!.name) && !DESCRIBED.test(place.name)) closest[twin] = { ...closest[twin]!, name: place.name };
  }
  const limit = (HUNT_MAX_MILES * METERS_PER_MILE) / ROAD_FACTOR;
  for (let count = Math.min(HUNT_MAX_STOPS, closest.length); count >= HUNT_MIN_STOPS; count -= 1) {
    let best: { readonly order: readonly PassportPlace[]; readonly meters: number } | null = null;
    // Subsets come closest-first, and a tie keeps the first: the nearer places win an even split.
    for (const group of subsets(closest, count)) {
      const loop = shortestLoop(origin, group);
      if (loop.meters <= limit && (best === null || loop.meters < best.meters - 1e-6)) best = loop;
    }
    if (best !== null) {
      const farthest = Math.max(...best.order.map((place) => haversine(origin, place)));
      return {
        collection,
        places: best.order,
        miles: Math.round((best.meters * ROAD_FACTOR) / METERS_PER_MILE),
        // Up to the next whole mile, so "within" is always true; a twentieth of a mile of slack keeps 5.0001 at 5.
        withinMiles: Math.max(1, Math.ceil(farthest / METERS_PER_MILE - 0.05)),
      };
    }
  }
  return null;
}

/** Where a hunt starts and ends: the point it was measured from. */
export interface HuntStart {
  readonly coordinate: Coordinate;
  readonly label: string;
  readonly provenance: RidePoint["provenance"];
}

/**
 * The hunt as a ride the planner opens: a Loop from `start` with each place a
 * stop, in order. Without a start the planner asks, or uses the rider's
 * location.
 */
export function huntDocument(
  tour: HuntTour,
  title: string,
  options: { readonly now?: string; readonly bike?: BikeConstraintSnapshot; readonly start?: HuntStart } = {},
): RideDocument {
  const at = options.now === undefined ? {} : { now: options.now };
  let document = createRideDocument({ ...at, ...(options.bike === undefined ? {} : { bike: options.bike }), title });
  const blank = document;
  const apply = (command: Parameters<typeof applyRideCommand>[1]): void => {
    const result = applyRideCommand(document, command, at);
    if (result.outcome !== "applied") throw new Error("Could not build that loop.");
    document = result.document;
  };
  const base = () => ({ commandId: newCommandId(), rideId: document.rideId, baseRevision: document.revision, source: "rider" as const });
  apply({ ...base(), type: "ride.shape.set", label: "Loop", shape: "loop" });
  if (options.start !== undefined) {
    const { coordinate, label, provenance } = options.start;
    apply({ ...base(), type: "start.set", label: "Set start", point: { id: newPointId(), kind: "start", coordinate: { lon: coordinate.lon, lat: coordinate.lat }, label, provenance } });
  }
  for (const place of tour.places) {
    apply({
      ...base(),
      type: "stop.insert",
      label: "Add stop",
      stop: {
        id: newStopId(),
        kind: "stop",
        coordinate: { lon: place.lon, lat: place.lat },
        label: place.name,
        provenance: { type: "search", provider: "passport", placeId: place.id, query: place.name },
      },
    });
  }
  // A fresh ride at revision 0 holding that intent, like every other derivative.
  const intent = document.intent;
  return deepFreeze<RideDocument>({ ...blank, intent, history: { ...blank.history, baseIntent: intent } });
}
