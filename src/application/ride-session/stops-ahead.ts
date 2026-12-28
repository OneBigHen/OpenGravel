/**
 * Cool stuff ahead: when to ask again, and where the answered places are now.
 *
 * The provider judges each place for the minute the rider gets there. Everything
 * the screen says about distance is worked out here, on the phone, from the fix
 * in hand, so it stays true between asks and a place gone by drops without one.
 */

import type { ArrivalState, AskAgain, PlaceKind } from "@/application/places";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

const METERS_PER_MILE = 1609.344;

/** Used when nobody has named a pace yet. */
export const DEFAULT_ASK_AGAIN: AskAgain = { afterMiles: 5, afterSeconds: 120 };
/** Never asked more often than this, whatever the provider says. */
export const MIN_ASK_GAP_MS = 40_000;
/** An answer older than this judged an arrival that is no longer the rider's. */
export const ANSWER_STALE_MS = 15 * 60_000;
/** This much of the ride ahead is sent: the provider looks 60 miles along. */
export const SENT_AHEAD_METERS = 70 * METERS_PER_MILE;
/** Behind by more than this along the line is passed. */
const PASSED_METERS = 150;
/** A place further than this off the line is not on this ride any more (the provider looks 5 miles off). */
const OFF_LINE_METERS = 7 * METERS_PER_MILE;
/** With no route: straight-line miles to road miles, the provider's own factor. */
const ROAD_FACTOR = 1.3;

export interface StopAhead {
  readonly id: string;
  readonly kind: PlaceKind;
  readonly name: string;
  readonly coordinate: Coordinate;
  readonly state: Extract<ArrivalState, "on" | "open" | "soon" | "unknown">;
  /** "On until 1 PM", "Hours not known": the provider's words for the arrival. */
  readonly text: string;
  /** An overlook, a waterfall, a state park, a battlefield: worth the stop with no hours to know. `text` says what it is, never that it is open. */
  readonly openAir?: true;
  /** Events only: when it ends, when the source says. */
  readonly endsAt: string | null;
}

/** Fit for the card on the map: on or open when the rider is there, or a place that keeps no hours. */
export const worthTheMap = ({ state, openAir }: Pick<StopAhead, "state" | "openAir">): boolean => state !== "unknown" || openAir === true;

export type StopsAheadBody =
  | { readonly availability: "available"; readonly stops: readonly StopAhead[]; readonly askAgain: AskAgain }
  | { readonly availability: "unavailable"; readonly stops: readonly []; readonly reason: string; readonly retryable: boolean };

export interface LastAsk {
  readonly atMs: number;
  readonly position: Coordinate;
  readonly again: AskAgain;
}

export function shouldAsk(input: { readonly nowMs: number; readonly position: Coordinate; readonly last: LastAsk | null }): boolean {
  const { last } = input;
  if (last === null) return true;
  const elapsed = input.nowMs - last.atMs;
  if (elapsed < MIN_ASK_GAP_MS) return false;
  return elapsed >= last.again.afterSeconds * 1000
    || haversine(last.position, input.position) >= last.again.afterMiles * METERS_PER_MILE;
}

/** The nearest point of the line between two distances along it, and how far off it is. */
function nearestOnLine(
  line: readonly Coordinate[],
  point: Coordinate,
  fromMeters: number,
  toMeters: number,
): { readonly along: number; readonly off: number } | null {
  let best: { along: number; off: number } | null = null;
  let start = 0;
  const scale = Math.cos((point.lat * Math.PI) / 180);
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]!;
    const b = line[index]!;
    const length = haversine(a, b);
    const end = start + length;
    if (end >= fromMeters && start <= toMeters) {
      const dx = (b.lon - a.lon) * scale;
      const dy = b.lat - a.lat;
      const square = dx * dx + dy * dy;
      const t = square === 0 ? 0 : Math.max(0, Math.min(1, ((point.lon - a.lon) * scale * dx + (point.lat - a.lat) * dy) / square));
      const off = haversine(point, { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t });
      // A tie goes to the earlier pass: an out-and-back reaches it on the way out first.
      if (best === null || off < best.off - 25) best = { along: start + length * t, off };
    }
    start = end;
  }
  return best;
}

/** The ride still to come, from the rider on; the whole line when the distance along it is unknown. */
export function remainingLine(line: readonly Coordinate[], alongMeters: number | null): readonly Coordinate[] {
  if (alongMeters === null) return line;
  const out: Coordinate[] = [];
  let along = 0;
  for (let index = 0; index < line.length; index += 1) {
    if (index > 0) along += haversine(line[index - 1]!, line[index]!);
    if (along < alongMeters) continue;
    if (out.length === 0 && index > 0) out.push(line[index - 1]!);
    out.push(line[index]!);
    if (along > alongMeters + SENT_AHEAD_METERS) break;
  }
  return out.length >= 2 ? out : line.slice(-2);
}

/** Where a stop sits on the ride: metres along the line and off it, or `null` when it is not on what is left. */
export function placeOnRide(
  line: readonly Coordinate[],
  stop: Coordinate,
  riderAlongMeters: number,
): { readonly along: number; readonly off: number } | null {
  const found = nearestOnLine(line, stop, Math.max(0, riderAlongMeters - 500), riderAlongMeters + SENT_AHEAD_METERS);
  return found === null || found.off > OFF_LINE_METERS ? null : found;
}

