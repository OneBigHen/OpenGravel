/**
 * What a finished ride is called until the rider names it. Every ride from home
 * starts in the same town, so the town alone made My rides a column of one name.
 */

import { namedRoads, shortRoad } from "@/application/planner/ride-set";
import { haversine } from "@/domain/geometry/analysis";
import type { PlannedRideName } from "@/application/persistence/ride-focus-pointer";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

/** Ending this close to the start is a loop. */
const LOOP_CLOSES_METERS = 1_000;
/** A loop shorter than this is a trip round the block: it keeps the town's name. */
const LOOP_WORTH_NAMING_METERS = 5_000;
/** The planned road names the ride only when the plan was ridden, not when it was given up early. */
const RODE_THE_PLAN = 0.9;

export interface RideNameInput {
  readonly trace: readonly Coordinate[];
  readonly riddenMeters: number;
  /** The turns the ride followed; none on a Free Ride. */
  readonly instructions?: readonly RouteInstruction[] | undefined;
  /** The best road known to have been ridden, by name. */
  readonly road: string | null;
  readonly town: string | null;
  readonly endTown: string | null;
  /** What the rider picked: the ride's own name, and where a one-way ride was going. */
  readonly planned?: PlannedRideName | undefined;
}

/** "Souderton Rd loop", "Hatboro to New Hope", or null when nothing honest is better than the town. */
export function rideName(input: RideNameInput): string | null {
  const start = input.trace[0];
  const end = input.trace.at(-1);
  if (start === undefined || end === undefined ) return null;
  const plannedMeters = (input.instructions ?? []).reduce((sum, step) => sum + step.distanceMeters, 0);
  const rodeThePlan = plannedMeters > 0 && input.riddenMeters >= plannedMeters * RODE_THE_PLAN;
  if (rodeThePlan && input.planned?.title) return input.planned.title;
  if (haversine(start, end) <= LOOP_CLOSES_METERS) {
    if (input.riddenMeters < LOOP_WORTH_NAMING_METERS) return null;
    const road = (rodeThePlan ? namedRoads(input.instructions)[0] : undefined) ?? input.road;
    return road === null ? null : `${shortRoad(road)} loop`;
  }
  const from = input.town?.split(",")[0]?.trim() ?? "";
  const finish = input.planned?.finish ?? null;
  const gotThere = finish !== null && haversine(end, finish.coordinate) <= LOOP_CLOSES_METERS;
  const to = (gotThere ? finish.label : input.endTown)?.split(",")[0]?.trim() ?? "";
  return from === "" || to === "" || from === to ? null : `${from} to ${to}`;
}
