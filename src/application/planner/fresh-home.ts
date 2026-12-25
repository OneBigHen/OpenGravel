/**
 * "Familiar out, fresh back": the way out stays as it is, and the way home goes
 * over roads the rider has not recorded yet.
 *
 * New means "not in this phone's recorded rides": the rider may well know a road
 * from before. Without a recording there is nothing to say. The recordings never
 * leave the phone; the planner is only asked for ways home and this module
 * counts which one is new.
 */

import type { QuietAnswer, QuietRide } from "@/application/planner/quiet-plan";
import { goesAlong } from "@/application/planner/other-way";
import { assessPersonalRoadHistory, type PersonalRideTrace } from "@/application/roads/personal-road-history";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import { haversine } from "@/domain/geometry/analysis";
import { newPointId, newShapingId } from "@/domain/ride/ids";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import { rideWithoutDeadEnds } from "@/domain/sketch/follow-line";
import { bearingDegrees, cumulativeMeters, sliceLineByAlong } from "@/domain/sketch/snap";

const METERS_PER_MILE = 1609.344;
/** Fewer new miles than this is not another way home. */
const LEAST_GAIN_METERS = 3 * METERS_PER_MILE;
const LEAST_GAIN_SHARE = 0.2;
/** A road out this close to home is not where a ride turns for home. */
const TURN_FROM = 0.35;
const TURN_TO = 0.65;
/** Still the ride that was asked for, in miles and in time. */
const SHORTEST = 0.75;
const LONGEST = 1.2;
/** Roads are longer than the line between two places. */
const ROAD_FACTOR = 1.3;
/** A mile of bends or gravel counts this much on top of being new: a ride home on plain new roads is a poor trade for it. */
const GOOD_MILE = 1.5;
/** Ways home put together and checked before giving up: each check is one more question to the planner. */
const MOST_CHECKS = 3;
/** "The way out stays the same" is checked on nearly all of it: its last stretch may go round a corner at the turn. */
const WAY_OUT = 0.95;
const SAME_WAY_OUT = 0.97;

const lengthOf = (line: readonly Coordinate[]): number => cumulativeMeters(line).at(-1) ?? 0;

/** The recordings that come near `line`; the others cannot have ridden it. */
export function tracesNear(line: readonly Coordinate[], traces: readonly PersonalRideTrace[]): readonly PersonalRideTrace[] {
  const box = (points: readonly Coordinate[]) => points.reduce((all, { lon, lat }) => [Math.min(all[0], lon), Math.min(all[1], lat), Math.max(all[2], lon), Math.max(all[3], lat)] as const, [180, 90, -180, -90] as readonly [number, number, number, number]);
  const [west, south, east, north] = box(line);
  return traces.filter(({ geometry }) => {
    const [w, s, e, n] = box(geometry);
    return w <= east + 0.01 && e >= west - 0.01 && s <= north + 0.01 && n >= south - 0.01;
  });
}

export interface Newness {
  readonly newMeters: number;
  readonly totalMeters: number;
}

/** How much of `line` is in none of the recordings; `null` when there are no recordings at all. */
export function newnessOf(line: readonly Coordinate[], traces: readonly PersonalRideTrace[]): Newness | null {
  if (traces.length === 0 || line.length < 2) return null;
  const read = assessPersonalRoadHistory(line, tracesNear(line, traces));
  return read === null ? { newMeters: lengthOf(line), totalMeters: lengthOf(line) } : { newMeters: read.newMeters, totalMeters: read.totalMeters };
}

/** The ride out to its farthest place, and the ride home from there. */
export function outAndBack(line: readonly Coordinate[]): { readonly out: readonly Coordinate[]; readonly back: readonly Coordinate[] } | null {
  const home = line[0];
  if (home === undefined || line.length < 4) return null;
  const along = cumulativeMeters(line);
  const total = along.at(-1)!;
  const turn = line.reduce((best, point, at) => {
    if (along[at]! < total * TURN_FROM || along[at]! > total * TURN_TO) return best;
    return best < 0 || haversine(home, point) > haversine(home, line[best]!) ? at : best;
  }, -1);
  return turn < 1 ? null : { out: line.slice(0, turn + 1), back: line.slice(turn) };
}

/** Miles of the way home the rider has recorded before: what another way home could replace. */
export function knownOnTheWayHome(line: readonly Coordinate[], traces: readonly PersonalRideTrace[]): number {
  const halves = outAndBack(line);
  const read = halves === null ? null : newnessOf(halves.back, traces);
  return read === null ? 0 : read.totalMeters - read.newMeters;
}

/** Whether there is enough known road on the way home to look for another. */
export const worthAnotherWayHome = (knownMeters: number): boolean => knownMeters >= LEAST_GAIN_METERS;

const away = (from: Coordinate, bearing: number, meters: number): Coordinate => {
  const [turn, lat] = [(bearing * Math.PI) / 180, (from.lat * Math.PI) / 180];
  return { lat: from.lat + (Math.cos(turn) * meters) / 111_320, lon: from.lon + (Math.sin(turn) * meters) / (111_320 * Math.cos(lat)) };
};

