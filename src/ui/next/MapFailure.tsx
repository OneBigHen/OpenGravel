import type { MapLoadStatus } from "@/application/map/map-host";
import { MAP_ERROR_NOTICE } from "@/ui/map/PlannerMap";

export function MapFailure({ status, retry }: { readonly status: MapLoadStatus; readonly retry: () => void }) {
  if (status.state !== "failed") return null;
  return (
    <p className="og-next__problem" role="alert" data-testid="next-map-failed">
      {status.reason === null ? "The map did not load." : MAP_ERROR_NOTICE[status.reason]}{" "}
      {status.reason === "webgl-unavailable" ? null : (
        <button type="button" className="og-secondary" data-testid="next-map-retry" onClick={retry}>Try again</button>
      )}
    </p>
  );
}
