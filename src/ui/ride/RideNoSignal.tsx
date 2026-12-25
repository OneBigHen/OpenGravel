"use client";

/**
 * What the ride screen says with no signal (R3-7). The chip is neutral ink:
 * no signal is a fact, not an alarm. The one row in the menu names what needs a
 * server, so nothing pretends to work.
 */

import "./ride-no-signal.css";
import "./road-news.css";

export function RideNoSignalChip({ kept }: { readonly kept: boolean }) {
  return (
    <p className="og-ride__no-signal" data-testid="ride-no-signal" data-kept={kept ? "true" : "false"} role="status">
      {kept ? "No signal, kept ride" : "No signal"}
    </p>
  );
}

export function RideNoSignalRows() {
  return (
    <ul className="og-road-rows" data-testid="ride-no-signal-rows" aria-label="Needs signal">
      <li className="og-road-row"><p><strong>Weather, gas or food, a new route</strong><span>need signal</span></p></li>
    </ul>
  );
}
