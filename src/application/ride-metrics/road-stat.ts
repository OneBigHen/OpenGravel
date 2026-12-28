/**
 * The strip's Road slot: the one number about the road that matters right now.
 * Speed lives in the badge beside the speed limit, so this slot can change with
 * the ride:
 *
 * 1. just out of a bend: how far the bike had to lean for it, worked out from the
 *    speed and the bend's radius. It is shown after the bend, never in it, and it
 *    is called an estimate because nothing on the bike measured it;
 * 2. bends coming in the next mile;
 * 3. how far to where the bends begin;
 * 4. how high the rider is.
 *
 * With nothing known the slot is not drawn.
 */

import { METERS_PER_MILE } from "@/application/planner/measurements";
import type { Bend } from "@/application/ride-session/curves-ahead";

import type { RideMetricReading, UnitPreference } from "./registry";

export interface RoadStat {
  readonly kind: "lean" | "bends" | "to-bends" | "elevation";
  readonly value: string;
  readonly unit: string | null;
  readonly caption: string;
  readonly spoken: string;
}

export interface RoadStatInput {
  readonly bends: readonly Bend[];
  /** Metres ridden along the line; `null` off it. */
  readonly alongMeters: number | null;
  /** The last bend ridden through, with the speed held in it. */
  readonly ridden: { readonly bend: Bend; readonly speedMps: number } | null;
  readonly altitudeMeters: number | null;
  readonly units: UnitPreference;
}

const GRAVITY = 9.81;
/** The lean is shown over this much road after the bend. */
const LEAN_SHOWN_METERS = 160;
/** Less is upright; more is a drawn line tighter than the road it stands for. */
const LEAN_LEAST = 8;
const LEAN_MOST = 50;
/** This many bends within a mile are worth looking forward to. */
const BENDS_WORTH = 3;
const LOOK_AHEAD_METERS = 30 * METERS_PER_MILE;

/** The lean that balances a bend at a steady speed, in whole degrees; `null` where the sum says nothing. */
export function leanFor(radiusMeters: number, speedMps: number): number | null {
  if (!(radiusMeters > 0) || !(speedMps > 0)) return null;
  const degrees = Math.round((Math.atan((speedMps * speedMps) / (GRAVITY * radiusMeters)) * 180) / Math.PI);
  return degrees >= LEAN_LEAST && degrees <= LEAN_MOST ? degrees : null;
}

export function roadStat({ bends, alongMeters, ridden, altitudeMeters, units }: RoadStatInput): RoadStat | null {
  const [longUnit, longMeters, longSpoken] = units === "metric" ? ["km", 1000, "kilometres"] as const : ["mi", METERS_PER_MILE, "miles"] as const;
  if (alongMeters !== null) {
    const past = ridden === null ? -1 : alongMeters - ridden.bend.endMeters;
    const lean = ridden !== null && past >= 0 && past <= LEAN_SHOWN_METERS ? leanFor(ridden.bend.radiusMeters, ridden.speedMps) : null;
    if (lean !== null) return { kind: "lean", value: `${lean}°`, unit: null, caption: "Lean, est.", spoken: `About ${lean} degrees of lean in the last bend, estimated` };
    const ahead = bends.filter((bend) => bend.startMeters > alongMeters && bend.startMeters <= alongMeters + LOOK_AHEAD_METERS);
    const soon = ahead.filter((bend) => bend.startMeters <= alongMeters + METERS_PER_MILE).length;
    if (soon >= BENDS_WORTH) return { kind: "bends", value: String(soon), unit: "bends", caption: "Next mile", spoken: `${soon} tight bends in the next mile` };
    const first = ahead.find((bend, index) => (ahead[index + BENDS_WORTH - 1]?.startMeters ?? Infinity) <= bend.startMeters + METERS_PER_MILE);
    if (first !== undefined) {
      const away = Math.max(0.1, (first.startMeters - alongMeters) / longMeters);
      const value = away < 10 ? away.toFixed(1) : String(Math.round(away));
      return { kind: "to-bends", value, unit: longUnit, caption: "To twisties", spoken: `${value} ${longSpoken} to the next twisty stretch` };
    }
  }
  if (altitudeMeters === null || !Number.isFinite(altitudeMeters)) return null;
  const [height, unit, spoken] = units === "metric" ? [altitudeMeters, "m", "metres"] as const : [altitudeMeters * 3.28084, "ft", "feet"] as const;
  const value = Math.round(height / 10) * 10;
  return { kind: "elevation", value: value.toLocaleString("en-US"), unit, caption: "Elevation", spoken: `${value} ${spoken} up` };
}

/** The Road slot's own reading, filled in. */
export function roadReading(empty: RideMetricReading, stat: RoadStat): RideMetricReading {
  return { ...empty, displayValue: stat.value, unit: stat.unit, rawValue: stat.value, state: "ready", quality: stat.kind === "lean" ? "low" : "high", accessibleDetail: stat.spoken };
}
