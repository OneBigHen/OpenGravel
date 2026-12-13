"use client";

/**
 * "Lunch · Jim's Diner in 6 mi": the ride's one proactive break line
 * (break-ahead.ts), under the gas line. One sentence, one "Add stop", and a
 * "Not now" that retires it for that place, so it never nags at speed.
 *
 * What the rider already answered lives in a `RideBreakMemory` the ride screen
 * owns, so a no-signal stretch that hides this line does not bring back a
 * place the rider waved off, and a stop taken resets the riding clock.
 */

import { useState } from "react";

import type { AheadRideInterestPoint } from "@/application/ride-interest/ahead-of-rider";
import { breakAhead } from "@/application/ride-session/break-ahead";
import type { Coordinate } from "@/domain/ride/types";

export interface RideBreakMemory {
  /** A place answered with Add stop or Not now is never offered again this ride. */
  isRetired(id: string): boolean;
  retire(id: string): void;
  /** The rider added a break stop at these moving minutes. */
  tookBreak(atMinutes: number, lunch: boolean): void;
  /** Moving minutes when the rider last added a break stop. */
  breakAtMinutes(): number | null;
  lunchTaken(): boolean;
}

export function createBreakMemory(): RideBreakMemory {
  const retired = new Set<string>();
  let breakAt: number | null = null;
  let lunch = false;
  return {
    isRetired: (id) => retired.has(id),
    retire: (id) => { retired.add(id); },
    tookBreak: (atMinutes, wasLunch) => {
      breakAt = atMinutes;
      lunch ||= wasLunch;
    },
    breakAtMinutes: () => breakAt,
    lunchTaken: () => lunch,
  };
}

/**
 * Moving minutes when the ride records (a lunch stop or a pause does not count
 * as riding), else minutes since the start; `null` when neither is known.
 */
export function rideMovingMinutes(movingSeconds: number | null, startedAt: string | null, observedAt: string | null): number | null {
  if (movingSeconds !== null && movingSeconds > 0) return movingSeconds / 60;
  const start = startedAt === null ? Number.NaN : Date.parse(startedAt);
  const now = observedAt === null ? Number.NaN : Date.parse(observedAt);
  return Number.isFinite(start) && Number.isFinite(now) ? Math.max(0, (now - start) / 60_000) : null;
}

export interface RideBreakLineProps {
  readonly places: readonly AheadRideInterestPoint[];
  readonly memory: RideBreakMemory;
  /** Moving minutes on this ride (pauses left out); `null` when unknown. */
  readonly movingMinutes: number | null;
  /** ISO instant of the latest fix, for the local clock; `null` when unknown. */
  readonly observedAt: string | null;
  readonly remainingMiles: number | null;
  /** A reroute is running: Add stop waits. */
  readonly busy?: boolean;
  readonly onAddStop?: (coordinate: Coordinate, name: string) => void;
}

export function RideBreakLine({ places, memory, movingMinutes, observedAt, remainingMiles, busy = false, onAddStop }: RideBreakLineProps) {
  const [, setAnswered] = useState(0);
  const now = observedAt === null ? Number.NaN : Date.parse(observedAt);
  if (movingMinutes === null || !Number.isFinite(movingMinutes) || !Number.isFinite(now)) return null;
  const sinceBreak = movingMinutes - (memory.breakAtMinutes() ?? 0);
  const clock = new Date(now);
  const offer = breakAhead({
    ahead: places.filter((entry) => !memory.isRetired(entry.point.id)),
    riddenMinutes: Math.max(0, sinceBreak),
    minutesOfDay: clock.getHours() * 60 + clock.getMinutes(),
    remainingMiles,
    lunchTaken: memory.lunchTaken(),
  });
  if (offer === null) return null;
  const { point } = offer.place;
  const retire = (): void => {
    memory.retire(point.id);
    setAnswered((count) => count + 1);
  };
  return (
    <section className="og-ride-fuel og-ride-break" data-testid="ride-break" data-kind={offer.kind} data-tone="next" aria-label={offer.kind === "lunch" ? "Lunch ahead" : "Break ahead"}>
      <p className="og-ride-fuel__line" data-testid="ride-break-line">{offer.text}</p>
      <div className="og-ride-fuel__actions">
        {onAddStop === undefined ? null : (
          <button type="button" className="og-ride__action og-ride__action--primary" data-testid="ride-break-add-stop"
            disabled={busy} aria-busy={busy ? "true" : undefined}
            onClick={() => {
              onAddStop(point.coordinate, point.name);
              memory.tookBreak(movingMinutes, offer.kind === "lunch");
              retire();
            }}>
            Add stop
          </button>
        )}
        <button type="button" className="og-ride__action og-ride__action--link" data-testid="ride-break-dismiss" onClick={retire}>
          Not now
        </button>
      </div>
    </section>
  );
}
