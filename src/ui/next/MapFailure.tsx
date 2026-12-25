"use client";

import type { MapErrorKind, MapLoadStatus } from "@/application/map/map-host";
import { MAP_ERROR_NOTICE } from "@/ui/map/PlannerMap";

/** A map failure that a retry can mend gets "Try again"; one that can't says why instead (#515). */
const MAP_RETRY_HELPS: ReadonlySet<MapErrorKind> = new Set<MapErrorKind>(["renderer-unavailable", "worker", "style", "source", "tile", "context-lost", "renderer"]);

/** The sheet's one line for a map that gave up, on the home and on a ride's page (#523). */
export function MapFailure({ status, onRetry, testId }: { readonly status: MapLoadStatus; readonly onRetry: () => void; readonly testId: string }) {
  if (status.state !== "failed") return null;
  return status.reason !== null && !MAP_RETRY_HELPS.has(status.reason)
    ? <p className="og-next__problem" role="alert" data-testid={`${testId}-failed`}>{MAP_ERROR_NOTICE[status.reason]}</p>
    : <button type="button" className="og-next__problem" data-testid={`${testId}-retry`} onClick={onRetry}>The map did not load. Try again</button>;
}