function bearing(from: Coordinate, to: Coordinate): number {
  const radians = Math.PI / 180;
  const lat1 = from.lat * radians;
  const lat2 = to.lat * radians;
  const dLon = (to.lon - from.lon) * radians;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) / radians + 360) % 360;
}

export type Distance =
  | { readonly passed: true }
  | { readonly passed: false; readonly meters: number };

export function distanceToStop(input: {
  readonly position: Coordinate;
  readonly headingDegrees: number | null;
  readonly stop: Coordinate;
  /** Guided rides: the rider's and the stop's places on the line. */
  readonly riderAlongMeters: number | null;
  readonly onRide: { readonly along: number; readonly off: number } | null;
  /** Free rides: the closest the rider has been to it, straight-line. */
  readonly closestMeters: number | null;
}): Distance {
  if (input.onRide !== null && input.riderAlongMeters !== null) {
    const along = input.onRide.along - input.riderAlongMeters;
    return along < -PASSED_METERS ? { passed: true } : { passed: false, meters: Math.max(0, along) + input.onRide.off };
  }
  const straight = haversine(input.position, input.stop);
  if (input.headingDegrees !== null && straight > 300) {
    const swing = Math.abs(((bearing(input.position, input.stop) - input.headingDegrees + 540) % 360) - 180);
    if (swing > 100) return { passed: true };
  }
  if (input.closestMeters !== null && straight > input.closestMeters + 800) return { passed: true };
  return { passed: false, meters: straight * ROAD_FACTOR };
}

/** "Winter Farmers Market in 9 mi · On until 1 PM". */
export function stopAheadText(stop: Pick<StopAhead, "name" | "text">, meters: number): string {
  const miles = meters / METERS_PER_MILE;
  const far = miles < 0.2 ? "just ahead" : miles < 0.95 ? "in under 1 mi" : `in ${Math.round(miles)} mi`;
  return `${stop.name} ${far} · ${stop.text}`;
}

/** Whether it will be over by the time the rider, at this pace, gets there. */
export function overOnArrival(stop: Pick<StopAhead, "endsAt">, meters: number, nowMs: number, mph = 35): boolean {
  const end = Date.parse(stop.endsAt ?? "");
  return Number.isFinite(end) && nowMs + (meters / METERS_PER_MILE / mph) * 3_600_000 >= end;
}

/** The glance card on the map: near enough to matter, far enough to decide. */
export const CARD_MIN_MILES = 1;
export const CARD_MAX_MILES = 15;
export const CARD_SHOWS_MS = 25_000;
export const CARD_GAP_MS = 10 * 60_000;
/** A parkway has an overlook every mile: one outdoor stop is news, the next is not for this long. */
export const OPEN_AIR_GAP_MS = 30 * 60_000;

/**
 * Whether the card may be on the map now: `start` the first time for a place,
 * `keep` while that showing lasts, `null` otherwise. One showing per place per
 * ride, one card every ten minutes at most, and an outdoor place every thirty;
 * the menu row carries it on.
 */
export function glanceCard(input: {
  readonly nowMs: number;
  readonly id: string;
  readonly meters: number;
  /** The last card shown this ride. */
  readonly last: { readonly id: string; readonly atMs: number } | null;
  /** This place has had its card. */
  readonly had: boolean;
  /** It is an outdoor place that keeps no hours. */
  readonly openAir?: boolean | undefined;
  /** When the last card for one of those was shown this ride. */
  readonly lastOpenAirMs?: number | null | undefined;
}): "start" | "keep" | null {
  const miles = input.meters / METERS_PER_MILE;
  if (miles < CARD_MIN_MILES || miles > CARD_MAX_MILES) return null;
  const { last, nowMs } = input;
  if (last?.id === input.id && nowMs - last.atMs < CARD_SHOWS_MS) return "keep";
  if (input.had || (last !== null && nowMs - last.atMs < CARD_GAP_MS)) return null;
  if (input.openAir === true && input.lastOpenAirMs != null && nowMs - input.lastOpenAirMs < OPEN_AIR_GAP_MS) return null;
  return "start";
}

/**
 * Whether an outdoor place, its own card behind it or not yet due, should make
 * room for a place known to be open. Not before the next card may show: until
 * then a swap would only move what the rider is reading.
 */
export function outdoorGivesWay(input: Pick<Parameters<typeof glanceCard>[0], "nowMs" | "last" | "had" | "openAir" | "lastOpenAirMs">): boolean {
  const { nowMs, last, lastOpenAirMs } = input;
  if (input.openAir !== true || last === null || nowMs - last.atMs < CARD_GAP_MS) return false;
  return input.had || (lastOpenAirMs != null && nowMs - lastOpenAirMs < OPEN_AIR_GAP_MS);
}

/** "9 mi · On until 1 PM": the card's second line. */
export function stopCardDetail(stop: Pick<StopAhead, "text">, meters: number): string {
  return `${Math.round(meters / METERS_PER_MILE)} mi · ${stop.text}`;
}
