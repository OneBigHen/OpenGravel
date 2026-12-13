/**
 * A proactive break on the ride (owner 2026-12-13: "proactive stops"): the
 * fuel line already says where the last gas is; this says, once, when it is
 * time to eat or stretch, and names the next place a few miles ahead to do it.
 *
 * Pure: the caller passes the food and coffee places already prefetched along
 * the route (ride-interest), how long the rider has been out, the local clock
 * and how far is left. It never invents a place and never nags: a short ride,
 * a ride almost home, or nothing suitable ahead all answer `null`.
 */

import type { AheadRideInterestPoint } from "@/application/ride-interest/ahead-of-rider";

/** Lunch is offered when the rider is out across this local window (minutes of the day). */
export const LUNCH_FROM_MINUTES = 11 * 60 + 15;
export const LUNCH_TO_MINUTES = 13 * 60 + 45;
/** A lunch offer needs this much riding first: nobody wants lunch ten minutes in. */
export const LUNCH_AFTER_MINUTES = 45;
/** Past this long in the saddle a break is offered at any hour. */
export const BREAK_AFTER_MINUTES = 110;
/** The place must be close enough to plan for, and not so close it is already passed. */
export const BREAK_MIN_AHEAD_MILES = 0.5;
export const BREAK_MAX_AHEAD_MILES = 15;
/** Almost home: the rider will stop there anyway. */
export const BREAK_NEAR_FINISH_MILES = 12;

export interface BreakAhead {
  readonly kind: "lunch" | "break";
  readonly place: AheadRideInterestPoint;
  readonly text: string;
}

export interface BreakAheadInput {
  /** Food and coffee places ahead, nearest first (`pointsAheadOfRider`'s order). */
  readonly ahead: readonly AheadRideInterestPoint[];
  /** Minutes moving since the ride started or the last break taken, or `null` when unknown. */
  readonly riddenMinutes: number | null;
  /** The local clock, minutes since midnight. */
  readonly minutesOfDay: number;
  /** Miles left on the ride, or `null` for a Free Ride or an unknown finish. */
  readonly remainingMiles: number | null;
  /** Lunch was already taken on this ride: offer only breaks from here. */
  readonly lunchTaken?: boolean;
}

const FOOD = new Set(["food", "restaurant", "cafe", "diner", "fast_food"]);
const COFFEE = new Set(["coffee", "cafe"]);

function miles(value: number): string {
  return value < 10 ? value.toFixed(1).replace(/\.0$/, "") : String(Math.round(value));
}

function hoursText(minutes: number): string {
  // Round the total first: 119.6 min is "2 h", never "1 h 60 min".
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function breakAhead({ ahead, riddenMinutes, minutesOfDay, remainingMiles, lunchTaken = false }: BreakAheadInput): BreakAhead | null {
  if (riddenMinutes === null || !Number.isFinite(riddenMinutes)) return null;
  if (remainingMiles !== null && remainingMiles <= BREAK_NEAR_FINISH_MILES) return null;
  const reachable = ahead.filter((entry) =>
    entry.aheadMiles >= BREAK_MIN_AHEAD_MILES && entry.aheadMiles <= BREAK_MAX_AHEAD_MILES &&
    // A place past the finish is not on this ride.
    (remainingMiles === null || entry.aheadMiles < remainingMiles));
  const lunchTime = minutesOfDay >= LUNCH_FROM_MINUTES && minutesOfDay <= LUNCH_TO_MINUTES;
  if (lunchTime && !lunchTaken && riddenMinutes >= LUNCH_AFTER_MINUTES) {
    const food = reachable.find((entry) => FOOD.has(String(entry.point.kind)));
    if (food !== undefined) {
      return { kind: "lunch", place: food, text: `Lunch · ${food.point.name} in ${miles(food.aheadMiles)} mi` };
    }
  }
  if (riddenMinutes >= BREAK_AFTER_MINUTES) {
    const stop = reachable.find((entry) => COFFEE.has(String(entry.point.kind)))
      ?? reachable.find((entry) => FOOD.has(String(entry.point.kind)));
    if (stop !== undefined) {
      return {
        kind: "break",
        place: stop,
        text: `${hoursText(riddenMinutes)} riding · ${stop.point.name} in ${miles(stop.aheadMiles)} mi for a break`,
      };
    }
  }
  return null;
}
