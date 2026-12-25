/** Turns a ride's own line into what a drawn route sends, so the router follows it. */

import { findDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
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
    const kept: Coordinate[] = [];
    let cursor = 0;
    for (const { turnaroundMeters, oneWayMeters } of spurs) {
      const leave = turnaroundMeters - oneWayMeters;
      if (leave > cursor) kept.push(...sliceLineByAlong(rest, cursor, leave));
      cursor = Math.max(cursor, turnaroundMeters + oneWayMeters);
    }
    kept.push(...sliceLineByAlong(rest, cursor, Number.POSITIVE_INFINITY));
    rest = kept;
  }
  return null;
}
