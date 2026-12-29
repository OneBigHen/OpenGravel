/**
 * What a rider stops for on the map, by name, each with a coloured mark for
 * its kind. They come from the map the page has loaded already. What a rider stops
 * for (gas, food, coffee, a bed, a repair) gets its place first, and a road's name
 * always wins from all of them. Pure: the renderer adapter puts it on the map.
 */

import type { BasemapLook } from "@/infrastructure/map/night-contrast-style";

import type { MarkerImage } from "./marker-images";
import { PATHS, type Segment } from "./search-pin-images";

/** What a rider turns off for, wherever they are; it keeps its name beside a turn. */
export const NAMED_STOPS_LAYER_ID = "og-named-stops";
/** Gas may stand without its name: a pump says enough. */
export const NAMED_GAS_LAYER_ID = "og-named-gas";
/** Everything else: it steps back while a turn is close. */
export const NAMED_PLACES_LAYER_ID = "og-named-places";
/** In the order they are drawn; the last one gets its room first. */
const LAYER_ORDER = [NAMED_PLACES_LAYER_ID, NAMED_STOPS_LAYER_ID, NAMED_GAS_LAYER_ID] as const;
/** The same three once more, from OpenGravel's own list of businesses. */
const OWN = "-own";
export const NAMED_LAYER_IDS: readonly string[] = LAYER_ORDER.flatMap((id) => [id, id + OWN]);
/** The ones that step back at a turn. */
export const NAMED_QUIET_IDS: readonly string[] = [NAMED_PLACES_LAYER_ID, NAMED_PLACES_LAYER_ID + OWN];
export const OWN_PLACES_SOURCE_ID = "og-own-places";
/** Where OpenGravel's own list knows the businesses. */
export type OwnPlacesArea = readonly [west: number, south: number, east: number, north: number];
export function ownPlacesArea(answer: unknown): OwnPlacesArea | null {
  const bounds = (answer as { readonly bounds?: unknown } | null)?.bounds;
  return Array.isArray(bounds) && bounds.length === 4 && bounds.every((edge) => typeof edge === "number" && Number.isFinite(edge)) ? (bounds as unknown as OwnPlacesArea) : null;
}
export function ownPlacesSourceSpec(tiles: string, area: OwnPlacesArea): Readonly<Record<string, unknown>> {
  return { type: "vector", tiles: [tiles], bounds: [...area], minzoom: 12, maxzoom: 14, attribution: "© Overture Maps Foundation" };
}
/** What the own list is asked for. Inside its area the hosted map leaves these to it and keeps the rest: parks, sights, hospitals. */
const OWN_KINDS: readonly PlaceKind[] = ["gas", "food", "coffee", "bar", "lodging", "camp", "repair", "store"];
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
  charge: { colour: [28, 92, 168], glyph: [[[2, -8], [-4, 1]], [[-4, 1], [4, -1]], [[4, -1], [-2, 8]]] },
  camp: { colour: [58, 126, 70], glyph: [[[0, -7], [-8, 7]], [[0, -7], [8, 7]], [[-8, 7], [8, 7]], [[0, 0], [-3, 7]], [[0, 0], [3, 7]]] },
  view: { colour: [150, 62, 98], glyph: [[[-9, 6], [-3, -5]], [[-3, -5], [1, 2]], [[1, 2], [4, -2]], [[4, -2], [9, 6]], [[-9, 6], [9, 6]]] },
  rest: { colour: [22, 116, 122], glyph: [[[-8, -3], [8, -3]], [[-8, 3], [8, 3]], [[-4, -3], [-7, 8]], [[4, -3], [7, 8]]] },
  medical: { colour: [190, 48, 48], glyph: [[[0, -6], [0, 6]], [[-6, 0], [6, 0]], [[-1, -6], [-1, 6]], [[-6, 1], [6, 1]]] },
  park: { colour: [58, 126, 70], glyph: [[[0, -8], [-5, -1]], [[0, -8], [5, -1]], [[-5, -1], [5, -1]], [[0, -3], [-7, 5]], [[0, -3], [7, 5]], [[-7, 5], [7, 5]], [[0, 5], [0, 8]]] },
  sight: { colour: [150, 62, 98], glyph: [[[-7, -3], [-3, -3]], [[-3, -3], [-2, -6]], [[-2, -6], [2, -6]], [[2, -6], [3, -3]], [[3, -3], [7, -3]], [[7, -3], [7, 6]], [[7, 6], [-7, 6]], [[-7, 6], [-7, -3]], [[-2, 1], [0, -1]], [[0, -1], [2, 1]], [[2, 1], [0, 3]], [[0, 3], [-2, 1]]] },
  other: { colour: [98, 108, 118], glyph: [[[-2, 0], [2, 0]], [[0, -2], [0, 2]], [[-1.4, -1.4], [1.4, 1.4]], [[1.4, -1.4], [-1.4, 1.4]]] },
} satisfies Readonly<Record<string, Kind>>;
export type PlaceKind = keyof typeof KINDS;

