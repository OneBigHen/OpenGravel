/**
 * "Ride there" from Things: a new ride from where the rider is to the chosen
 * stop. Tapping it is the explicit action; a ride already planned is left alone.
 */

import { createRideDocument } from "@/domain/ride/create";
import { newPointId } from "@/domain/ride/ids";
import type { Coordinate, LocationProvenance, RideDocument } from "@/domain/ride/types";
import { deepFreeze } from "@/domain/util/freeze";

export type ThingsSpotKind = "here" | "plan" | "town";

export interface ThingsSpot {
  readonly coordinate: Coordinate;
  readonly kind: ThingsSpotKind;
  /** The town the rider typed; empty otherwise. */
  readonly label: string;
}

export interface RideThereTarget {
  readonly id: string;
  readonly name: string;
  readonly coordinate: Coordinate;
}

export function rideThereDocument(spot: ThingsSpot, target: RideThereTarget, now: string): RideDocument {
  const from: LocationProvenance = spot.kind === "town"
    ? { type: "search", provider: "things", query: spot.label }
    : { type: "derived", reason: spot.kind === "here" ? "Where you were" : "Your ride's start" };
  const base = createRideDocument({ now, title: target.name });
  const intent = deepFreeze({
    ...base.intent,
    start: {
      id: newPointId(),
      kind: "start" as const,
      coordinate: { ...spot.coordinate },
      ...(spot.label === "" ? {} : { label: spot.label }),
      provenance: from,
    },
    finish: {
      id: newPointId(),
      kind: "finish" as const,
      coordinate: { ...target.coordinate },
      label: target.name,
      provenance: { type: "search" as const, provider: "things", placeId: target.id, query: target.name },
    },
  });
  return deepFreeze({ ...base, intent, history: { ...base.history, baseIntent: intent } });
}
