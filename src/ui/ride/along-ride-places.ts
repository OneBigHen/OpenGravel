/**
 * Place search answers, ordered against the ride (maps-for-riders §3).
 *
 * A maps app lists search results by "best match"; a rider already riding a line
 * asks a narrower question — *where is it relative to me?* — so every answer is
 * measured on the ride's own line:
 *
 * - **On a guided ride** it is asked around the rider and at a few spots down the
 *   road (`searchSpots`). Places on the way come first, in riding order
 *   (`nextPassAlong`); the rest, off the route or behind, by how near they are.
 *   What stopping costs is derived from the line's own remaining distance and
 *   time, not from a guess about road speed.
 * - **In Free Ride there is no line**, so distance from the rider is the only
 *   honest order, and it is stated as "away" rather than "ahead".
 * - **Unknown stays unknown.** Without a fix, or with a line too short to
 *   project onto, a row carries no distance at all instead of a made-up zero;
 *   without a measured ride time there is no "+N min" at all.
 *
 * Nothing here invents a place, an opening state or a legal status: it only
 * reorders what the geocoder already returned.
 */

import { METERS_PER_MILE, haversineMeters, lineLengthMeters, nextPassAlong, riderAlong as alongOfRider, type LngLat } from "@/application/map-layers";
import { dedupePlaces, normalizedPlaceName, type PlaceMatch, type PlaceSearchOutcome } from "@/application/geocoding/place-search";
import { pointAtMeters } from "@/application/planner/road-looks";
import type { Coordinate } from "@/domain/ride/types";

/** How many answers the ride's search list shows: enough to choose, not a page. */
export const ALONG_RIDE_RESULT_LIMIT = 6;

/** A place one of these is behind the rider; closer than this is "here". */
const BESIDE_METERS = 150;

/** A stop that adds no more than this is on the way, not a trip of its own. */
const ON_THE_WAY_MINUTES = 5;
/** The same, for a ride with no measured pace. */
const ON_THE_WAY_METERS = METERS_PER_MILE;

/** How far down the road a search looks as well: a coffee, a tank, the far end of the day. */
const LOOK_DOWN_THE_ROAD_METERS = [15, 35, 60].map((miles) => miles * METERS_PER_MILE);

/** Where to ask from: the rider first, then the road ahead. A geocoder only knows what is near the spot it is given. */
export function searchSpots(line: readonly Coordinate[], position: Coordinate | null, alongMeters: number | null | undefined): readonly (Coordinate | null)[] {
  if (position === null || line.length < 2) return [position];
  const points = line.map(lngLat);
  const here = alongOfRider(points, lngLat(position), alongMeters);
  const end = lineLengthMeters(points);
  return [position, ...LOOK_DOWN_THE_ROAD_METERS.flatMap((ahead) => (here + ahead < end ? pointAtMeters(line, here + ahead) ?? [] : []))];
}

/** One answer from several spots: a spot that could not be asked costs only its own places. */
export function mergeOutcomes(outcomes: readonly PlaceSearchOutcome[]): PlaceSearchOutcome {
  const answered = outcomes.flatMap((outcome) => (outcome.status === "ok" ? [outcome.places] : []));
  if (answered.length === 0) return outcomes[0] ?? { status: "unavailable", reason: "nothing asked" };
  const byId = new Map(answered.flat().map((place) => [place.id, place]));
  return { status: "ok", places: dedupePlaces([...byId.values()]) };
}

/** One search answer, measured against the ride. */
export interface AlongRidePlace {
  readonly place: PlaceMatch;
  /**
   * Metres along the line ahead of the rider. Negative when the place is behind
   * the rider along the line; `null` when the ride has no line to measure on.
   */
  readonly aheadMeters: number | null;
  /** How far off the line the place is, in metres; `null` without a line. */
  readonly offMeters: number | null;
  /** Straight-line metres from the rider; `null` without a fix. */
  readonly awayMeters: number | null;
  /**
   * Estimated extra minutes the stop adds, at the ride's own remaining pace, or
   * `null` when the ride cannot measure it (no remaining time/distance, or a
   * place behind the rider where "extra" is not two trips off the line).
   */
  readonly extraMinutes: number | null;
}

export interface AlongRidePlaceInput {
  /** The rider's own words. The place they name exactly comes before ones that only sound like it. */
  readonly query?: string;
  readonly places: readonly PlaceMatch[];
  /** The line the rider is following; empty (or one point) in Free Ride. */
  readonly line: readonly Coordinate[];
  readonly position: Coordinate | null;
  /** How far along the line the navigation holds the rider, or `null` when it can't say. */
  readonly alongMeters?: number | null;
  /** The ride's own measured distance and time left, for the detour estimate. */
  readonly remainingMeters?: number | null;
  readonly remainingSeconds?: number | null;
}

function lngLat(coordinate: Coordinate): LngLat {
  return [coordinate.lon, coordinate.lat];
}

/**
 * The ride's own average pace over what is left of it, in metres per second.
 * `null` unless both measurements exist and are positive: an unmeasured ride
 * does not get a guessed speed.
 */
