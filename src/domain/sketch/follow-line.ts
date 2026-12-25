/** Turns a ride's own line into what a drawn route sends, so the router follows it. */

import { haversine } from "@/domain/geometry/analysis";
import { findDeadEndSpurs, type DeadEndSpur } from "@/domain/geometry/dead-end-spurs";
import type { Coordinate } from "@/domain/ride/types";
import { resampleSketchCorridor, shapeAwareSketchAnchors, sliceLineByAlong } from "./snap";
import { MAX_SKETCH_REQUEST_ANCHORS } from "./types";

/** Via points this close to a stop would only fight it over which side of the road to use. */
const CLEAR_OF_STOP_METERS = 200;

/** A drawn route's anchors and band for `line`, with stops `stopsAlong` metres along it visited in their places. */
export function lineSketch(line: readonly Coordinate[], corridorPoints: number, stopsAlong: readonly number[] = []) {
  const anchors = shapeAwareSketchAnchors(line, { maxAnchors: MAX_SKETCH_REQUEST_ANCHORS })
    .filter((anchor, index, all) => index === 0 || index === all.length - 1 || stopsAlong.every((along) => Math.abs(along - anchor.alongMeters) > CLEAR_OF_STOP_METERS));
  return {
    anchors: anchors.map((anchor) => anchor.at),
    stopsAfter: stopsAlong.map((along) => anchors.filter((anchor, index) => index < anchors.length - 1 && anchor.alongMeters <= along).length),
    corridor: resampleSketchCorridor(line, corridorPoints),
    endpointPolicy: "preserve-existing" as const,
    nearLoop: false,
    topologyHints: [],
    derivedEndpoints: null,
  };
}

/** Cutting one dead end off can bare the shorter one it branched from. */
const MAX_CUTS = 3;

/**
 * The ride's line with every dead-end road it rides down and back left off;
 * `null` when there is none, or when cutting does not clear them.
 */
export function rideWithoutDeadEnds(line: readonly Coordinate[]): readonly Coordinate[] | null {
  let rest = line;
  for (let cut = 0; cut <= MAX_CUTS; cut += 1) {
    const spurs = findDeadEndSpurs(rest);
    if (spurs.length === 0) return cut === 0 || rest.length < 2 ? null : rest;
    rest = cutOff(rest, spurs);
  }
  return null;
}

function cutOff(line: readonly Coordinate[], spurs: readonly DeadEndSpur[]): readonly Coordinate[] {
  const kept: Coordinate[] = [];
  let cursor = 0;
  for (const { turnaroundMeters, oneWayMeters } of spurs) {
    const leave = turnaroundMeters - oneWayMeters;
    if (leave > cursor) kept.push(...sliceLineByAlong(line, cursor, leave));
    cursor = Math.max(cursor, turnaroundMeters + oneWayMeters);
  }
  kept.push(...sliceLineByAlong(line, cursor, Number.POSITIVE_INFINITY));
  return kept;
}

/** Shorter than this, riding there and back is the width of a crossroads. */
const SHORTEST_STUB_METERS = 15;
const STUB_ENDS_HERE_METERS = 20;

/** The line without the short way past a corner and back at these spots, or `null` when none of them is one. */
export function rideWithoutStubs(line: readonly Coordinate[], turnedRound: readonly Coordinate[]): readonly Coordinate[] | null {
  const stubs = findDeadEndSpurs(line, SHORTEST_STUB_METERS)
    .filter(({ turnaround }) => turnedRound.some((spot) => haversine(spot, turnaround) <= STUB_ENDS_HERE_METERS));
  return stubs.length === 0 ? null : cutOff(line, stubs);
}
