"use client";

/**
 * What the ride screen says with no signal (R3-7). The chip is neutral ink:
 * no signal is a fact, not an alarm. The one row in the menu names what needs a
 * server, so nothing pretends to work.
 */

import type { AheadRideInterestPoint } from "@/application/ride-interest";
import { wholeMiles } from "@/application/ride-session/fuel-ahead";

import "./ride-no-signal.css";
import "./road-news.css";

export function RideNoSignalChip({ kept }: { readonly kept: boolean }) {
  return (
    <p className="og-ride__no-signal" data-testid="ride-no-signal" data-kept={kept ? "true" : "false"} role="status">
      {kept ? "No signal, kept ride" : "No signal"}
    </p>
  );
}

/** `stops`: whether the ride knows its gas and food; `food`: the next place to eat of those. */
export function RideNoSignalRows({ stops = false, food }: { readonly stops?: boolean; readonly food?: AheadRideInterestPoint | undefined }) {
  return (
    <ul className="og-road-rows" data-testid="ride-no-signal-rows" aria-label="With no signal">
      {food === undefined ? null : <li className="og-road-row"><p><strong>Next food {wholeMiles(food.aheadMiles)} mi · {food.point.name}</strong><span>saved list, hours not checked</span></p></li>}
      <li className="og-road-row"><p><strong>{stops ? "Weather, a new route" : "Weather, gas or food, a new route"}</strong><span>need signal</span></p></li>
    </ul>
  );
}
