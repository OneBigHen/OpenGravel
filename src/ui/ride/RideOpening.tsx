/**
 * The ride screen while its ride opens: the turn card and the metric strip in
 * their places, the map filling in behind. The home shows the same screen from
 * the moment a ride was started on its own page, so Start leads straight in.
 */
export function RideOpening({ message = null }: { readonly message?: string | null }) {
  return (
    <>
      <div className="og-ride__map" data-testid="ride-map-slot" />
      <header className="og-ride__top">
        <div className="og-ride__maneuver" role="status" aria-live="polite">
          <p className="og-ride__maneuver-action">{message ?? "Starting your ride…"}</p>
        </div>
      </header>
      <footer className="og-ride__strip">
        <div className="og-ride-metrics" role="group" aria-label="Ride readouts">
          {["Speed", "Dist left", "Arrive"].map((caption) => (
            <span key={caption} className="og-ride-metrics__slot">
              <span className="og-ride-metrics__reading" aria-hidden="true">
                <span className="og-ride-metrics__value">—</span>
              </span>
              <span className="og-ride-metrics__caption">{caption}</span>
            </span>
          ))}
        </div>
      </footer>
    </>
  );
}
