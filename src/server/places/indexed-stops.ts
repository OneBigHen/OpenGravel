/**
 * Stops from our own place file (`server/geocoding/place-index`), in the
 * shapes the map layers, the stops along a ride and the food runs already use.
 *
 * TomTom Search answered all three until the account ran out of credit on
 * 2026-12-23 and fuel along a ride went dark. The file answers inside its area;
 * TomTom is still asked for ground the file doesn't stock. A stop whose hours
 * nobody has given claims none.
 */

import type { PlaceMatch } from "@/application/geocoding/place-search";
import type { InfoFeature, MapLayerBounds, MapLayerId } from "@/application/map-layers";
import { FOOD_RUN_MAX_MILES, FOOD_RUN_MIN_MILES, isChain, isNotAStop, type FoodRunId } from "@/application/places/food-runs";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { IndexedPlace, PlaceIndex, StopKind } from "@/server/geocoding/place-index";

export const LAYER_STOP_KIND: Partial<Record<MapLayerId, StopKind>> = {
  fuel: "gas", food: "food", coffee: "coffee", lodging: "lodging", camping: "camp", repair: "moto", viewpoints: "view",
};

const METERS_PER_MILE = 1609.344;

function asFeature(place: IndexedPlace, layerId: MapLayerId): InfoFeature {
  const town = place.town === place.name ? "" : place.town;
  const detail = [place.brand === place.name ? "" : place.brand, [place.street, town].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
  return {
    id: place.id, layerId, name: place.name,
    ...(place.brand === "" ? {} : { brand: place.brand }),
    kinds: [place.what.toLowerCase()],
    detail: detail === "" ? null : detail,
    weight: null,
    ...(place.hours === undefined ? {} : { hours: place.hours }),
    geometry: { type: "Point", coordinates: [place.coordinate.lon, place.coordinate.lat] },
  };
}

/**
 * What the file files as a view and no rider would ride to: an observatory is a
 * dome or a firm that borrowed the word, and "ZP35" is a climber's rock number.
 */
const worthStopping = (kind: StopKind) => (place: IndexedPlace): boolean =>
  kind !== "view" || (!/observatory/i.test(place.what) && !/^[A-Z]{1,3}-?\d+$/.test(place.name));

/** Stops shown at once on a map view; past this a city is confetti. */
const VIEW_LIMIT = 100;
const VIEW_SQUARES = 8;

/** One layer's stops in a view, spread over it: the best of each part of the map before the second best of any. */
export function indexedStopsInView(index: PlaceIndex, bounds: MapLayerBounds, layerId: MapLayerId): readonly InfoFeature[] | null {
  const kind = LAYER_STOP_KIND[layerId];
  const places = kind === undefined ? null : index.stopsWithin(bounds, kind, 1_500)?.filter(worthStopping(kind)) ?? null;
  if (places === null) return null;
  const taken = new Map<string, number>();
  const turn = places.map((place) => {
    const square = `${Math.floor((place.coordinate.lon - bounds.west) / (bounds.east - bounds.west) * VIEW_SQUARES)},${Math.floor((place.coordinate.lat - bounds.south) / (bounds.north - bounds.south) * VIEW_SQUARES)}`;
    const nth = taken.get(square) ?? 0;
    taken.set(square, nth + 1);
    return { place, nth };
  });
  return turn.sort((a, b) => a.nth - b.nth || b.place.weight - a.place.weight).slice(0, VIEW_LIMIT).map(({ place }) => asFeature(place, layerId));
}

/** One layer's stops in the squares beside a ride, best known first; `null` where the file doesn't look. */
export function indexedStopsBeside(index: PlaceIndex, line: readonly (readonly [number, number])[], layerId: MapLayerId): readonly InfoFeature[] | null {
  const kind = LAYER_STOP_KIND[layerId];
  return (kind === undefined ? null : index.stopsBeside(line, kind)?.filter(worthStopping(kind)))?.map((place) => asFeature(place, layerId)) ?? null;
}

/** What each run rides out for: the file's kind, and what makes a place the real thing. `words` spares reading every restaurant of a city. */
const RUNS: Partial<Record<FoodRunId, { readonly kind: StopKind; readonly what: RegExp; readonly name?: RegExp; readonly words?: readonly string[] }>> = {
  "ice-cream": { kind: "treat", what: /^ice cream/i, name: /\b(?:ice cream|creamery|frozen custard|soft serve)\b/i },
  diner: { kind: "food", what: /^diner$/i, name: /\bdiner\b/i, words: ["diner"] },
  coffee: { kind: "coffee", what: /^(?:coffee|cafe$)/i },
  bakery: { kind: "treat", what: /^bakery$/i, name: /\b(?:bakery|bake shop|pies?)\b/i },
  bbq: { kind: "food", what: /^barbecue/i, name: /\b(?:bbq|b-b-q|bar-?b-?que|barbecue|barbeque|smokehouse)\b/i, words: ["barbecue", "barbeque", "bbq", "smokehouse"] },
  brewery: { kind: "beer", what: /^brewery$/i, name: /\bbrew(?:ery|ing|pub|works)\b/i },
};
/** As many as a run's answer carried from TomTom's eight searches. */
const RUN_LIMIT = 200;

/** The independent places a food run could ride to from `at`; `null` when the file can't say. */
export function indexedRun(index: PlaceIndex, run: FoodRunId, at: Coordinate): readonly PlaceMatch[] | null {
  const wanted = RUNS[run];
  if (wanted === undefined) return null;
  const lat = FOOD_RUN_MAX_MILES / 69;
  const lon = lat / Math.cos(at.lat * Math.PI / 180);
  const stocked = index.area;
  if (at.lat < stocked.south || at.lat > stocked.north || at.lon < stocked.west || at.lon > stocked.east) return null;
  const area = {
    west: Math.max(stocked.west, at.lon - lon), east: Math.min(stocked.east, at.lon + lon),
    south: Math.max(stocked.south, at.lat - lat), north: Math.min(stocked.north, at.lat + lat),
  };
  const found = index.stopsWithin(area, wanted.kind, 8_000, wanted.words)?.filter((place) => {
    const miles = haversine(at, place.coordinate) / METERS_PER_MILE;
    return miles >= FOOD_RUN_MIN_MILES && miles <= FOOD_RUN_MAX_MILES && !isChain(place) && !isNotAStop(place.name)
      && (wanted.what.test(place.what) || wanted.name?.test(place.name) === true);
  });
  // Near the edge of the file's area, nothing found is not "nothing there".
  const whole = area.west <= at.lon - lon && area.east >= at.lon + lon && area.south <= at.lat - lat && area.north >= at.lat + lat;
  if (found === undefined || (found.length === 0 && !whole)) return null;
  return found.slice(0, RUN_LIMIT).map((place) => {
    const town = [place.town, place.region].filter(Boolean).join(", ");
    return {
      id: place.id, name: place.name, label: [place.name, town].filter(Boolean).join(", "),
      context: [place.what, town, place.street].filter(Boolean).join(" · "),
      coordinate: place.coordinate, provider: "opengravel", kind: wanted.kind,
      ...(place.hours === undefined ? {} : { hours: place.hours }),
    };
  });
}
