/**
 * The heading-up ride camera (DV-10): the camera a mounted phone wants, the way
 * Google Maps and Calimoto navigate.
 *
 * - **Heading-up with a tilt.** The road ahead points up the screen. The bearing
 *   is the rider's GPS course while they move fast enough for it to mean
 *   something, else the route's own direction where the rider is, else the
 *   last bearing the camera had (a stopped rider's compass noise must not spin
 *   the map).
 * - **Zoom follows speed and the next turn.** Town speeds see the street, open
 *   road sees further ahead, and an upcoming turn zooms in to show it.
 *
 * Pure, so the rules are tested without a renderer.
 */

import { chainage } from "@/application/ride-session/rejoin-splice";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

export interface RideCamera {
  readonly center: Coordinate;
  /** Degrees clockwise from north; `null` keeps the bearing the map has. */
  readonly bearing: number | null;
  readonly zoom: number;
  readonly pitch: number;
  /** The tilt over raised ground (3D hills). On a flat map it would be a photo sliding away into haze. */
  readonly hillPitch: number;
  /** How much higher up the open map than on the open road the rider stands, 0 to 1: a junction needs room beyond it, not behind. */
  readonly approach?: number;
  /** Pixels to the side the rider stands, away from the bend coming, so its exit is on the screen. */
  readonly shift?: number;
}

export interface RideCameraInput {
  readonly position: Coordinate;
  /** The GPS course, or `null` when the fix did not report one. */
  readonly headingDegrees: number | null;
  readonly speedMps: number | null;
  /** The line being followed; empty in Free Ride. */
  readonly routeLine: readonly Coordinate[];
  /** Metres to the next maneuver, or `null` when there is none. */
  readonly maneuverMeters: number | null;
  /** The rider's matched place along `routeLine`; `null` when the match is not to be trusted. */
  readonly alongMeters?: number | null;
  /** The last frame's `approach` and how long ago it was: after a turn the camera takes its time going back up. */
  readonly previousApproach?: { readonly approach: number; readonly seconds: number } | null;
  /** Free Ride: stand back far enough to see the good roads around, not just this street. */
  readonly roaming?: boolean;
  /** The bearing the camera had, kept when nothing better is known. */
  readonly previousBearing: number | null;
}

/** The tilt on the open road: low enough to see the road climb and bend away. */
export const RIDE_CAMERA_PITCH = 60;
/** The tilt at a junction: from higher up, one street is told from the next. */
export const TURN_CAMERA_PITCH = 46;

/** Where the hills stand up the camera sits lower, the faster the lower: on the open road the far ridges and the sky come into view. */
const HILL_TOWN_PITCH = 60;
const HILL_OPEN_PITCH = 73;
/** With a bend coming it looks from this much higher up, or the near hillside hides it. */
const HILL_BEND_LIFT = 10;
const HILL_TURN_PITCH = 50;
/** The lowest the map may ever look: any lower and the ground is a sliver. */
export const MAX_MAP_PITCH = 78;
/** Below this speed a GPS course is noise (a walking pace). */
const COURSE_MIN_SPEED_MPS = 2.5;
/** How far ahead the route's own direction is read. */
const ROUTE_LOOKAHEAD_METERS = 60;
/** Further than this from the line, its direction says nothing about the rider. */
const ROUTE_NEAR_METERS = 80;
/** The camera comes up over a turn from this far out, or this many seconds, and is there by the end: never in one jump. */
const TURN_FAR_METERS = 320;
const TURN_FAR_SECONDS = 16;
const TURN_NEAR_METERS = 65;
const TURN_ZOOM = 17;
/** Behind a turn it goes back down over about four seconds. */
const SETTLE_PER_SECOND = 0.25;
/** The most the map turns toward a bend before the rider does, and the most they step aside for it. */
const MOST_LEAD_DEGREES = 18;
const MOST_SHIFT_PIXELS = 44;
/** A course this far from the road's own is a U-turn or a bad match, not a bend. */
const LOST_DEGREES = 75;

/** Two levels out: about three miles of road ahead at town speed, five on the open road. */
const ROAMING_ZOOM_OUT = 2;

/** `zoom` for a speed: street level in town, further ahead on open road. */
export function zoomForSpeed(speedMps: number | null): number {
  if (speedMps === null || !Number.isFinite(speedMps)) return 16;
  // Between town (20 mph) and highway (65 mph) it slides: a zoom that stepped jumped at 36 mph and back at 35.
  const share = Math.min(1, Math.max(0, (speedMps - 9) / (29 - 9)));
  return 16.6 - 1.7 * share;
}