const imageOf = (kind: PlaceKind): string => `og-named-place-${kind}`;
const SIZE = 78;
const RATIO = 3;
/** A 22 px disc in a white ring. */
const [DISC, RING] = [10.6, 12.4];
const share = (value: number): number => Math.max(0, Math.min(1, value));
/** How far a dot is from the nearest stroke. */
const awayFrom = (x: number, y: number, glyph: readonly Segment[]): number => glyph.reduce((least, [[ax, ay], [bx, by]]) => {
  const [dx, dy] = [bx - ax, by - ay];
  const along = share(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
  return Math.min(least, Math.hypot(x - ax - along * dx, y - ay - along * dy));
}, Infinity);
let images: readonly MarkerImage[] | null = null;

/** Each edge is worked out from its distance, one sample a dot: many samples cost the start of the map a fifth of a second. */
export function namedPlaceImages(): readonly MarkerImage[] {
  images ??= (Object.keys(KINDS) as PlaceKind[]).map((kind) => {
    const { colour, glyph } = KINDS[kind];
    const data = new Uint8Array(SIZE * SIZE * 4);
    for (let at = 0; at < SIZE * SIZE; at += 1) {
      const x = ((at % SIZE) + 0.5 - SIZE / 2) / RATIO;
      const y = (Math.floor(at / SIZE) + 0.5 - SIZE / 2) / RATIO;
      const away = Math.hypot(x, y);
      const cover = share((RING - away) * RATIO + 0.5);
      if (cover === 0) continue;
      const white = Math.max(share((away - DISC) * RATIO + 0.5), away > DISC ? 0 : share((1.05 - awayFrom(x / 0.72, y / 0.72, glyph)) * 0.72 * RATIO + 0.5));
      for (let part = 0; part < 3; part += 1) data[at * 4 + part] = Math.round(colour[part]! + ([255, 253, 248][part]! - colour[part]!) * white);
      data[at * 4 + 3] = Math.round(255 * cover);
    }
    return { id: imageOf(kind), data: { width: SIZE, height: SIZE, data }, options: { pixelRatio: RATIO } };
  });
  return images;
}

const MAKI = ["coalesce", ["get", "maki"], ""];
const CLASS = ["coalesce", ["get", "class"], ""];
/** The kind of a place, from the map's own words for it. A car dealer is a shop: only a repair shop gets the wrench. */
const byKind = (value: (kind: PlaceKind) => unknown): unknown => [
  "match", MAKI,
  "fuel", value("gas"),
  "charging-station", value("charge"),
  "cafe", value("coffee"),
  ["bakery", "ice-cream", "confectionery"], value("food"),
  ["bar", "beer", "alcohol-shop"], value("bar"),
  "campsite", value("camp"),
  "lodging", value("lodging"),
  "car-repair", value("repair"),
  ["viewpoint", "mountain"], value("view"),
  ["toilet", "drinking-water", "picnic-site", "information", "ranger-station"], value("rest"),
  "hospital", value("medical"),
  ["match", CLASS,
    "food_and_drink", value("food"),
    ["store_like", "food_and_drink_stores"], value("store"),
    "lodging", value("lodging"),
    "park_like", value("park"),
    ["arts_and_entertainment", "historic", "landmark", "visitor_amenities"], value("sight"),
    value("other")],
];

/** Who gets the room when names are in each other's way: the smaller number, before any rank the map gives. */
const TURN: Readonly<Record<PlaceKind, number>> = { gas: 0, repair: 1, medical: 1, view: 2, rest: 2, food: 3, coffee: 3, lodging: 4, camp: 4, park: 4, sight: 4, bar: 5, charge: 5, store: 6, other: 9 };
/** Two of the same rank and kind apart from each other: the rank runs from 0 to 5. */
const RANKS = 10;
const RANK = ["coalesce", ["get", "filterrank"], 5];

/** The hosted map's shops that sell something to eat on the way. */
const GROCERS = ["grocery", "convenience", "shop"];
/** Its amusements worth riding to; a cinema or a dance school is not. */
const AMUSEMENTS = ["museum", "amusement-park", "zoo", "aquarium", "castle", "monument", "attraction"];
/**
 * Only what a rider would stop for (owner, 2026-12-28): never schools, churches, offices, clinics, salons or gyms.
 * Of the hosted map's repair shops only those that say motorcycle; the own list has the others sorted already.
 */
const forRiders = (own: boolean): unknown => ["match", byKind((kind) => kind),
  ["gas", "food", "coffee", "bar", "lodging", "camp", "view", "rest", "medical", "park", "charge"], true,
  "repair", own ? true : ["in", "motorcycle", ["downcase", ["concat", NAME, " ", ["to-string", ["coalesce", ["get", "type"], ""]]]]],
  "store", own ? true : ["all", ["in", MAKI, ["literal", GROCERS]], ["any", ["==", CLASS, "food_and_drink_stores"], ["!=", MAKI, "shop"]]],
  "sight", ["any", ["!=", CLASS, "arts_and_entertainment"], ["in", MAKI, ["literal", AMUSEMENTS]]],
  false];

/** Car parks, playing fields and unnamed blocks say nothing to a rider. */
const NOT_THESE_KINDS = ["building", "place_like", "industrial"];
const NOT_THESE_MARKS = ["parking", "parking-garage", "pitch", "playground", "basketball", "tennis", "baseball", "soccer", "swimming", "cemetery", "bicycle-share", "dog-park", "golf"];
/** All but the least known of these keep their names beside a turn, where a landmark helps. */
const STOPS: readonly PlaceKind[] = ["repair", "medical", "view", "rest", "food", "coffee", "lodging", "camp"];

export interface PlaceSource { readonly source: string; readonly basemapLayers: readonly string[] }

/** The hosted map's layers of places, when they are ones whose words this knows. */
export function placeSourceOf(layers: readonly { readonly id: string; readonly type: string; readonly source?: string; readonly "source-layer"?: string }[]): PlaceSource | null {
  const found = layers.filter((layer) => layer.type === "symbol" && layer["source-layer"] === PLACES && layer.source !== undefined && !layer.id.startsWith("og"));
  return found.length === 0 ? null : { source: found[0]!.source!, basemapLayers: found.map(({ id }) => id) };
}

/** An empty English name is no name. */
const NAME = ["case", ["!=", ["coalesce", ["get", "name_en"], ""], ""], ["get", "name_en"], ["coalesce", ["get", "name"], ""]];

export function namedPlacesLayerSpecs(source: string, fonts: readonly string[], look: BasemapLook, riding: boolean, own: OwnPlacesArea | null = null): readonly Readonly<Record<string, unknown>>[] {
  const roadside = ["match", CLASS, ["food_and_drink", "food_and_drink_stores", "motorist", "lodging", "historic", "landmark", "visitor_amenities"], true, false];
  // Parks sooner than the rest too, but not every green corner of a town.
  const rest = (far: number, near: number): unknown => ["case", roadside, 5, ["==", CLASS, "park_like"], far + 1, near];
  const gas = ["==", byKind((kind) => (kind === "gas" ? 1 : 0)), 1];
  const stop = ["all", ["==", byKind((kind) => (STOPS.includes(kind) ? 1 : 0)), 1], ["<=", RANK, 4]];
  const which: Readonly<Record<(typeof LAYER_ORDER)[number], unknown>> = {
    [NAMED_GAS_LAYER_ID]: gas,
    [NAMED_STOPS_LAYER_ID]: stop,
    [NAMED_PLACES_LAYER_ID]: ["all", ["!", gas], ["!", stop]],
  };
  const [west, south, east, north] = own ?? [0, 0, 0, 0];
  const area = { type: "Polygon", coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] };
  const leftToOwn = ["all", ["==", byKind((kind) => (OWN_KINDS.includes(kind) ? 1 : 0)), 1], ["within", area]];
  return LAYER_ORDER.flatMap((id) => (own === null ? [{ id, mine: false }] : [{ id, mine: false }, { id, mine: true }])).map(({ id, mine }) => ({
    id: mine ? id + OWN : id,
    type: "symbol",
    source: mine ? OWN_PLACES_SOURCE_ID : source,
    "source-layer": PLACES,
    minzoom: riding ? 13 : 12,
    filter: ["all",
      ["!=", NAME, ""],
      ["!", ["in", CLASS, ["literal", NOT_THESE_KINDS]]],
      ["!", ["in", MAKI, ["literal", NOT_THESE_MARKS]]],
      // The map thins these itself far out, so every stop a rider makes is let through; the rest waits for a closer look.
      ["<=", RANK, ["step", ["zoom"], rest(2, 2), 14, rest(3, 3), 15, 5]],
      forRiders(mine),
      which[id],
      ...(own === null || mine ? [] : [["!", leftToOwn]]),
    ],
    layout: {
      "symbol-sort-key": ["+", ["*", RANKS, byKind((kind) => TURN[kind])], RANK],
      "icon-image": byKind(imageOf),
      "icon-size": id === NAMED_PLACES_LAYER_ID
        ? ["interpolate", ["linear"], ["zoom"], 13, 0.6, 16, 0.74, 18, 0.9]
        : ["interpolate", ["linear"], ["zoom"], 13, 0.72, 16, 0.92, 18, 1.05],
      "icon-padding": 2,
      "text-field": NAME,
      "text-font": fonts,
      "text-size": riding ? ["interpolate", ["linear"], ["zoom"], 13, 12, 15, 13, 17, 14] : ["interpolate", ["linear"], ["zoom"], 13, 11.5, 15, 12.5, 17, 13.5],
      "text-max-width": 8,
      "text-line-height": 1.1,
      "text-padding": riding ? 4 : 2,
      // The name goes to whichever side has room. On a ride it has fewer sides to jump between.
      "text-variable-anchor": ["left", "right", "top", "bottom", ...(riding ? [] : ["top-left", "top-right", "bottom-left", "bottom-right"])],
      "text-radial-offset": id === NAMED_PLACES_LAYER_ID ? 0.95 : 1.1,
      "text-justify": "auto",
      // A mark that has lost its name is a dot nobody can read.
      "text-optional": id === NAMED_GAS_LAYER_ID,
    },
    paint: look === "night"
      ? { "text-color": "#dfe7ea", "text-halo-color": "#0b100e", "text-halo-width": 1.6 }
      : { "text-color": "#1a2530", "text-halo-color": "rgba(255, 253, 247, 0.94)", "text-halo-width": 1.7 },
  }));
}
