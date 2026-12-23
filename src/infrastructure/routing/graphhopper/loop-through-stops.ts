import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import type { Coordinate } from "@/domain/ride/types";

/**
 * A timed loop that also has to visit the rider's stops. The engine's own round
 * trip carries no stops, and riding there and back ignores the time asked (a
 * 2 h loop with a coffee stop came back as 59 minutes). So one leg, the first
 * or the last, is drawn wide through two passing points, far enough out that
 * the whole ring is about the length asked. The passing points only shape the
 * line: they are never stops and never spoken.
 */

const METERS_PER_DEGREE = 111_320;
/** How far a ring is turned at most, so a re-asked seed lands on other roads. */
const TURN_RADIANS = 0.35;

interface Flat { readonly x: number; readonly y: number }

function turnFor(seed: number): number {
  // Neighbouring seeds differ in side and leg already; the multiplier spreads the turn.
  return ((Math.imul(seed, 0x9e3779b1) >>> 0) / 0xffffffff - 0.5) * 2 * TURN_RADIANS;
}

export function loopThroughStops(
  request: Pick<ProviderRouteRequest, "origin" | "stops">,
  ring: { readonly meters: number; readonly seed: number; readonly heading?: number },
): Coordinate[] {
  const { origin, stops } = request;
  const eastScale = METERS_PER_DEGREE * Math.max(0.01, Math.cos((origin.lat * Math.PI) / 180));
  const flat = (at: Coordinate): Flat => ({ x: (at.lon - origin.lon) * eastScale, y: (at.lat - origin.lat) * METERS_PER_DEGREE });
  const back = ({ x, y }: Flat): Coordinate => ({ lon: origin.lon + x / eastScale, lat: origin.lat + y / METERS_PER_DEGREE });
  const span = (a: Flat, b: Flat): number => Math.hypot(b.x - a.x, b.y - a.y);

  const home: Flat = { x: 0, y: 0 };
  const visits = stops.map(flat);
  const ends = [home, ...visits, home];
  const wire = (): Coordinate[] => [origin, ...stops, origin].map(({ lon, lat }) => ({ lon, lat }));
  if (visits.length === 0) return wire();

  // A bearing asked for belongs to the way out.
  const outbound = ring.heading !== undefined || (ring.seed & 2) === 0;
  const from = outbound ? home : visits.at(-1)!;
  const to = outbound ? visits[0]! : home;
  const chord = span(from, to);
  const straight = ends.slice(1).reduce((sum, point, at) => sum + span(ends[at]!, point), 0) - chord;
  const wide = ring.meters - straight;
  // The stops already fill the ride: nothing to add.
  if (wide <= chord || wide <= 0) return wire();

  // A stop at the start itself has no direction of its own.
  const along = chord < 1 ? { x: 1, y: 0 } : { x: (to.x - from.x) / chord, y: (to.y - from.y) / chord };
  const across = { x: -along.y, y: along.x };
  // Three equal sides: out, across, and in to the far end.
  const side = wide / 3;
  const overhang = (side - chord) / 2;
  const height = Math.sqrt(Math.max(0, side * side - overhang * overhang));
  const asked = ring.heading === undefined ? null : (ring.heading * Math.PI) / 180;
  const left = asked === null ? (ring.seed & 1) === 0 : across.x * Math.sin(asked) + across.y * Math.cos(asked) >= 0;
  const turn = turnFor(ring.seed);
  const up = height * Math.cos(turn) * (left ? 1 : -1);
  const slide = height * Math.sin(turn);
  const passing = (distance: number): Coordinate => back({
    x: from.x + along.x * (distance + slide) + across.x * up,
    y: from.y + along.y * (distance + slide) + across.y * up,
  });
  const points = [passing(-overhang), passing(-overhang + side)];
  const line = wire();
  return outbound ? [line[0]!, ...points, ...line.slice(1)] : [...line.slice(0, -1), ...points, line.at(-1)!];
}