/** Initial bearing from `from` to `to`, degrees clockwise from north. */
export function bearingBetween(from: Coordinate, to: Coordinate): number {
  const toRad = Math.PI / 180;
  const lat1 = from.lat * toRad;
  const lat2 = to.lat * toRad;
  const dLon = (to.lon - from.lon) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) / toRad) + 360) % 360;
}

/** Nearest point on segment `a→b` to `p`, in a local flat projection. */
function nearestOnSegment(p: Coordinate, a: Coordinate, b: Coordinate): { point: Coordinate; t: number } {
  const scale = Math.cos((p.lat * Math.PI) / 180);
  const ax = a.lon * scale;
  const bx = b.lon * scale;
  const px = p.lon * scale;
  const dx = bx - ax;
  const dy = b.lat - a.lat;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (p.lat - a.lat) * dy) / lengthSquared));
  return { point: { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t }, t };
}

/** Where the rider is nearest the line: the segment index, the point and how far. */
export function nearestOnLine(
  line: readonly Coordinate[],
  position: Coordinate,
): { readonly index: number; readonly point: Coordinate; readonly meters: number } | null {
  let best: { index: number; point: Coordinate; meters: number } | null = null;
  for (let index = 0; index + 1 < line.length; index += 1) {
    const a = line[index];
    const b = line[index + 1];
    if (a === undefined || b === undefined) continue;
    const { point } = nearestOnSegment(position, a, b);
    const meters = haversine(position, point);
    if (best === null || meters < best.meters) best = { index, point, meters };
  }
  return best;
}

/** The route's direction just ahead of the rider, or `null` when they are off it. */
export function routeBearingAt(line: readonly Coordinate[], position: Coordinate): number | null {
  const nearest = nearestOnLine(line, position);
  if (nearest === null || nearest.meters > ROUTE_NEAR_METERS) return null;
  let travelled = 0;
  let from = nearest.point;
  for (let index = nearest.index + 1; index < line.length; index += 1) {
    const next = line[index];
    if (next === undefined) break;
    travelled += haversine(from, next);
    from = next;
    if (travelled >= ROUTE_LOOKAHEAD_METERS) break;
  }
  if (travelled < 1) return null;
  return bearingBetween(nearest.point, from);
}

const smooth = (from: number, to: number, value: number): number => {
  const share = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return share * share * (3 - 2 * share);
};
const signed = (degrees: number): number => ((degrees % 360) + 540) % 360 - 180;

const chains = new WeakMap<readonly Coordinate[], readonly number[]>();
function chainOf(line: readonly Coordinate[]): readonly number[] {
  const known = chains.get(line);
  if (known !== undefined) return known;
  const chain = chainage(line);
  chains.set(line, chain);
  return chain;
}

function spotAlong(line: readonly Coordinate[], chain: readonly number[], meters: number): Coordinate {
  let low = 0;
  let high = line.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (chain[middle]! <= meters) low = middle;
    else high = middle;
  }
  const a = line[low]!;
  const b = line[high]!;
  const share = Math.min(1, Math.max(0, (meters - chain[low]!) / Math.max(0.001, chain[high]! - chain[low]!)));
  return { lat: a.lat + (b.lat - a.lat) * share, lon: a.lon + (b.lon - a.lon) * share };
}

export interface RoadAhead {
  /** 0 for a straight road, 1 for a hairpin. */
  readonly bend: number;
  /** Degrees to turn the map toward where the road goes. */
  readonly lead: number;
  readonly shift: number;
}
const STRAIGHT_ON: RoadAhead = { bend: 0, lead: 0, shift: 0 };

/**
 * What the next eight seconds of road do, from the rider's own matched place on
 * it: a loop that crosses itself is never read at the wrong crossing. It never
 * reads past the next turn, which the rider has not made yet.
 */
