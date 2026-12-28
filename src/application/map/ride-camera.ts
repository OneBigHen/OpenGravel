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
  /** Free Ride: stand back far enough to see the good roads around, not just this street. */
  readonly roaming?: boolean;
  /** The bearing the camera had, kept when nothing better is known. */
  readonly previousBearing: number | null;
}

/** The tilt on the open road: low enough to see the road climb and bend away. */
export const RIDE_CAMERA_PITCH = 60;
/** The tilt at a junction: from higher up, one street is told from the next. */
export const TURN_CAMERA_PITCH = 46;

/** Where the hills stand up the camera sits lower: on the open road the far ridges and the sky come into view. */
const HILL_OPEN_PITCH = 74;
/** With bends coming it looks from higher up, or the near hillside hides the next one. */
const HILL_BENDS_PITCH = 66;
const HILL_TURN_PITCH = 54;
/** The lowest the map may ever look: any lower and the ground is a sliver. */
export const MAX_MAP_PITCH = 78;
/** The road read for bends, and how much longer than a straight line it is when it counts as all bends. */
const BENDS_AHEAD_METERS = 700;
const ALL_BENDS_EXCESS = 0.2;

/** Below this speed a GPS course is noise (a walking pace). */
const COURSE_MIN_SPEED_MPS = 2.5;
/** How far ahead the route's own direction is read. */
const ROUTE_LOOKAHEAD_METERS = 60;
/** Further than this from the line, its direction says nothing about the rider. */
const ROUTE_NEAR_METERS = 80;
/** The camera comes down to a turn over this stretch, and is there by its end: never in one jump. */
const TURN_FAR_METERS = 380;
const TURN_NEAR_METERS = 120;
const TURN_ZOOM = 16.9;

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

/** 0 for a straight road ahead, 1 for one that is all bends. */
export function bendsAhead(line: readonly Coordinate[], position: Coordinate): number {
  const nearest = nearestOnLine(line, position);
  if (nearest === null || nearest.meters > ROUTE_NEAR_METERS) return 0;
  let travelled = 0;
  let straight = 0;
  let from = nearest.point;
  for (let index = nearest.index + 1; index < line.length && travelled < BENDS_AHEAD_METERS; index += 1) {
    const next = line[index]!;
    travelled += haversine(from, next);
    from = next;
    straight = haversine(nearest.point, from);
  }
  if (travelled < 1) return 0;
  return Math.min(1, Math.max(0, (1 - straight / travelled) / ALL_BENDS_EXCESS));
}

export function rideCameraFor(input: RideCameraInput): RideCamera {
  const moving = input.speedMps !== null && input.speedMps >= COURSE_MIN_SPEED_MPS;
  const course = moving && input.headingDegrees !== null && Number.isFinite(input.headingDegrees)
    ? ((input.headingDegrees % 360) + 360) % 360
    : null;
  const bearing = course ?? routeBearingAt(input.routeLine, input.position) ?? input.previousBearing;
  let zoom = zoomForSpeed(input.speedMps) - (input.roaming === true ? ROAMING_ZOOM_OUT : 0);
  const near = input.maneuverMeters === null ? 0 : Math.min(1, Math.max(0, (TURN_FAR_METERS - input.maneuverMeters) / (TURN_FAR_METERS - TURN_NEAR_METERS)));
  const eased = near * near * (3 - 2 * near);
  zoom += Math.max(0, TURN_ZOOM - zoom) * eased;
  const hillPitch = HILL_OPEN_PITCH + (HILL_BENDS_PITCH - HILL_OPEN_PITCH) * bendsAhead(input.routeLine, input.position);
  return { center: input.position, bearing, zoom, hillPitch: hillPitch + (HILL_TURN_PITCH - hillPitch) * eased, pitch: RIDE_CAMERA_PITCH + (TURN_CAMERA_PITCH - RIDE_CAMERA_PITCH) * eased };
}
