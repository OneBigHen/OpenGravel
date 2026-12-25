/**
 * A stretch of road as a ride of its own: no start, no finish, only the road
 * the next ride has to go along. Opened on the home it becomes loops from
 * wherever the rider then is; saved, it is a road in the library.
 */

import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { LibraryServicePort, NamedRide } from "@/application/library/library-service";
import { markRideToRestore } from "@/application/explore/ride-this";
import { fewerPoints, placesAlong, UNNAMED_STRETCH } from "@/application/planner/keep-stretch";
import type { RoadUnder } from "@/application/planner/road-under";
import { MAX_PROVIDER_SPAN_ANCHORS } from "@/application/planner/route-provider";
import { createRideDocument } from "@/domain/ride/create";
import { newRoadSpanId } from "@/domain/ride/ids";
import type { BikeConstraintSnapshot, Coordinate, RideDocument, RideProvenance } from "@/domain/ride/types";
import { routeDistanceMeters } from "@/domain/sharing/privacy";
import { deepFreeze } from "@/domain/util/freeze";

export interface Miles {
  /** What the rider calls it; blank is "this stretch". */
  readonly name: string;
  readonly line: readonly Coordinate[];
  /** Where it was found: a recording, or a link. */
  readonly from: Pick<RideProvenance, "type" | "sourceId">;
}

export interface MilesDeps {
  readonly geometryStore: Pick<GeometryStore, "put">;
  readonly library: Pick<LibraryServicePort, "createDerivative" | "saveNamed">;
  readonly bike?: BikeConstraintSnapshot;
  /** The road a ridden line was on, so that a ride along it can be told to be on it. */
  readonly roadUnder?: RoadUnder;
  readonly now?: () => string;
}

/** On the road itself where the router knows it; as ridden where it does not, or there is no signal. */
const onRoad = async (miles: Miles, { roadUnder }: MilesDeps): Promise<Miles> => ({ ...miles, line: await roadUnder?.(fewerPoints(miles.line)) ?? miles.line });

async function milesDocument({ name, line, from }: Miles, { geometryStore, bike, now }: MilesDeps): Promise<RideDocument> {
  const road = fewerPoints(line).map(({ lon, lat }) => ({ lon, lat }));
  if (road.length < 2) throw new Error("There is no road here to keep.");
  const at = (now ?? (() => new Date().toISOString()))();
  const { geometryRef } = await geometryStore.put({ kind: "line", coordinates: road }, { kind: "road-span", now: at });
  const base = createRideDocument({ now: at, title: null, provenance: from, ...(bike === undefined ? {} : { bike }) });
  const intent = deepFreeze({ ...base.intent, roadSpans: [{
    id: newRoadSpanId(), mode: "must" as const, direction: "forward" as const, label: name.trim() || UNNAMED_STRETCH, geometryRef, anchorRefs: placesAlong(road, MAX_PROVIDER_SPAN_ANCHORS),
  }] });
  return deepFreeze({ ...base, intent, history: { ...base.history, baseIntent: intent } });
}

/** The next time the home opens, it opens on rides along these miles. */
export async function openAroundMiles(ridden: Miles, deps: MilesDeps, storage?: Parameters<typeof markRideToRestore>[1]): Promise<RideDocument> {
  const miles = await onRoad(ridden, deps);
  const document = await milesDocument(miles, deps);
  const kind = miles.from.type === "shared" ? "shared" as const : "ride" as const;
  const opened = await deps.library.createDerivative(kind, miles.from.sourceId ?? document.rideId, document, { title: null });
  markRideToRestore(opened.rideId, storage ?? {});
  return opened;
}

/** These miles as a road in the library. */
export async function saveMiles(ridden: Miles, deps: MilesDeps): Promise<NamedRide> {
  const miles = await onRoad(ridden, deps);
  const document = await milesDocument(miles, deps);
  const distanceMeters = routeDistanceMeters({ segments: [miles.line] });
  const day = new Date(document.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return deps.library.saveNamed(document, { title: miles.name.trim() || `Best miles, ${day}`, bundleSummary: { distanceMeters }, plannedRoute: { geometry: miles.line, distanceMeters } });
}
