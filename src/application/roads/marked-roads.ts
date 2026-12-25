/**
 * Roads a rider marked for themselves: ones they like, and ones they never want
 * to be sent down again.
 *
 * A mark is private to this device. A road never wanted is kept off by small
 * squares along it, with room between them: riding along it is shut, crossing
 * it is not. What a ride does with the marks is always measured on the ride's
 * own line, never taken from having asked.
 */

import { chainage, nearestAlong, pointAlong } from "@/application/ride-session/rejoin-splice";
import { cutLine, fewerPoints, piecesOf } from "@/application/planner/keep-stretch";
import { shortRoad } from "@/application/planner/ride-set";
import { haversine } from "@/domain/geometry/analysis";
import { boxesIntersect, boundingBoxOf, indexRoute, padBox } from "@/domain/geometry/line-index";
import { DEFAULT_SPAN_EVALUATION_POLICY, distanceToLineMeters, metersRidden } from "@/domain/road/spans";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

export type RoadMark = "like" | "never";

export interface MarkedRoad {
  readonly id: string;
  readonly mark: RoadMark;
  /** "River Rd", or `null` when the road has no name. */
  readonly name: string | null;
  /** The marked road; a single point when only a spot was marked. */
  readonly line: readonly Coordinate[];
  readonly markedAtMs: number;
}

/** A road of a ride, as a rider points at it. */
export interface RideRoad {
  readonly name: string | null;
  readonly fromMeters: number;
  readonly toMeters: number;
}

export const NO_NAME = "that road";
export const roadName = (road: Pick<MarkedRoad, "name" | "line">): string => road.name ?? (road.line.length < 2 ? "that spot" : NO_NAME);

/** This much of a long road either side of the finger is the road the rider means. */
const REACH_METERS = 6_500;
/** With no name to say where it ends, less of it. */
const UNNAMED_REACH_METERS = 1_600;
/** A road passed through for less than this is a corner, not a road to like or to shun. */
const LEAST_METERS = 250;

/** The road of a ride at a spot beside its line; `null` when the line is not that near. */
export function roadAt(line: readonly Coordinate[], instructions: readonly RouteInstruction[] | undefined, at: Coordinate, withinMeters: number): RideRoad | null {
  if (line.length < 2) return null;
  const chain = chainage(line);
  const total = chain.at(-1)!;
  const along = nearestAlong(line, chain, at, 0, total);
  if (haversine(pointAlong(line, chain, along).coordinate, at) > withinMeters) return null;
  const piece = piecesOf(chain, instructions).find(({ from, to }) => along >= from && along <= to) ?? { name: "", from: 0, to: total };
  const reach = piece.name === "" ? UNNAMED_REACH_METERS : REACH_METERS;
  const [fromMeters, toMeters] = [Math.max(piece.from, along - reach), Math.min(piece.to, along + reach)];
  return toMeters - fromMeters < LEAST_METERS ? null : { name: piece.name === "" ? null : shortRoad(piece.name), fromMeters, toMeters };
}

/** The roads a ride is mostly on, longest first, each once: its longest piece. */
export function roadsOf(line: readonly Coordinate[], instructions: readonly RouteInstruction[] | undefined, most: number): readonly RideRoad[] {
  if (line.length < 2) return [];
  const best = new Map<string, RideRoad>();
  for (const { name, from, to } of piecesOf(chainage(line), instructions)) {
    const said = name === "" || /^(ramp|exit)\b/i.test(name) ? "" : shortRoad(name);
    const had = best.get(said);
    if (said !== "" && to - from >= LEAST_METERS && (had === undefined || to - from > had.toMeters - had.fromMeters)) best.set(said, { name: said, fromMeters: from, toMeters: to });
  }
  return [...best.values()].sort((a, b) => b.toMeters - b.fromMeters - (a.toMeters - a.fromMeters)).slice(0, most);
}

export function lineOfRoad(line: readonly Coordinate[], { fromMeters, toMeters }: RideRoad): readonly Coordinate[] {
  return fewerPoints(cutLine(line, chainage(line), fromMeters, toMeters));
}

/** Side roads and driveways join between these; a road shut this often is no use to go along. */
const SPOT_EVERY_METERS = 400;
const ROAD_HALF_SIDE_METERS = 25;
/** A finger on a map is not that exact. */
const SPOT_HALF_SIDE_METERS = 60;

const METERS_PER_DEGREE_LAT = 111_320;

/** A closed square around a point. */
export function squareRing(point: Coordinate, halfSideMeters: number): readonly Coordinate[] {
  const dLat = halfSideMeters / METERS_PER_DEGREE_LAT;
  const dLon = dLat / Math.max(0.01, Math.cos((point.lat * Math.PI) / 180));
  const [west, east, south, north] = [Math.max(-180, point.lon - dLon), Math.min(180, point.lon + dLon), Math.max(-90, point.lat - dLat), Math.min(90, point.lat + dLat)];
  return [{ lon: west, lat: south }, { lon: east, lat: south }, { lon: east, lat: north }, { lon: west, lat: north }, { lon: west, lat: south }];
}

export interface StayOffRide {
  /** Where the ride starts, stops and ends. The road next to one of them has to be ridden to get there. */
  readonly places: readonly Coordinate[];
  /** The line already being ridden: what it takes of a marked road, the rider has seen and said yes to. */
  readonly ownLine?: readonly Coordinate[];
}

