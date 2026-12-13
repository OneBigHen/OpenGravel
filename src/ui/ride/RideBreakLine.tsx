"use client";

/**
 * "Lunch · Jim's Diner in 6 mi": the ride's one proactive break line
 * (break-ahead.ts), under the gas line. One sentence, one "Add stop", and a
 * "Not now" that retires it for that place, so it never nags at speed.
 */

import { useState } from "react";

import type { AheadRideInterestPoint } from "@/application/ride-interest/ahead-of-rider";
import { breakAhead } from "@/application/ride-session/break-ahead";
import type { Coordinate } from "@/domain/ride/types";

export interface RideBreakLineProps {
  readonly places: readonly AheadRideInterestPoint[];
  /** ISO instants of the ride's start and the latest fix; `null` when unknown. */
  readonly startedAt: string | null;
  readonly observedAt: string | null;
  readonly remainingMiles: number | null;
  readonly onAddStop?: (coordinate: Coordinate, name: string) => void;
}

export function RideBreakLine({ places, startedAt, observedAt, remainingMiles, onAddStop }: RideBreakLineProps) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const now = observedAt === null ? Number.NaN : Date.parse(observedAt);
  const start = startedAt === null ? Number.NaN : Date.parse(startedAt);
  const riddenMinutes = Number.isFinite(now) && Number.isFinite(start) ? Math.max(0, (now - start) / 60_000) : null;
  const clock = new Date(Number.isFinite(now) ? now : 0);
  const offer = riddenMinutes === null ? null : breakAhead({
    ahead: places.filter((entry) => !dismissed.has(entry.point.id)),
    riddenMinutes,
    minutesOfDay: clock.getHours() * 60 + clock.getMinutes(),
    remainingMiles,
  });
  if (offer === null) return null;
  const { point } = offer.place;
  return (
    <section className="og-ride-fuel og-ride-break" data-testid="ride-break" data-kind={offer.kind} data-tone="next" aria-label={offer.kind === "lunch" ? "Lunch ahead" : "Break ahead"}>
      <p className="og-ride-fuel__line" data-testid="ride-break-line">{offer.text}</p>
      <div className="og-ride-fuel__actions">
        {onAddStop === undefined ? null : (
          <button type="button" className="og-ride__action og-ride__action--primary" data-testid="ride-break-add-stop"
            onClick={() => onAddStop(point.coordinate, point.name)}>
            Add stop
          </button>
        )}
        <button type="button" className="og-ride__action og-ride__action--link" data-testid="ride-break-dismiss"
          onClick={() => setDismissed((current) => new Set([...current, point.id]))}>
          Not now
        </button>
      </div>
    </section>
  );
}
