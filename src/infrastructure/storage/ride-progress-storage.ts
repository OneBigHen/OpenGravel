import type { RideProgressMemory } from "@/application/ride-session/navigation-engine";

/**
 * How far along its route the open ride was last seen. A reopened ride has no
 * earlier fix to go by, and where a loop leaves and comes home by the same
 * street its first fix alone can't tell "just left" from "nearly home".
 */
export const RIDE_PROGRESS_STORAGE_KEY = "og.ride.progress";

export function createRideProgressStorage(): RideProgressMemory {
  return {
    read(sessionId, routeId): number | null {
      try {
        const kept = JSON.parse(window.localStorage.getItem(RIDE_PROGRESS_STORAGE_KEY) ?? "null") as Record<string, unknown> | null;
        const along = kept?.["alongMeters"];
        return kept?.["sessionId"] === sessionId && kept["routeId"] === routeId && typeof along === "number" && Number.isFinite(along) && along >= 0 ? along : null;
      } catch {
        return null;
      }
    },
    write(sessionId, routeId, alongMeters): void {
      try {
        window.localStorage.setItem(RIDE_PROGRESS_STORAGE_KEY, JSON.stringify({ sessionId, routeId, alongMeters: Math.round(alongMeters) }));
      } catch {
        // Storage off: a reopened ride places itself by its first fix, as before.
      }
    },
  };
}
