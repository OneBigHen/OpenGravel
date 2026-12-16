import { haversine } from "@/domain/geometry/analysis";
import { routeLegs } from "@/domain/route/legs";
import type { Coordinate, DepartureIntent, RideIntent, StopPoint, TimeIntent } from "@/domain/ride/types";

/**
 * Arrive-by planning (NV-09). The rider names when they want to be there; the
 * departure the briefing (weather window, traffic) is about follows from the
 * chosen route's time, and moves with it when the route changes. The document
 * keeps only the arrival — the departure is derived, so undo never fights it.
 */

export interface ArrivalTarget {
  /** `YYYY-MM-DD` on the rider's calendar. */
  readonly date: string;
  /** `HH:MM`, 24-hour, rider local time. */
  readonly localTime: string;
}

/** Slack the planner allows around the arrival, as the advisor already uses. */
export const ARRIVE_BY_TOLERANCE_MINUTES = 15;

export function arriveByTime(target: ArrivalTarget): Extract<TimeIntent, { kind: "arriveBy" }> {
  return {
    kind: "arriveBy",
    date: target.date,
    localTime: target.localTime,
    toleranceMinutes: ARRIVE_BY_TOLERANCE_MINUTES,
  };
}

export function arrivalTargetOf(time: TimeIntent): ArrivalTarget | null {
  return time.kind === "arriveBy" ? { date: time.date, localTime: time.localTime } : null;
}

/** The arrival as an instant, read in the device's time zone; null if malformed. */
export function arrivalInstant(target: ArrivalTarget): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(target.date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(target.localTime)) {
    return null;
  }
  const [year, month, day] = target.date.split("-").map(Number) as [number, number, number];
  const [hours, minutes] = target.localTime.split(":").map(Number) as [number, number];
  const at = new Date(year, month - 1, day, hours, minutes, 0, 0);
  return Number.isFinite(at.getTime()) ? at : null;
}

/** The arrival at instant `ms`, on the device's calendar and clock (the zone `arrivalInstant` reads it back in), to the minute. */
export function arrivalTargetAt(ms: number): ArrivalTarget | null {
  if (!Number.isFinite(ms)) return null;
  const at = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return { date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, localTime: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
}

/** The arrival a `datetime-local` value names, or null. */
export function arrivalFromInput(value: string): ArrivalTarget | null {
  const match = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)/.exec(value);
  return match === null ? null : { date: match[1] as string, localTime: match[2] as string };
}

/** `YYYY-MM-DDTHH:mm`, the value a `datetime-local` field holds. */
export function arrivalInputValue(target: ArrivalTarget): string {
  return `${target.date}T${target.localTime}`;
}

/**
 * The departure that arrives on time for a ride of `durationSeconds`. Pure: it
 * does not read the clock, so a departure already in the past is still
 * returned as that instant — `arrivalIsLate` says so.
 */
export function departureForArrival(target: ArrivalTarget, durationSeconds: number): DepartureIntent | null {
  const arrive = arrivalInstant(target);
  if (arrive === null || !Number.isFinite(durationSeconds) || durationSeconds < 0) return null;
  return { kind: "future", at: new Date(arrive.getTime() - durationSeconds * 1000).toISOString() };
}

/** True when leaving now already misses the arrival by more than the tolerance. */
export function arrivalIsLate(target: ArrivalTarget, durationSeconds: number, now: Date): boolean {
  const arrive = arrivalInstant(target);
  if (arrive === null || !Number.isFinite(durationSeconds)) return false;
  const earliest = now.getTime() + durationSeconds * 1000;
  return earliest > arrive.getTime() + ARRIVE_BY_TOLERANCE_MINUTES * 60_000;
}

/** The stays the ride plans at its stops (a sunset's show), in seconds. */
export function lingerSeconds(stops: readonly Pick<StopPoint, "lingerMinutes">[]): number {
  return stops.reduce((sum, stop) => sum + (Number.isFinite(stop.lingerMinutes) ? (stop.lingerMinutes as number) * 60 : 0), 0);
}

function lineMeters(line: readonly Coordinate[]): number {
  let meters = 0;
  for (let index = 1; index < line.length; index += 1) meters += haversine(line[index - 1]!, line[index]!);
  return meters;
}

/**
 * Seconds from the start to where the ride's arrival applies, on the route
 * the rider is looking at: the whole ride and every stay for the finish, or,
 * for an arrival at a stop ("at the overlook by 4:22"), the legs up to that
 * stop and the stays before it. The legs share the route's own time out by
 * distance, never invented; `null` when the stop is not on this line (a route
 * still planning for an older ride), so the caller keeps the authored departure.
 */
export function arrivalLeadSeconds(
  intent: Pick<RideIntent, "time" | "start" | "stops" | "finish">,
  line: readonly Coordinate[],
  durationSeconds: number,
): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) return null;
  const time = intent.time;
  const at = time.kind === "arriveBy" ? time.atStopId : undefined;
  if (at === undefined) return durationSeconds + lingerSeconds(intent.stops);
  const index = intent.stops.findIndex((stop) => stop.id === at);
  if (index === -1 || intent.start === null) return null;
  const end = intent.finish ?? intent.start;
  const points = [intent.start.coordinate, ...intent.stops.map((stop) => stop.coordinate), end.coordinate];
  const stays = lingerSeconds(intent.stops.slice(0, index));
  const legs = routeLegs(line, points, { distanceMeters: lineMeters(line), durationSeconds });
  let seconds = 0;
  for (let leg = 1; leg <= index + 1; leg += 1) {
    const measured = legs[leg];
    if (measured?.kind !== "measured" || measured.durationSeconds === null) {
      // An overlook often sits up a footpath, past the legs' lane-wide reach of the road:
      // read where the road comes nearest it instead, within a short walk.
      const share = nearestShare(line, intent.stops[index]!.coordinate);
      return share === null ? null : share * durationSeconds + stays;
    }
    seconds += measured.durationSeconds;
  }
  return seconds + stays;
}

/** How far a stop may sit from the road it is reached by and still be read along it: a short walk. */
const STOP_REACH_METERS = 1_500;

/** The share of the line, by distance, to where it comes nearest `point`; `null` past a short walk. */
function nearestShare(line: readonly Coordinate[], point: Coordinate): number | null {
  let along = 0, best = Number.POSITIVE_INFINITY, bestAlong = 0;
  for (let index = 0; index < line.length; index += 1) {
    if (index > 0) along += haversine(line[index - 1]!, line[index]!);
    const away = haversine(line[index]!, point);
    if (away < best) { best = away; bestAlong = along; }
  }
  return best <= STOP_REACH_METERS && along > 0 ? bestAlong / along : null;
}
