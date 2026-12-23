"use client";

import { useEffect, useState } from "react";

import type { RouteScene } from "@/application/map/types";
import { decodeLine } from "@/application/route-library/geometry";
import type { OpeningRide } from "@/application/route-library/opening";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteCandidateId } from "@/domain/route/ids";

/** Where the map looks before it knows where the rider is: Harrisburg to New York, Baltimore to the Poconos. */
export const OPENING_EXTENT = { minLon: -77.5, minLat: 39.35, maxLon: -74.1, maxLat: 41.75 };

/** The rides around a rider who has closed theirs: about an hour's ride each way. */
export const aroundExtent = ({ lat, lon }: Coordinate) => ({ minLon: lon - 0.45, minLat: lat - 0.36, maxLon: lon + 0.45, maxLat: lat + 0.36 });

const NONE: readonly RouteScene[] = [];
/** Kept for the visit: coming back to the empty home does not ask again. */
let kept: Promise<readonly RouteScene[]> | null = null;

async function load(): Promise<readonly RouteScene[]> {
  const response = await fetch("/api/route-library/opening");
  if (!response.ok) throw new Error("no opening rides");
  const body = await response.json() as { readonly rides?: readonly OpeningRide[] };
  return (body.rides ?? []).map((ride) => ({ id: ride.id as RouteCandidateId, role: null, geometry: decodeLine(ride.line), state: "overview", tint: ride.gravel ? 1 : 0 }));
}

/** The region's best rides, as lines for the map, while there is nothing of the rider's own to draw. */
export function useOpeningRides(wanted: boolean): readonly RouteScene[] {
  const [rides, setRides] = useState(NONE);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    kept ??= load().catch(() => { kept = null; return NONE; });
    void kept.then((found) => { if (live) setRides(found); });
    return () => { live = false; };
  }, [wanted]);
  return wanted ? rides : NONE;
}
