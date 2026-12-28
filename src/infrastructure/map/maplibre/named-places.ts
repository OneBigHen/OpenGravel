/**
 * The businesses and sights on the map, by name, each with a coloured mark for
 * its kind. They come from the map the page has loaded already. What a rider stops
 * for (gas, food, coffee, a bed, a repair) gets its place first, and a road's name
 * always wins from all of them. Pure: the renderer adapter puts it on the map.
 */

import type { BasemapLook } from "@/infrastructure/map/night-contrast-style";

import type { MarkerImage } from "./marker-images";
import { PATHS, stroke, type Segment } from "./search-pin-images";

export const NAMED_PLACES_LAYER_ID = "og-named-places";
/** The hosted map's own list of places; another basemap's list has other words and is left alone. */
const PLACES = "poi_label";

type Rgb = readonly [number, number, number];
interface Kind { readonly colour: Rgb; readonly glyph: readonly Segment[] }

const KINDS = {
  gas: { colour: [28, 92, 168], glyph: PATHS.gas },
  food: { colour: [201, 88, 28], glyph: PATHS.food },
  coffee: { colour: [134, 84, 52], glyph: PATHS.coffee },
  bar: { colour: [168, 112, 18], glyph: [[[-5, -6], [-4, 7]], [[-4, 7], [3, 7]], [[3, 7], [4, -6]], [[-5, -6], [4, -6]], [[4, -3], [7, -3]], [[7, -3], [7, 3]], [[7, 3], [4, 4]], [[-4, -2], [3, -2]]] },
  lodging: { colour: [22, 116, 122], glyph: PATHS.lodging },
  repair: { colour: [58, 70, 80], glyph: PATHS.moto },
  store: { colour: [62, 100, 140], glyph: [[[-6, -3], [6, -3]], [[-6, -3], [-7, 8]], [[6, -3], [7, 8]], [[-7, 8], [7, 8]], [[-3, -3], [-3, -6]], [[-3, -6], [0, -8]], [[0, -8], [3, -6]], [[3, -6], [3, -3]]] },
  medical: { colour: [190, 48, 48], glyph: [[[0, -6], [0, 6]], [[-6, 0], [6, 0]], [[-1, -6], [-1, 6]], [[-6, 1], [6, 1]]] },
  park: { colour: [58, 126, 70], glyph: [[[0, -8], [-5, -1]], [[0, -8], [5, -1]], [[-5, -1], [5, -1]], [[0, -3], [-7, 5]], [[0, -3], [7, 5]], [[-7, 5], [7, 5]], [[0, 5], [0, 8]]] },
  sight: { colour: [150, 62, 98], glyph: [[[-7, -3], [-3, -3]], [[-3, -3], [-2, -6]], [[-2, -6], [2, -6]], [[2, -6], [3, -3]], [[3, -3], [7, -3]], [[7, -3], [7, 6]], [[7, 6], [-7, 6]], [[-7, 6], [-7, -3]], [[-2, 1], [0, -1]], [[0, -1], [2, 1]], [[2, 1], [0, 3]], [[0, 3], [-2, 1]]] },
  other: { colour: [98, 108, 118], glyph: [[[-2, 0], [2, 0]], [[0, -2], [0, 2]], [[-1.4, -1.4], [1.4, 1.4]], [[1.4, -1.4], [-1.4, 1.4]]] },
} satisfies Readonly<Record<string, Kind>>;
export type PlaceKind = keyof typeof KINDS;

const imageOf = (kind: PlaceKind): string => `og-named-place-${kind}`;
const SIZE = 78;
const RATIO = 3;
const SAMPLES = 3;
/** A 22 px disc in a white ring. */
const [DISC, RING] = [10.6, 12.4];
let images: readonly MarkerImage[] | null = null;

export function namedPlaceImages(): readonly MarkerImage[] {
  images ??= (Object.keys(KINDS) as PlaceKind[]).map((kind) => {
    const { colour, glyph } = KINDS[kind];
    const data = new Uint8Array(SIZE * SIZE * 4);
    for (let at = 0; at < SIZE * SIZE; at += 1) {
      const sum = [0, 0, 0];
      let dots = 0;
      for (let nth = 0; nth < SAMPLES * SAMPLES; nth += 1) {
        const x = ((at % SIZE) + ((nth % SAMPLES) + 0.5) / SAMPLES - SIZE / 2) / RATIO;
        const y = (Math.floor(at / SIZE) + (Math.floor(nth / SAMPLES) + 0.5) / SAMPLES - SIZE / 2) / RATIO;
        const away = Math.hypot(x, y);
        if (away > RING) continue;
        const ink: Rgb = away > DISC || stroke(x / 0.72, y / 0.72, glyph, 2.1) ? [255, 253, 248] : colour;
        for (let part = 0; part < 3; part += 1) sum[part]! += ink[part]!;
        dots += 1;
      }
      if (dots === 0) continue;
      for (let part = 0; part < 3; part += 1) data[at * 4 + part] = Math.round(sum[part]! / dots);
      data[at * 4 + 3] = Math.round((255 * dots) / SAMPLES ** 2);
    }
    return { id: imageOf(kind), data: { width: SIZE, height: SIZE, data }, options: { pixelRatio: RATIO } };
  });
  return images;
}