/** A place this near a road is on it, and may need this much of it to reach another. */
const ON_ROAD_METERS = 60;
const WAY_OUT_METERS = 1_500;

/** The squares that keep a ride off the roads never wanted, the nearest road first. */
export function stayOffRings(roads: readonly MarkedRoad[], { places, ownLine }: StayOffRide): readonly (readonly Coordinate[])[] {
  const reached = roads.flatMap(({ mark, line }) => {
    if (mark !== "never" || line.length === 0) return [];
    const from = places.map((place) => ({ place, away: distanceToLineMeters(place, line) }));
    return [{ line, away: Math.min(...from.map(({ away }) => away)), on: from.filter(({ away }) => away <= ON_ROAD_METERS).map(({ place }) => place) }];
  }).sort((a, b) => (a.away === b.away ? 0 : a.away - b.away));
  const rings = reached.flatMap(({ line, on }) => ringsAlong(line).filter((ring) => !on.some((place) => haversine(place, middleOf(ring)) < WAY_OUT_METERS)));
  if (rings.length === 0 || ownLine === undefined || ownLine.length < 2) return rings;
  const own = indexRoute(ownLine);
  return rings.filter((ring) => ![middleOf(ring), ...ring].some((point) => own.passesWithin(point, 40)));
}

const middleOf = (square: readonly Coordinate[]): Coordinate => ({ lon: (square[0]!.lon + square[2]!.lon) / 2, lat: (square[0]!.lat + square[2]!.lat) / 2 });

function ringsAlong(line: readonly Coordinate[]): readonly (readonly Coordinate[])[] {
  if (line.length < 2) return line.map((point) => squareRing(point, SPOT_HALF_SIDE_METERS));
  const chain = chainage(line);
  const total = chain.at(-1)!;
  const count = Math.max(1, Math.round(total / SPOT_EVERY_METERS));
  // Never at its ends: those are junctions other roads need.
  return Array.from({ length: count }, (_, index) => squareRing(pointAlong(line, chain, ((index + 0.5) * total) / count).coordinate, ROAD_HALF_SIDE_METERS));
}

const MEASURE = { ...DEFAULT_SPAN_EVALUATION_POLICY, coverageSampleMeters: 40 };
/** Crossing a road, or the corner where two meet, is not riding it. */
const RIDDEN_METERS = 160;
/** This near, a rider may wonder why the ride does not take it. */
const NEARBY_METERS = 1_500;

/** What a ride does with the roads never wanted: which it stays off nearby, and which it rides after all. */
export function heldOff(roads: readonly MarkedRoad[], ride: readonly Coordinate[]): { readonly off: readonly string[]; readonly on: readonly { readonly name: string; readonly meters: number }[] } {
  const off = new Set<string>();
  const on = new Map<string, number>();
  const box = ride.length === 0 ? null : boundingBoxOf(ride);
  for (const road of roads) {
    if (box === null || road.mark !== "never" || road.line.length === 0 || !boxesIntersect(padBox(boundingBoxOf(road.line), NEARBY_METERS), box)) continue;
    const name = roadName(road);
    const meters = road.line.length < 2 ? 0 : metersRidden(road.line, "either", ride, MEASURE);
    if (meters >= RIDDEN_METERS || (road.line.length < 2 && distanceToLineMeters(road.line[0]!, ride) <= SPOT_HALF_SIDE_METERS / 2)) on.set(name, (on.get(name) ?? 0) + meters);
    else if (road.line.some((point) => distanceToLineMeters(point, ride) <= NEARBY_METERS)) off.add(name);
  }
  return { off: [...off].filter((name) => !on.has(name)), on: [...on].map(([name, meters]) => ({ name, meters })) };
}

/** The same road, marked before: most of either is the other. */
const SAME_SHARE = 0.6;
export function sameRoad(a: readonly Coordinate[], b: readonly Coordinate[]): boolean {
  if (a.length < 2 || b.length < 2) return a.length === b.length && a.length === 1 && haversine(a[0]!, b[0]!) < SPOT_HALF_SIDE_METERS;
  const [shorter, longer] = chainage(a).at(-1)! <= chainage(b).at(-1)! ? [a, b] : [b, a];
  return metersRidden(shorter, "either", longer, MEASURE) >= SAME_SHARE * chainage(shorter).at(-1)!;
}

/** A road has one mark: the newest. */
export function withMark(roads: readonly MarkedRoad[], road: MarkedRoad): readonly MarkedRoad[] {
  return [road, ...roads.filter((other) => !sameRoad(other.line, road.line))];
}

/** Reads stored text; what does not parse as a mark is dropped, never guessed. */
export function parseMarkedRoads(text: string | null): readonly MarkedRoad[] {
  if (text === null) return [];
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[]).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { id, mark, name, line, markedAtMs } = item as Record<string, unknown>;
    const isPoint = (value: unknown): value is Coordinate => {
      if (typeof value !== "object" || value === null) return false;
      const { lon, lat } = value as Record<string, unknown>;
      return typeof lon === "number" && typeof lat === "number" && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
    };
    if (typeof id !== "string" || (mark !== "like" && mark !== "never") || (name !== null && typeof name !== "string") || typeof markedAtMs !== "number"
      || !Array.isArray(line) || line.length === 0 || !line.every(isPoint)) return [];
    return [{ id, mark, name, line: line.map(({ lon, lat }) => ({ lon, lat })), markedAtMs }];
  });
}
