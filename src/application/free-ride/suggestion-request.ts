import { newPointId, newShapingId } from "@/domain/ride/ids";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import type { RideDocument } from "@/domain/ride/types";
import { haversine } from "@/domain/geometry/analysis";
import { deepFreeze } from "@/domain/util/freeze";

const EARTH_RADIUS_METERS = 6_371_000;

function destinationPoint(origin: Coordinate, headingDegrees: number, distanceMeters: number): Coordinate {
  const angularDistance = distanceMeters / EARTH_RADIUS_METERS;
  const bearing = headingDegrees * Math.PI / 180;
  const latitude = origin.lat * Math.PI / 180;
  const longitude = origin.lon * Math.PI / 180;
  const destinationLatitude = Math.asin(
    Math.sin(latitude) * Math.cos(angularDistance) +
    Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const destinationLongitude = longitude + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
    Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(destinationLatitude),
  );
  return {
    lon: ((destinationLongitude * 180 / Math.PI + 540) % 360) - 180,
    lat: destinationLatitude * 180 / Math.PI,
  };
}

/** Build a short, forward segment request without dropping authored constraints. */
export function buildLiveSuggestionIntent(input: {
  readonly document: RideDocument;
  readonly origin: Coordinate;
  readonly headingDegrees: number;
  readonly accuracyMeters: number;
  readonly at: string;
  readonly segmentDistanceMeters: number;
}): RideIntent {
  if (!Number.isFinite(input.headingDegrees) || input.headingDegrees < 0 || input.headingDegrees >= 360) {
    throw new RangeError("heading must be a finite compass bearing");
  }
  if (!Number.isFinite(input.accuracyMeters) || input.accuracyMeters < 0) {
    throw new RangeError("GPS accuracy must be a finite non-negative distance");
  }
  if (!Number.isFinite(input.segmentDistanceMeters) || input.segmentDistanceMeters <= 0 || input.segmentDistanceMeters > 10_000) {
    throw new RangeError("suggestion segment distance must be between 0 and 10000 meters");
  }
  const intent = input.document.intent;
  const pointProvenance = {
    type: "gps" as const,
    accuracyMeters: input.accuracyMeters,
    observedAt: input.at,
  };
  return deepFreeze({
    ...intent,
    shape: "destination",
    // These anchors describe the authored destination route. The live segment
    // has its own nearby endpoint; keep global bike, surface, access and avoid
    // constraints below, but do not send an old itinerary as this segment's path.
    stops: [],
    shaping: [],
    sketch: null,
    longTrip: null,
    start: {
      id: newPointId(), kind: "start", coordinate: { ...input.origin },
      provenance: pointProvenance,
    },
    finish: {
      id: newPointId(), kind: "finish",
      coordinate: destinationPoint(input.origin, input.headingDegrees, input.segmentDistanceMeters),
      provenance: pointProvenance,
    },
  });
}

/**
 * Onto a good road and along it to its end, under the ride's own bike, surface,
 * access and avoid constraints. Its start and a point halfway shape the way, so
 * the answer rides the road rather than a quicker one beside it.
 */
/** A road's drawn end often overshoots the junction, and aiming at it buys a U-turn: aim a little way in. */
const INTO_THE_ROAD_METERS = 80;

function pointInto(road: readonly Coordinate[]): Coordinate {
  let left = INTO_THE_ROAD_METERS;
  for (let index = 1; index < road.length; index += 1) {
    const from = road[index - 1]!;
    const to = road[index]!;
    const meters = haversine(from, to);
    if (meters >= left) {
      const share = left / meters;
      return { lon: from.lon + (to.lon - from.lon) * share, lat: from.lat + (to.lat - from.lat) * share };
    }
    left -= meters;
  }
  return road.at(-1)!;
}

export function buildGoodRoadIntent(input: {
  readonly document: RideDocument;
  readonly origin: Coordinate;
  readonly road: readonly Coordinate[];
  readonly accuracyMeters: number;
  readonly at: string;
}): RideIntent {
  if (!Number.isFinite(input.accuracyMeters) || input.accuracyMeters < 0) {
    throw new RangeError("GPS accuracy must be a finite non-negative distance");
  }
  const { road } = input;
  if (road.length < 2) throw new RangeError("a road has at least two points");
  const shape = road.length === 2 ? [pointInto(road)] : [pointInto(road), road[Math.floor((road.length - 1) / 2)]!];
  return deepFreeze({
    ...input.document.intent,
    shape: "destination",
    stops: [],
    shaping: shape.map((coordinate) => ({
      id: newShapingId(), kind: "shape" as const, coordinate: { ...coordinate }, source: "import" as const,
    })),
    sketch: null,
    longTrip: null,
    start: {
      id: newPointId(), kind: "start", coordinate: { ...input.origin },
      provenance: { type: "gps" as const, accuracyMeters: input.accuracyMeters, observedAt: input.at },
    },
    finish: {
      id: newPointId(), kind: "finish", coordinate: { ...road.at(-1)! },
      provenance: { type: "derived" as const, reason: "the end of a good road ahead in Free Ride" },
    },
  });
}
