/**
 * Which way is the route? Off the line, the top card has to say it in one
 * glance ("Head back to Main St" / "Turn around"), so this turns the rider's
 * position, their direction of travel and the route line into one of four
 * answers. Pure: no clock, no map, no store.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

export type HeadBackGlyph = "left" | "right" | "straight" | "uturn";

export interface HeadBackDirection {
  readonly glyph: HeadBackGlyph;
  /** Straight-line metres to the nearest point of the route. */
  readonly meters: number;
}

/** More than this far from the direction of travel is "behind you". */
const TURN_AROUND_DEGREES = 120;
/** Within this of the direction of travel is "ahead". */
const AHEAD_DEGREES = 35;

function degrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

/**
 * The glyph and distance to the nearest point of `line` from `position`, given
 * the rider's heading. With no heading (stopped, or no fix of travel) the way
 * back is "straight": the card still names the road, it just cannot say left
 * or right, and it never guesses.
 */
export function headBackDirection(
  line: readonly Coordinate[],
  position: Coordinate,
  headingDegrees: number | null,
): HeadBackDirection | null {
  if (line.length < 2) return null;
  const cosLat = Math.cos((position.lat * Math.PI) / 180);
  const metersPerDegree = 111_320;
  let best: { readonly x: number; readonly y: number; readonly meters: number } | null = null;
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]!;
    const b = line[index]!;
    // Metres east/north of the rider.
    const ax = (a.lon - position.lon) * cosLat * metersPerDegree;
    const ay = (a.lat - position.lat) * metersPerDegree;
    const bx = (b.lon - position.lon) * cosLat * metersPerDegree;
    const by = (b.lat - position.lat) * metersPerDegree;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
    const x = ax + dx * t;
    const y = ay + dy * t;
    const meters = Math.hypot(x, y);
    if (best === null || meters < best.meters) best = { x, y, meters };
  }
  if (best === null) return null;
  if (headingDegrees === null || !Number.isFinite(headingDegrees)) return { glyph: "straight", meters: best.meters };
  // Compass bearing of the route's nearest point, then relative to travel.
  const bearing = (degrees(Math.atan2(best.x, best.y)) + 360) % 360;
  const relative = ((bearing - headingDegrees + 540) % 360) - 180;
  const glyph: HeadBackGlyph =
    Math.abs(relative) > TURN_AROUND_DEGREES
      ? "uturn"
      : Math.abs(relative) <= AHEAD_DEGREES
        ? "straight"
        : relative < 0
          ? "left"
          : "right";
  return { glyph, meters: best.meters };
}

/** The road ahead along a track, far enough on to say which way it goes. */
const TRACK_LOOK_AHEAD_METERS = 50;

/**
 * Following a recorded or drawn track, which has no turns of its own: the arrow
 * says which way it goes from here, or where it is when the rider is off it.
 * A compass bearing ("77° to Start") is no use at a junction.
 */
export function trackGuidance(input: {
  readonly line: readonly Coordinate[];
  readonly position: Coordinate;
  readonly headingDegrees: number | null;
  readonly alongMeters: number;
  /** Metres along the line of the place it leads to next, and its name. */
  readonly nextAlongMeters: number;
  readonly nextName: string;
  readonly offLine: boolean;
}): { readonly glyph: HeadBackGlyph; readonly meters: number; readonly text: string } | null {
  if (input.offLine) {
    const back = headBackDirection(input.line, input.position, input.headingDegrees);
    if (back === null) return null;
    const text = back.glyph === "uturn" ? "Turn around, the track is behind you"
      : back.glyph === "straight" ? "Head back to the track" : `The track is on your ${back.glyph}`;
    return { ...back, text };
  }
  const meters = Math.max(0, input.nextAlongMeters - input.alongMeters);
  const ahead = pointOnLine(input.line, Math.min(input.nextAlongMeters, input.alongMeters + TRACK_LOOK_AHEAD_METERS));
  const glyph = ahead === null ? "straight" : headBackDirection([ahead, ahead], input.position, input.headingDegrees)?.glyph ?? "straight";
  return { glyph, meters, text: glyph === "uturn" ? `Turn around to ${input.nextName}` : `Follow the track to ${input.nextName}` };
}

function pointOnLine(line: readonly Coordinate[], alongMeters: number): Coordinate | null {
  let left = alongMeters;
  for (let index = 1; index < line.length; index += 1) {
    const from = line[index - 1]!;
    const to = line[index]!;
    const length = haversine(from, to);
    if (left <= length) return length === 0 ? to : { lon: from.lon + (to.lon - from.lon) * (left / length), lat: from.lat + (to.lat - from.lat) * (left / length) };
    left -= length;
  }
  return line.at(-1) ?? null;
}

/** Closer than this, a rider not yet placed is only the matcher settling. */
export const TO_ROUTE_MIN_METERS = 40;
/** Past this much ride time a "locating" is mid-ride (a restored ride included), not a start. */
export const TO_ROUTE_START_WINDOW_SECONDS = 180;

/**
 * "Head to the route · 300 ft" for a rider who pressed Start a little way off
 * the line (a parking lot, a driveway), or `null` to keep the neutral
 * "Finding you on the route…". Only before the matcher has ever held the rider
 * on the line and only on a good fix: a mid-ride GPS wobble is never told to
 * head back (the off-route rule needs three deviating fixes for that).
 */
export function toRouteText(input: {
  readonly locating: boolean;
  /** Already judged off the line: no start window, the rider may sit there a while. */
  readonly offRoute?: boolean;
  readonly matchedOnce: boolean;
  readonly fixGood: boolean;
  /** Seconds from the ride's start to this fix; null when either time is unknown. */
  readonly secondsSinceStart: number | null;
  readonly line: readonly Coordinate[];
  readonly position: Coordinate | null;
  readonly formatDistance: (meters: number) => string;
}): string | null {
  if ((!input.locating && input.offRoute !== true) || input.matchedOnce || !input.fixGood || input.position === null) return null;
  // The flag lives in the screen, so a reload forgets it; the ride's own clock
  // does not (Codex review).
  if (input.offRoute !== true && (input.secondsSinceStart === null || !(input.secondsSinceStart <= TO_ROUTE_START_WINDOW_SECONDS))) return null;
  const away = headBackDirection(input.line, input.position, null);
  // Judged off the line, the matcher has settled: no minimum left to wait out.
  if (away === null || (input.offRoute !== true && !(away.meters > TO_ROUTE_MIN_METERS))) return null;
  const distance = input.formatDistance(away.meters);
  if (/\d/.test(distance)) return `Head to the route · ${distance}`;
  // On the line, and the matcher is about to say so: never "Head back" meanwhile.
  return input.offRoute === true ? "Finding you on the route…" : null;
}
