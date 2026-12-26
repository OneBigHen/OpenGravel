import type { Coordinate } from "@/domain/ride/types";
import { RouteOutline } from "./RouteOutline";

/** The Library uses the same start message while the planner hands off. */
export function RideOpening({ line }: { readonly line?: readonly Coordinate[] | undefined }) {
  return (
    <>
      <div className="og-ride__map" data-testid="ride-map-slot">
        {line === undefined ? null : <RouteOutline line={line} />}
      </div>
      <RideOpeningStatus starting />
    </>
  );
}

export function RideOpeningStatus({ starting }: { readonly starting: boolean }) {
  return (
    <header className="og-ride__top">
      <div className="og-ride__maneuver" role="status">
        <p className="og-ride__maneuver-action">{starting ? "Starting your ride…" : "Opening ride…"}</p>
      </div>
    </header>
  );
}