export function roadAhead(line: readonly Coordinate[], alongMeters: number | null, course: number | null, speedMps: number, maneuverMeters: number | null): RoadAhead {
  if (alongMeters === null || course === null || line.length < 2) return STRAIGHT_ON;
  const chain = chainOf(line);
  const reach = Math.min(360, Math.max(85, 45 + speedMps * 8.5));
  const horizon = Math.min(reach, maneuverMeters === null ? reach : maneuverMeters - 8, chain.at(-1)! - alongMeters);
  if (horizon < 24) return STRAIGHT_ON;
  const [a, b, c, d] = [0, 0.24, 0.55, 1].map((share) => spotAlong(line, chain, alongMeters + horizon * share)) as [Coordinate, Coordinate, Coordinate, Coordinate];
  const first = bearingBetween(a, b);
  const second = bearingBetween(b, c);
  const third = bearingBetween(c, d);
  if (Math.abs(signed(first - course)) > LOST_DEGREES) return STRAIGHT_ON;
  const toward = 0.6 * signed(first - course) + 0.28 * signed(second - course) + 0.12 * signed(third - course);
  const most = (value: number, limit: number): number => Math.min(limit, Math.max(-limit, value));
  return {
    bend: smooth(12, 80, Math.abs(signed(second - first)) + Math.abs(signed(third - second))),
    lead: most(toward * 0.52, MOST_LEAD_DEGREES),
    shift: most(-toward * 0.85, MOST_SHIFT_PIXELS),
  };
}

/** At walking speed GPS course is noisy. At a light, keep looking at
 * the junction until we actually turn. At crossings use the matched pass. */
function slowBearing(input: RideCameraInput): number | null {
  const { routeLine, alongMeters, maneuverMeters, previousBearing } = input;
  const nearTurn = maneuverMeters !== null && maneuverMeters <= ROUTE_LOOKAHEAD_METERS;
  if (alongMeters != null && Number.isFinite(alongMeters) && routeLine.length >= 2) {
    const chain = chainOf(routeLine);
    const here = spotAlong(routeLine, chain, alongMeters);
    const reach = Math.min(ROUTE_LOOKAHEAD_METERS, maneuverMeters ?? Infinity);
    const ahead = spotAlong(routeLine, chain, alongMeters + Math.max(0, reach));
    if (haversine(here, ahead) >= 1) {
      const incoming = bearingBetween(here, ahead);
      // Ignore small changes at the light, but follow a new leg between
      // closely spaced turns even before GPS course becomes reliable.
      if (nearTurn && previousBearing !== null && Math.abs(signed(incoming - previousBearing)) < 15) return previousBearing;
      return incoming;
    }
    if (nearTurn && previousBearing !== null) return previousBearing;
    const behind = spotAlong(routeLine, chain, alongMeters - 15);
    if (haversine(behind, here) >= 1) return bearingBetween(behind, here);
  }
  if (nearTurn && previousBearing !== null) return previousBearing;
  return routeBearingAt(routeLine, input.position) ?? previousBearing;
}

export function rideCameraFor(input: RideCameraInput): RideCamera {
  const speed = input.speedMps !== null && Number.isFinite(input.speedMps) ? Math.max(0, input.speedMps) : 0;
  const course = speed >= COURSE_MIN_SPEED_MPS && input.headingDegrees !== null && Number.isFinite(input.headingDegrees)
    ? ((input.headingDegrees % 360) + 360) % 360
    : null;
  const bearing = course ?? slowBearing(input);
  const nearing = input.maneuverMeters === null ? 0 : 1 - smooth(TURN_NEAR_METERS, Math.max(TURN_FAR_METERS, speed * TURN_FAR_SECONDS), input.maneuverMeters);
  const settling = input.previousApproach == null ? 0 : input.previousApproach.approach - Math.max(0, input.previousApproach.seconds) * SETTLE_PER_SECOND;
  const approach = Math.min(1, Math.max(nearing, settling, 0));
  const road = roadAhead(input.routeLine, input.alongMeters ?? null, course, speed, input.maneuverMeters);
  let zoom = zoomForSpeed(input.speedMps) - (input.roaming === true ? ROAMING_ZOOM_OUT : 0);
  zoom += Math.max(0, TURN_ZOOM - zoom) * approach;
  const cruise = HILL_TOWN_PITCH + (HILL_OPEN_PITCH - HILL_TOWN_PITCH) * smooth(7, 23, speed) - road.bend * HILL_BEND_LIFT;
  return {
    center: input.position,
    bearing: bearing === null || road.lead === 0 ? bearing : (bearing + road.lead * (1 - approach) + 360) % 360,
    zoom,
    hillPitch: cruise + (HILL_TURN_PITCH - cruise) * approach,
    pitch: RIDE_CAMERA_PITCH + (TURN_CAMERA_PITCH - RIDE_CAMERA_PITCH) * approach,
    approach,
    shift: road.shift * (1 - approach),
  };
}