export function remainingPaceMetersPerSecond(
  remainingMeters: number | null | undefined,
  remainingSeconds: number | null | undefined,
): number | null {
  if (remainingMeters === null || remainingMeters === undefined) return null;
  if (remainingSeconds === null || remainingSeconds === undefined) return null;
  if (!Number.isFinite(remainingMeters) || !Number.isFinite(remainingSeconds)) return null;
  if (remainingMeters <= 0 || remainingSeconds <= 0) return null;
  return remainingMeters / remainingSeconds;
}

/**
 * Extra minutes for a place `offMeters` off the line, at `pace`: out to it and
 * back onto the road, rounded to the minute a rider thinks in.
 *
 * `0` is returned as `0` rather than `null` — the stop is on the road and costs
 * nothing — and the surface prints nothing for it, because "+0 min" is noise.
 */
export function detourMinutes(
  offMeters: number | null,
  paceMetersPerSecond: number | null,
): number | null {
  if (offMeters === null || paceMetersPerSecond === null) return null;
  if (!Number.isFinite(offMeters) || !Number.isFinite(paceMetersPerSecond)) return null;
  if (offMeters < BESIDE_METERS) return 0;
  if (paceMetersPerSecond <= 0) return null;
  return Math.max(1, Math.round((2 * offMeters) / paceMetersPerSecond / 60));
}

/**
 * The answers in the order that helps a rider: the ones on the way first, as the
 * road passes them, then everything off the route or behind by how near it is.
 * With no line, nearest to the rider first.
 * With no fix either, the geocoder's own ranking is kept untouched.
 */
export function alongRidePlaces(input: AlongRidePlaceInput): readonly AlongRidePlace[] {
  const { places, position } = input;
  const line = input.line.map(lngLat);
  const onLine = line.length >= 2 && position !== null;
  const pace = remainingPaceMetersPerSecond(input.remainingMeters, input.remainingSeconds);
  // Where the rider sits on the line is the same for every answer.
  const riderAlong = onLine && position !== null
    ? alongOfRider(line, lngLat(position), input.alongMeters)
    : null;

  const rows: AlongRidePlace[] = places.map((place) => {
    if (riderAlong !== null) {
      const projected = nextPassAlong(line, lngLat(place.coordinate), riderAlong);
      const aheadMeters = projected.alongMeters - riderAlong;
      return {
        place,
        aheadMeters,
        offMeters: projected.offMeters,
        awayMeters: haversineMeters(lngLat(position!), lngLat(place.coordinate)),
        // A stop behind the rider is a different question (a U-turn, or a new
        // route), so no detour estimate is claimed for it.
        extraMinutes: aheadMeters < 0 ? null : detourMinutes(projected.offMeters, pace),
      };
    }
    return {
      place,
      aheadMeters: null,
      offMeters: null,
      awayMeters: position === null ? null : haversineMeters(lngLat(position), lngLat(place.coordinate)),
      extraMinutes: null,
    };
  });

  const wanted = input.query === undefined ? "" : normalizedPlaceName(input.query);
  const named = (row: AlongRidePlace): number => (wanted !== "" && normalizedPlaceName(row.place.name) === wanted ? 0 : 1);
  const onTheWay = (row: AlongRidePlace): boolean => row.aheadMeters !== null && row.aheadMeters >= 0 &&
    (row.extraMinutes === null ? (row.offMeters ?? Number.POSITIVE_INFINITY) <= ON_THE_WAY_METERS : row.extraMinutes <= ON_THE_WAY_MINUTES);
  const rank = (row: AlongRidePlace): readonly number[] => (onTheWay(row)
    ? [named(row), 0, row.aheadMeters ?? 0]
    : [named(row), 1, row.awayMeters ?? Number.MAX_VALUE]);
  // The index keeps the geocoder's own order between equally ranked rows.
  return rows
    .map((row, index) => ({ row, by: [...rank(row), index] }))
    .sort((left, right) => left.by.reduce((order, value, at) => order || value - right.by[at]!, 0))
    .map((entry) => entry.row)
    .slice(0, ALONG_RIDE_RESULT_LIMIT);
}

/** "6.2 mi ahead" / "1.2 mi back" / "4.1 mi away"; `null` when unmeasured. */
export function alongRideDistanceLabel(row: AlongRidePlace): string | null {
  if (row.aheadMeters !== null) {
    if (row.aheadMeters < -BESIDE_METERS) return row.awayMeters === null ? "Behind you" : `${milesLabel(row.awayMeters)} back`;
    return row.aheadMeters < BESIDE_METERS ? "Nearby" : `${milesLabel(row.aheadMeters)} ahead`;
  }
  if (row.awayMeters !== null) {
    return row.awayMeters < BESIDE_METERS ? "Nearby" : `${milesLabel(row.awayMeters)} away`;
  }
  return null;
}

/** The extra time as a rider reads it: "~+4 min", or `null` for none worth saying. */
export function alongRideExtraLabel(minutes: number | null): string | null {
  return minutes === null || minutes <= 0 ? null : `~+${minutes} min`;
}

/** Miles the way the ride's own rows print them: one decimal under ten. */
function milesLabel(meters: number): string {
  const value = meters / METERS_PER_MILE;
  return `${value < 10 ? value.toFixed(1) : String(Math.round(value))} mi`;
}
