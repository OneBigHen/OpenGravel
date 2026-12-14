/**
 * OpenGravel's own basemap looks for screens that cannot use the web's Mapbox
 * token: the native ride screen (Ferrostar) and CarPlay load these from
 * `/api/map-style/day` and `/api/map-style/night`.
 *
 * Both start from OpenFreeMap (Liberty by day, Dark by night) and only change
 * paint and a few widths: unpaved roads turn gravel tan, so the thing a rider
 * came for reads at a glance, and tracks show from z12 instead of z15.5. Night
 * also gets the legible Night palette of DESIGN.md §4. Unknown layers keep their
 * paint, so an upstream style change degrades to stock, never to blank.
 */

import { toNightLegible } from "@/infrastructure/map/night-legible-style";
import { NIGHT_CONTRAST } from "@/infrastructure/map/night-contrast-style";

export const RIDE_STYLE_BASE = {
  day: "https://tiles.openfreemap.org/styles/liberty",
  night: "https://tiles.openfreemap.org/styles/dark",
} as const;

export type RideStyleLook = keyof typeof RIDE_STYLE_BASE;

export function isRideStyleLook(value: string): value is RideStyleLook {
  return value === "day" || value === "night";
}

/** Day gravel: darker than Night's so it holds on a white road casing in sun. */
export const RIDE_DAY = {
  unpaved: "#b07a35",
  unpavedCasing: "#e9dcc7",
  ground: "#f3f1ea",
} as const;

interface StyleLayer {
  id: string;
  type: string;
  paint?: Record<string, unknown>;
  [key: string]: unknown;
}

interface StyleDocument {
  layers?: StyleLayer[];
  [key: string]: unknown;
}

/** Unpaved, or a track nobody tagged as paved: untagged tracks are nearly always dirt. */
const UNPAVED: unknown = ["any",
  ["==", ["get", "surface"], "unpaved"],
  ["all", ["==", ["get", "class"], "track"], ["!=", ["get", "surface"], "paved"]],
];

/** Colour unpaved features `tan`, everything else keeps the layer's own colour. */
function tintUnpaved(layer: StyleLayer, tan: string): void {
  const own = layer.paint?.["line-color"] ?? "#ffffff";
  // A zoom curve cannot sit inside a data `case`: leave such a layer stock
  // rather than hand the app a style it refuses to load.
  if (typeof own !== "string") return;
  layer.paint = { ...(layer.paint ?? {}), "line-color": ["case", UNPAVED, tan, own] };
}

/** Tracks from z12: a gravel ride is mostly tracks, and Liberty hides them until z15.5. */
const IS_TRACK: unknown = ["==", ["get", "class"], "track"];
/** Liberty's own service/track width (0 until z15.5), with tracks widened from z12; driveways stay stock. */
const TRACK_WIDTH: unknown = ["interpolate", ["exponential", 1.2], ["zoom"],
  12, ["case", IS_TRACK, 0.6, 0],
  14, ["case", IS_TRACK, 1.6, 0],
  15.5, ["case", IS_TRACK, 2.4, 0],
  16, ["case", IS_TRACK, 3, 2],
  20, ["case", IS_TRACK, 8, 7.5],
];

const DAY_ROADS = /^(road|bridge|tunnel)_(minor|street|service_track)$/;
const DAY_CASINGS = /^(road|bridge|tunnel)_(minor|street|service_track)_casing$/;

/** OpenFreeMap Liberty, repainted for a ride by day. */
export function toRideDay<T extends StyleDocument>(style: T): T {
  for (const layer of style.layers ?? []) {
    if (layer.type === "background") {
      layer.paint = { ...(layer.paint ?? {}), "background-color": RIDE_DAY.ground };
    } else if (layer.type === "line" && DAY_ROADS.test(layer.id)) {
      tintUnpaved(layer, RIDE_DAY.unpaved);
      if (/service_track$/.test(layer.id)) layer.paint = { ...layer.paint, "line-width": TRACK_WIDTH };
    } else if (layer.type === "line" && DAY_CASINGS.test(layer.id)) {
      tintUnpaved(layer, RIDE_DAY.unpavedCasing);
    }
  }
  return style;
}

/** OpenFreeMap Dark, in the Night palette, with gravel tan a step back from the ride line. */
export function toRideNight<T extends StyleDocument>(style: T): T {
  toNightLegible(style);
  for (const layer of style.layers ?? []) {
    if (layer.type === "line" && layer.id === "highway_minor") {
      tintUnpaved(layer, NIGHT_CONTRAST.unpaved);
      layer.paint = { ...layer.paint, "line-opacity": ["case", UNPAVED, NIGHT_CONTRAST.unpavedOpacity, 0.9] };
    }
  }
  return style;
}

export function toRideStyle<T extends StyleDocument>(look: RideStyleLook, style: T): T {
  return look === "day" ? toRideDay(style) : toRideNight(style);
}
