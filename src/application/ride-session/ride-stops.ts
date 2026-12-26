/**
 * Which of a ride's stops are still to come. A stop is behind the rider once
 * the ride goes by it earlier than where they are and not again further on:
 * without that, a turn missed after lunch planned the way back to lunch.
 */

import type { Coordinate, StopPoint } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";
import { haversine } from "@/domain/geometry/analysis";

import { addedStopLabel, chainage, nearestAlong, pointAlong } from "./rejoin-splice";

/** GPS wobble at the stop itself is not having left it. */
const LEFT_IT_METERS = 25;
/** A stop beside the road the line only touches by its first point is one the line comes from, not to. */
const BESIDE_METERS = 60;
/** No stop is this far from the line that visits it. */
const NOT_ON_THIS_LINE_METERS = 1_000;

export interface NextStop {
  readonly label: string;
  readonly coordinate: Coordinate;
  /** The ride's own stop; absent for one added on the way. */
  readonly stopId?: string;
  readonly alongMeters: number;
}

function passFrom(line: readonly Coordinate[], chain: readonly number[], at: Coordinate, from: number, to: number): { readonly alongMeters: number; readonly offMeters: number } {
  const alongMeters = nearestAlong(line, chain, at, from, to);
  return { alongMeters, offMeters: haversine(pointAlong(line, chain, alongMeters).coordinate, at) };
}

/** Whether the rider, this far along the line, has the stop behind them. */
export function stopPassed(line: readonly Coordinate[], chain: readonly number[], alongMeters: number, stop: Coordinate): boolean {
  if (line.length < 2) return false;
  const ahead = passFrom(line, chain, stop, alongMeters, Number.POSITIVE_INFINITY);
  if (ahead.offMeters > NOT_ON_THIS_LINE_METERS) return true;
  if (ahead.alongMeters <= alongMeters + 1 && alongMeters <= 1) return ahead.offMeters > BESIDE_METERS;
  return alongMeters > 1 && passFrom(line, chain, stop, 0, alongMeters).offMeters + LEFT_IT_METERS < ahead.offMeters;
}

/** The next stop the rider could skip: one of the ride's own with a name, or one added on the way. */
export function nextStopAhead(input: {
  readonly line: readonly Coordinate[];
  readonly alongMeters: number;
  /** The ride's own stops not yet visited, in riding order. */
  readonly pending: readonly StopPoint[];
  readonly instructions?: readonly RouteInstruction[] | undefined;
}): NextStop | null {
  const { line, alongMeters, pending, instructions = [] } = input;
  if (line.length < 2) return null;
  const chain = chainage(line);
  const own = pending[0];
  // A checkpoint without a name only holds the ride to its road.
  const planned: NextStop | null = own?.label === undefined || own.label.trim() === ""
    ? null
    : { label: own.label, coordinate: own.coordinate, stopId: own.id, alongMeters: nearestAlong(line, chain, own.coordinate, alongMeters) };
  for (const instruction of instructions) {
    const label = addedStopLabel(instruction);
    const coordinate = instruction.geometryIndex === undefined ? undefined : line[instruction.geometryIndex];
    if (label === null || coordinate === undefined) continue;
    const at = chain[instruction.geometryIndex as number] as number;
    if (at <= alongMeters + LEFT_IT_METERS) continue;
    return planned !== null && planned.alongMeters <= at ? planned : { label, coordinate, alongMeters: at };
  }
  return planned;
}
