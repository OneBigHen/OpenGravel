/**
 * Where a route's name sits on the map (UX rework phase 9).
 *
 * Choices usually share their first and last miles, so a label at each line's
 * midpoint would stack three names on one road. Each label goes instead where
 * its line is farthest from every other choice, within the middle of the ride,
 * which is where a rider looks to tell the options apart.
 */

import type { Coordinate } from "@/domain/ride/types";

/** Samples per line: enough to find the spread, cheap enough for every render. */
const SAMPLES = 48;
/** Labels stay off the shared ends of the ride. */
const MIDDLE = { from: 0.15, to: 0.85 } as const;

function sample(line: readonly Coordinate[], count: number): readonly Coordinate[] {
  if (line.length <= count) return line;
  const step = (line.length - 1) / (count - 1);
  return Array.from({ length: count }, (_, index) => line[Math.round(index * step)]!);
}

/** Squared distance in a local equirectangular frame: only compared, never shown. */
function spread(a: Coordinate, b: Coordinate): number {
  const cosLat = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const dx = (a.lon - b.lon) * cosLat;
  const dy = a.lat - b.lat;
  return dx * dx + dy * dy;
}

/** A name is wider than it is high, so two of them side by side need this much more room than one above the other. */
const NAME_WIDTH = 2.5;
/** Two names closer than this share of the map the rides cover would touch, and the map then drops one. */
const NAMES_APART = 0.12;

function room(a: Coordinate, b: Coordinate): number {
  return spread({ lat: a.lat, lon: a.lon / NAME_WIDTH }, { lat: b.lat, lon: b.lon / NAME_WIDTH });
}

/**
 * The anchor for each line's label, in input order; `null` for a line too short
 * to carry one. Lines are compared by vertex position along them, which is
 * close enough for choosing a spot to write a name.
 */
export function routeLabelAnchors(
  lines: readonly (readonly Coordinate[])[],
  /** Marked points a name must not sit on: start, finish, stops (DV-09). */
  keepClear: readonly Coordinate[] = [],
): readonly (Coordinate | null)[] {
  const samples = lines.map((line) => sample(line, SAMPLES * 2));
  const all = samples.flat();
  const far = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);
  const apart = all.length === 0 ? 0
    : (NAMES_APART * Math.max(far(all.map(({ lat }) => lat)), far(all.map(({ lon }) => lon)) * Math.cos((all[0]!.lat * Math.PI) / 180))) ** 2;
  /** Each line's places for a name, with how far each is from everything that is not this line. */
  const places = lines.map((line, index) => {
    if (line.length < 2) return null;
    const others = samples.filter((_, other) => other !== index);
    if (keepClear.length > 0) others.push(keepClear);
    if (others.length === 0) return [{ at: line[Math.floor((line.length - 1) / 2)]!, clear: 0 }];
    const first = Math.floor((line.length - 1) * MIDDLE.from);
    const last = Math.ceil((line.length - 1) * MIDDLE.to);
    return sample(line.slice(first, last + 1), SAMPLES)
      .map((at) => ({ at, clear: others.reduce((least, other) => other.reduce((nearest, vertex) => Math.min(nearest, spread(at, vertex)), least), Number.POSITIVE_INFINITY) }))
      .sort((a, b) => b.clear - a.clear);
  });
  // The ride with the best place of its own takes it; the others keep off its name.
  const anchors: (Coordinate | null)[] = lines.map(() => null);
  const named: Coordinate[] = [];
  const turns = places.flatMap((spots, index) => (spots === null ? [] : [{ index, spots }])).sort((a, b) => b.spots[0]!.clear - a.spots[0]!.clear);
  for (const { index, spots } of turns) {
    const free = spots.find(({ at }) => named.every((name) => room(at, name) >= apart)) ?? spots[0]!;
    named.push(free.at);
    anchors[index] = { lat: free.at.lat, lon: free.at.lon };
  }
  return anchors;
}