/** Places to be led past on the way home, to either side and as far out as the ride's length allows; `null` is straight home. */
export function placesHome(turn: Coordinate, home: Coordinate, backMeters: number): readonly (Coordinate | null)[] {
  const straight = haversine(turn, home);
  const wide = Math.max(straight * 0.25, Math.sqrt(Math.max(0, (backMeters / ROAD_FACTOR / 2) ** 2 - (straight / 2) ** 2)));
  const middle = { lat: (turn.lat + home.lat) / 2, lon: (turn.lon + home.lon) / 2 };
  const heading = bearingDegrees(turn, home);
  const side = (degrees: number, meters: number): Coordinate => away(middle, heading + degrees, meters);
  return [null, side(90, wide), side(-90, wide), side(90, wide / 2), side(-90, wide / 2)];
}

/** The way from `turn` home as a ride of its own, on the same kind of roads. */
export function wayHomeIntent(intent: RideIntent, turn: Coordinate, home: Coordinate, past: Coordinate | null): RideIntent {
  const provenance = { type: "derived", reason: "way home" } as const;
  return {
    ...intent, shape: "destination", time: { kind: "none" }, stops: [], loopHeading: "any",
    start: { id: newPointId(), kind: "start", coordinate: turn, provenance }, finish: { id: newPointId(), kind: "finish", coordinate: home, provenance },
    shaping: past === null ? [] : [{ id: newShapingId(), kind: "shape", coordinate: past, source: "advisor" }],
  };
}

export type FreshHome =
  | { readonly status: "found"; readonly ride: QuietRide; readonly newMeters: number }
  /** Every other way home the planner knows is as familiar, or makes another ride of it. */
  | { readonly status: "none"; /** There are ways home on new roads, and each is back after the rider has to be. */ readonly late: boolean }
  | { readonly status: "failed" };

/**
 * Looks for the way home with the most new, good miles. The ride put together
 * from the way out and that way home is planned once more as a whole, along its
 * own line: the answer is the router's, never a line glued together here.
 */
export async function freshWayHome({ intent, line, durationSeconds, traces, tooLate = () => false, ask }: {
  readonly intent: RideIntent;
  readonly line: readonly Coordinate[];
  readonly durationSeconds: number;
  readonly traces: readonly PersonalRideTrace[];
  /** A ride this long is back later than the rider has to be. */
  readonly tooLate?: (seconds: number) => boolean;
  readonly ask: (intent: RideIntent, keepLine?: readonly Coordinate[]) => Promise<QuietAnswer>;
}): Promise<FreshHome> {
  const halves = outAndBack(line);
  const [home, turn] = [line.at(-1), halves?.back[0]];
  if (halves === null || home === undefined || turn === undefined) return { status: "none", late: false };
  const { out, back } = halves;
  const [total, backMeters] = [lengthOf(line), lengthOf(back)];
  // Riding home the way one came is no new road either.
  const known = [...traces, { geometry: out }];
  const isNew = (way: readonly Coordinate[]): number => newnessOf(way, known)?.newMeters ?? 0;
  const least = isNew(back) + Math.max(LEAST_GAIN_METERS, backMeters * LEAST_GAIN_SHARE);
  const cleanLine = countDeadEndSpurs(line) === 0;
  const outMeters = lengthOf(out);
  const wayOut = out.length < 2 ? out : sliceLineByAlong(out, 0, outMeters * WAY_OUT);
  const answers = await Promise.all(placesHome(turn, home, backMeters).map((past) => ask(wayHomeIntent(intent, turn, home, past))));
  const ways = answers.flatMap((way) => {
    if (typeof way === "string") return [];
    const clean = countDeadEndSpurs(way.line) === 0 ? way.line : rideWithoutDeadEnds(way.line);
    if (clean === null) return [];
    const joined = [...out, ...clean.slice(1)];
    // Where the two halves meet, both can have used the last stretch of road: it is a dead end only of the ride they make.
    const whole = cleanLine ? rideWithoutDeadEnds(joined) ?? joined : joined;
    const length = lengthOf(whole);
    const fresh = isNew(clean);
    if (fresh < least || length < total * SHORTEST || length > total * LONGEST) return [];
    return [{ whole, worth: fresh + GOOD_MILE * ((way.bendMeters ?? 0) + (way.surface?.gravel ?? 0) + (way.surface?.dirt ?? 0)) }];
  }).sort((a, b) => b.worth - a.worth);
  let unanswered = answers.some((way) => way === "failed");
  let late = false;
  for (const { whole } of ways.slice(0, MOST_CHECKS)) {
    const ride = await ask({ ...intent, loopHeading: "any" }, whole);
    if (ride === "failed") { unanswered = true; continue; }
    if (ride === "blocked" || ride.deadEnd || !goesAlong(ride.line, whole) || ride.durationSeconds > durationSeconds * LONGEST || ride.durationSeconds < durationSeconds * SHORTEST) continue;
    // What is promised is measured on the router's own ride: the way out as it was, and enough new road on the way home.
    if (!goesAlong(sliceLineByAlong(ride.line, 0, outMeters * WAY_OUT), wayOut, SAME_WAY_OUT)) continue;
    if (isNew(sliceLineByAlong(ride.line, outMeters * WAY_OUT, Infinity)) < least) continue;
    if (tooLate(ride.durationSeconds)) { late = true; continue; }
    return { status: "found", ride, newMeters: newnessOf(ride.line, traces)?.newMeters ?? 0 };
  }
  // "None" is only said when every way was answered.
  return late ? { status: "none", late } : unanswered ? { status: "failed" } : { status: "none", late };
}