const MAKI = ["coalesce", ["get", "maki"], ""];
const CLASS = ["coalesce", ["get", "class"], ""];
/** The kind of a place, from the map's own words for it. */
const byKind = (value: (kind: PlaceKind) => unknown): unknown => [
  "match", MAKI,
  ["fuel", "charging-station"], value("gas"),
  ["cafe", "bakery", "ice-cream", "confectionery"], value("coffee"),
  ["bar", "beer", "alcohol-shop"], value("bar"),
  ["lodging", "campsite"], value("lodging"),
  ["car-repair", "car", "motorcycle", "scooter"], value("repair"),
  ["match", CLASS,
    "food_and_drink", value("food"),
    ["store_like", "food_and_drink_stores"], value("store"),
    "lodging", value("lodging"),
    "medical", value("medical"),
    "park_like", value("park"),
    ["arts_and_entertainment", "historic", "landmark", "visitor_amenities"], value("sight"),
    value("other")],
];

/** Who gets the room when names are in each other's way: the smaller number. */
const TURN: Readonly<Record<PlaceKind, number>> = { gas: 0, food: 2, coffee: 2, repair: 3, lodging: 3, bar: 4, sight: 4, store: 5, park: 6, medical: 6, other: 9 };

/** Car parks, playing fields and unnamed blocks say nothing to a rider. */
const NOT_THESE_KINDS = ["building", "place_like", "industrial"];
const NOT_THESE_MARKS = ["parking", "parking-garage", "pitch", "playground", "basketball", "tennis", "baseball", "soccer", "swimming", "toilet", "cemetery", "bicycle-share"];

export interface PlaceSource { readonly source: string; readonly basemapLayer: string }

/** The hosted map's layer of places, when it is one whose words this knows. */
export function placeSourceOf(layers: readonly { readonly id: string; readonly type: string; readonly source?: string; readonly "source-layer"?: string }[]): PlaceSource | null {
  const found = layers.find((layer) => layer.type === "symbol" && layer["source-layer"] === PLACES && layer.source !== undefined && !layer.id.startsWith("og"));
  return found === undefined ? null : { source: found.source!, basemapLayer: found.id };
}

export function namedPlacesLayerSpec(source: string, fonts: readonly string[], look: BasemapLook, riding: boolean): Readonly<Record<string, unknown>> {
  const stop = ["match", CLASS, ["food_and_drink", "food_and_drink_stores", "motorist", "lodging", "historic", "landmark"], true, false];
  return {
    id: NAMED_PLACES_LAYER_ID,
    type: "symbol",
    source,
    "source-layer": PLACES,
    minzoom: riding ? 13 : 12,
    filter: ["all",
      ["has", "name"],
      ["!", ["in", CLASS, ["literal", NOT_THESE_KINDS]]],
      ["!", ["in", MAKI, ["literal", NOT_THESE_MARKS]]],
      // The map thins these itself far out, so every stop a rider makes is let through; the rest waits for a closer look.
      ["<=", ["coalesce", ["get", "filterrank"], 5], ["step", ["zoom"], ["case", stop, 5, 2], 14, ["case", stop, 5, 3], 15, 5]],
    ],
    layout: {
      "symbol-sort-key": ["+", byKind((kind) => TURN[kind]), ["*", 0.4, ["coalesce", ["get", "filterrank"], 5]]],
      "icon-image": byKind(imageOf),
      "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.7, 16, 0.92, 18, 1.05],
      "icon-padding": 2,
      "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]],
      "text-font": fonts,
      "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 16, 12.5, 18, 14],
      "text-max-width": 8,
      "text-line-height": 1.05,
      "text-padding": 2,
      // The name goes to whichever side has room; with no room the mark stands alone.
      "text-variable-anchor": ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"],
      "text-radial-offset": 1.15,
      "text-justify": "auto",
      "text-optional": true,
    },
    paint: look === "night"
      ? { "text-color": "#e8ecea", "text-halo-color": "#0b100e", "text-halo-width": 1.6, "icon-opacity": 0.92 }
      : { "text-color": "#1a2530", "text-halo-color": "rgba(255, 253, 247, 0.94)", "text-halo-width": 1.7 },
  };
}
