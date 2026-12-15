/**
 * "Plan a ride there": a ride document whose destination is a passport place.
 *
 * It is built with the same `ride.directions` command the planner's own
 * Directions button uses (start left empty, so the planner asks where from),
 * and handed over like any other ride: as a derivative the planner restores.
 */

import { newCommandId, newPointId } from "@/domain/ride/ids";
import { createRideDocument } from "@/domain/ride/create";
import { applyRideCommand } from "@/domain/ride/reducer";
import { deepFreeze } from "@/domain/util/freeze";
import type { BikeConstraintSnapshot, RideDocument } from "@/domain/ride/types";

import type { PassportPlace } from "./types";

export function placeDestinationDocument(
  place: PassportPlace,
  options: { readonly now?: string; readonly bike?: BikeConstraintSnapshot } = {},
): RideDocument {
  const blank = createRideDocument({
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.bike === undefined ? {} : { bike: options.bike }),
    title: place.name,
  });
  const result = applyRideCommand(blank, {
    type: "ride.directions",
    commandId: newCommandId(),
    rideId: blank.rideId,
    baseRevision: blank.revision,
    source: "rider",
    label: "Directions",
    start: null,
    finish: {
      id: newPointId(),
      kind: "finish",
      coordinate: { lon: place.lon, lat: place.lat },
      label: place.name,
      provenance: { type: "search", provider: "passport", placeId: place.id, query: place.name },
    },
  }, options.now === undefined ? {} : { now: options.now });
  if (result.outcome !== "applied") throw new Error("Could not set that place as a destination.");
  // A fresh ride at revision 0 holding that intent, like every other derivative.
  const intent = result.document.intent;
  return deepFreeze<RideDocument>({ ...blank, intent, history: { ...blank.history, baseIntent: intent } });
}
