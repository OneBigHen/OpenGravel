"use client";

/**
 * "Dirt likely greasy · 0.8 in of rain in the last 48 h on 9.4 mi of unpaved road."
 * Rain that already fell, measured where this route's dirt is. A warning
 * (icy, greasy, thawing, soft, frozen, damp) sits outside the folded conditions so it is seen
 * without a tap; a calm or unknown reading stays inside with the other facts.
 */

import { useMemo, useState } from "react";

import {
  dirtAfterRain,
  dirtRainPoints,
  unpavedMilesOf,
  type DirtAfterRain as DirtAfterRainVerdict,
  type DirtRunShare,
} from "@/application/weather/dirt-after-rain";
import type { Coordinate } from "@/domain/ride/types";
import { useRecentRain } from "./useRecentRain";

/** Rain that fell before now describes a ride leaving soon, not one days out. */
export const DIRT_RAIN_DEPARTURE_WINDOW_MS = 6 * 60 * 60 * 1000;

export function useDirtAfterRain(
  line: readonly Coordinate[] | null,
  runs: readonly DirtRunShare[] | null | undefined,
  distanceMeters: number | null | undefined,
  departureAt: string | null,
): DirtAfterRainVerdict | null {
  const [openedAt] = useState(() => Date.now());
  const leavesSoon = departureAt !== null && Date.parse(departureAt) - openedAt <= DIRT_RAIN_DEPARTURE_WINDOW_MS;
  const unpavedMiles = distanceMeters == null ? null : unpavedMilesOf(runs, distanceMeters);
  const points = useMemo(
    () => (!leavesSoon || line === null || unpavedMiles === null || unpavedMiles < 0.5 ? [] : dirtRainPoints(line, runs)),
    [leavesSoon, line, runs, unpavedMiles],
  );
  const state = useRecentRain(points);
  if (points.length === 0) return null;
  if (state.status === "ready") return dirtAfterRain(state.readings, unpavedMiles);
  if (state.status === "unavailable") return dirtAfterRain(points.map(() => ({ inches48h: null, hoursSinceRain: null, frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null })), unpavedMiles);
  return null;
}

const WARNINGS = new Set(["icy", "greasy", "thawing", "soft", "frozen", "damp"]);

export function dirtAfterRainWarns(verdict: DirtAfterRainVerdict | null): boolean {
  return verdict !== null && WARNINGS.has(verdict.condition);
}

export function DirtAfterRainLine({ verdict }: { readonly verdict: DirtAfterRainVerdict }) {
  return (
    <p className="og-dirt-rain" data-testid="dirt-after-rain" data-condition={verdict.condition}>
      <svg className="og-dirt-rain__glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
        <path d="M9 2.5c2.2 3 3.6 5 3.6 6.6a3.6 3.6 0 0 1-7.2 0C5.4 7.5 6.8 5.5 9 2.5Z" />
        <path d="M2.5 15.5c1.5-1 3-1 4.5 0s3 1 4.5 0 3-1 4.5 0" />
      </svg>
      <span><strong>{verdict.verdict}</strong> <span className="og-dirt-rain__detail">{verdict.detail}</span></span>
    </p>
  );
}
