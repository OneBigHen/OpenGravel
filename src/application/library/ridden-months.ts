/**
 * The Ridden list by month, with what each month and this year add up to.
 *
 * Totals count the recordings themselves: measured distance and moving time.
 * A ride belongs to the month it was ridden in, by the rider's own clock, so
 * renaming it later moves nothing.
 */

export interface RiddenRide {
  readonly savedAt: string;
  readonly recordedTrack?: {
    readonly startedAt?: string | undefined;
    readonly summary: { readonly distanceMeters: number; readonly movingSeconds: number };
  };
}

export interface RiddenTotals {
  readonly rides: number;
  readonly meters: number;
  readonly movingSeconds: number;
}

export interface RiddenMonth<Ride extends RiddenRide> {
  /** `2026-12`. */
  readonly key: string;
  /** "December", or "December 2025" for another year. */
  readonly label: string;
  readonly totals: RiddenTotals;
  /** Newest first. */
  readonly rides: readonly Ride[];
}

/** When the ride was ridden: its first fix, else the day it was saved. */
export function riddenAt(ride: RiddenRide): Date {
  const started = new Date(ride.recordedTrack?.startedAt ?? ride.savedAt);
  return Number.isNaN(started.getTime()) ? new Date(ride.savedAt) : started;
}

export function riddenTotals(rides: readonly RiddenRide[]): RiddenTotals {
  return rides.reduce<RiddenTotals>((sum, { recordedTrack }) => ({
    rides: sum.rides + 1,
    meters: sum.meters + Math.max(0, recordedTrack?.summary.distanceMeters ?? 0),
    movingSeconds: sum.movingSeconds + Math.max(0, recordedTrack?.summary.movingSeconds ?? 0),
  }), { rides: 0, meters: 0, movingSeconds: 0 });
}

export function riddenMonths<Ride extends RiddenRide>(rides: readonly Ride[], now: Date): readonly RiddenMonth<Ride>[] {
  const months = new Map<string, { readonly at: Date; readonly rides: Ride[] }>();
  for (const ride of [...rides].sort((a, b) => riddenAt(b).getTime() - riddenAt(a).getTime())) {
    const at = riddenAt(ride);
    const key = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
    const month = months.get(key);
    if (month === undefined) months.set(key, { at, rides: [ride] });
    else month.rides.push(ride);
  }
  return [...months].map(([key, month]) => ({
    key,
    label: new Intl.DateTimeFormat(undefined, { month: "long", ...(month.at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).format(month.at),
    totals: riddenTotals(month.rides),
    rides: month.rides,
  }));
}
