"use client";

/**
 * "Good roads near you": under the kinds of stop in "Where to?", the twisty
 * roads this ride has the time to reach, each drawn as it really bends. One tap
 * puts a road in the ride. Nothing shows until they are here, or if they fail.
 */

import { useEffect, useMemo, useState } from "react";

import { boundsAround, goodRoadsNear, rideRoadViaPoints, type InfoFeature, type MapLayersSource } from "@/application/map-layers";
import { formatDistance } from "@/application/planner/measurements";
import type { Coordinate } from "@/domain/ride/types";
import { RouteLinePreview } from "@/ui/explore/RouteLinePreview";

const SHOWN = 4;
/** Out to the road and home again leaves a loop time to be a ride: 18 miles for two hours. */
const REACH_METERS_PER_MINUTE = 240;

export interface GoodRoadsAsk {
  readonly source: MapLayersSource;
  /** Where the ride starts. */
  readonly from: Coordinate;
  readonly minutes: number;
  /** What the ride already goes by. */
  readonly inRide: readonly string[];
  readonly onRide: (entry: Coordinate, exit: Coordinate, name: string) => void;
}

export function GoodRoads({ source, from: { lat, lon }, minutes, inRide, onRide }: GoodRoadsAsk) {
  const [features, setFeatures] = useState<readonly InfoFeature[]>([]);
  const reach = minutes * REACH_METERS_PER_MINUTE;
  useEffect(() => {
    const leaving = new AbortController();
    source.load(boundsAround([lon, lat], reach), ["great-roads"], leaving.signal).then((result) => { if (!leaving.signal.aborted) setFeatures(result.features); }, () => undefined);
    return () => leaving.abort();
  }, [source, lat, lon, reach]);
  const roads = useMemo(() => goodRoadsNear(features, [lon, lat], reach, SHOWN, inRide), [features, lon, lat, reach, inRide]);
  if (roads.length === 0) return null;
  return (
    <section className="og-next__roads" aria-labelledby="next-good-roads" data-testid="next-good-roads">
      <h2 id="next-good-roads">Good roads near you</h2>
      <ul className="og-next__near">
        {roads.map((road) => (
          <li key={road.id}>
            <button type="button" aria-label={`Ride ${road.name}, ${road.detail ?? "twisty"}, ${formatDistance(road.awayMeters)} away`} onClick={() => {
              const ends = rideRoadViaPoints(road.line, [lon, lat]);
              if (ends !== null) onRide({ lon: ends[0][0], lat: ends[0][1] }, { lon: ends[1][0], lat: ends[1][1] }, road.name);
            }}>
              <RouteLinePreview line={road.line.map(([x, y]) => ({ lon: x, lat: y }))} name={road.name} className="og-next__near-line og-routes__shape" square />
              <span><strong>{road.name}</strong><small>{road.detail}</small></span>
              <span className="og-place-search__miles">{formatDistance(road.awayMeters)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
