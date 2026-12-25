import { useEffect, useMemo, useState } from "react";

import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { RoadSpanScene } from "@/application/map/types";
import type { RideRepositoryPort } from "@/application/persistence/ride-repository";
import { keptIn } from "@/application/planner/keep-stretch";
import type { RideId } from "@/domain/ride/ids";

/** The road the rider kept in a ride, for the map of that ride; `null` when there is none or it cannot be read. */
export type KeptRoadReader = (rideId: RideId) => Promise<RoadSpanScene | null>;

export function createKeptRoadReader(rides: Pick<RideRepositoryPort, "loadRide">, geometry: Pick<GeometryStore, "get">): KeptRoadReader {
  return async (rideId) => {
    const loaded = await rides.loadRide(rideId);
    const span = loaded?.ok === true ? keptIn(loaded.document.intent) : null;
    const line = span === null ? null : (await geometry.get(span.geometryRef))?.payload;
    return span === null || line?.kind !== "line" ? null : { id: span.id, mode: "must", direction: span.direction, geometry: line.coordinates };
  };
}

const NONE: readonly RoadSpanScene[] = [];

/** Read once for the ride being ridden: nothing on the road changes it. */
export function useKeptRoad(rideId: RideId | null, read: KeptRoadReader | undefined): readonly RoadSpanScene[] {
  const [found, setFound] = useState<{ readonly rideId: RideId; readonly road: RoadSpanScene } | null>(null);
  useEffect(() => {
    if (rideId === null || read === undefined) return;
    let live = true;
    void read(rideId).then((road) => { if (live && road !== null) setFound({ rideId, road }); }, () => undefined);
    return () => { live = false; };
  }, [rideId, read]);
  return useMemo(() => (found === null || found.rideId !== rideId ? NONE : [found.road]), [found, rideId]);
}
