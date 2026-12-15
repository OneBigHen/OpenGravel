"use client";

import { useMemo } from "react";

import "./passport.css";
import type { PassportState } from "./usePassport";
import { rideStampsLine } from "./stamp-words";

/**
 * "New stamps on this ride: …" in a recorded ride's details. Draws nothing
 * until the passport has read, when it is unavailable, or when the ride earned
 * none: it never says "no stamps" about a ride it could not check.
 */
export function RideNewStamps({ state, rideId }: { readonly state: PassportState; readonly rideId: string }) {
  const line = useMemo(() => {
    if (state.status !== "ready") return null;
    const { places, stamps } = state.snapshot;
    const byId = new Map(places.map((place) => [place.id, place]));
    const earned = stamps.filter((stamp) => stamp.rideId === rideId).flatMap((stamp) => byId.get(stamp.placeId) ?? []);
    return rideStampsLine(earned);
  }, [state, rideId]);
  return line === null ? null : <p className="og-passport-line" data-testid="ride-new-stamps">{line}</p>;
}
