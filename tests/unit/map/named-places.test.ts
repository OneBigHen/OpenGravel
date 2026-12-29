import { validateStyleMin, featureFilter, expression } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";

import { NAMED_GAS_LAYER_ID, NAMED_LAYER_IDS, ownPlacesArea, NAMED_PLACES_LAYER_ID, NAMED_STOPS_LAYER_ID, namedPlaceImages, namedPlacesLayerSpecs, placeSourceOf } from "@/infrastructure/map/maplibre/named-places";

interface Spec { readonly id: string; readonly filter: never; readonly layout: Record<string, unknown> }
const specs = namedPlacesLayerSpecs("composite", ["DIN Pro Medium"], "map", true) as unknown as readonly Spec[];
const place = (properties: Record<string, unknown>) => ({ type: 1 as const, properties: { name: "Somewhere", filterrank: 1, ...properties }, geometry: [] });
/** The layers that draw it. */
const shownIn = (properties: Record<string, unknown>, zoom = 17): readonly string[] =>
  specs.filter((spec) => featureFilter(spec.filter, "layers[0].filter").filter({ zoom } as never, place(properties) as never)).map(({ id }) => id);
const read = (name: string, properties: Record<string, unknown>): unknown => {
  const made = expression.createExpression(specs[0]!.layout[name] as never, `layers[0].layout.${name}`);
  if (made.result === "error") throw new Error(JSON.stringify(made.value));
  return made.value.evaluate({ zoom: 17 } as never, place(properties) as never);
};
const markOf = (cls: string, maki?: string): string => String(read("icon-image", { class: cls, ...(maki === undefined ? {} : { maki }) })).replace("og-named-place-", "");

describe("places by name", () => {
  it("is made of layers the map can draw, by day and night, planning and riding", () => {
    for (const look of ["map", "night"] as const) for (const riding of [true, false]) {
      const layers = namedPlacesLayerSpecs("composite", ["DIN Pro Medium"], look, riding);
      expect(validateStyleMin({ version: 8, glyphs: "https://a.test/{fontstack}/{range}.pbf", sprite: "https://a.test/s", sources: { composite: { type: "vector", url: "https://a.test" } }, layers: layers as never })).toEqual([]);
    }
  });

  it("shows shops close up, a stop sooner, and never a car park, a nameless block or an empty name", () => {
    expect(shownIn({ class: "arts_and_entertainment", maki: "museum", filterrank: 5 })).toEqual([NAMED_PLACES_LAYER_ID]);
    expect(shownIn({ class: "arts_and_entertainment", maki: "museum", filterrank: 5 }, 14)).toEqual([]);
    expect(shownIn({ class: "motorist", maki: "fuel", filterrank: 5 }, 13)).toEqual([NAMED_GAS_LAYER_ID]);
    expect(shownIn({ class: "motorist", maki: "parking" })).toEqual([]);
    expect(shownIn({ class: "building", maki: "marker" })).toEqual([]);
    expect(shownIn({ class: "food_and_drink", maki: "cafe", name: "" })).toEqual([]);
  });

  it("draws every place once, and keeps the best known stops apart from what fades at a turn", () => {
    expect(shownIn({ class: "food_and_drink", maki: "restaurant", filterrank: 1 })).toEqual([NAMED_STOPS_LAYER_ID]);
    expect(shownIn({ class: "food_and_drink", maki: "restaurant", filterrank: 5 })).toEqual([NAMED_PLACES_LAYER_ID]);
    expect(shownIn({ class: "park_like", maki: "park", filterrank: 1 })).toEqual([NAMED_PLACES_LAYER_ID]);
  });

  it("names what a rider stops for and nothing else", () => {
    const seen = (cls: string, maki?: string, more: Record<string, unknown> = {}): boolean => shownIn({ class: cls, ...(maki === undefined ? {} : { maki }), ...more }).length === 1;
    for (const [cls, maki] of [["food_and_drink", "restaurant"], ["food_and_drink", "cafe"], ["food_and_drink", "beer"], ["motorist", "fuel"], ["lodging", "lodging"], ["lodging", "campsite"], ["park_like", "park"], ["landmark", "viewpoint"], ["historic", "monument"], ["public_facilities", "toilet"], ["medical", "hospital"], ["food_and_drink_stores", "grocery"], ["arts_and_entertainment", "museum"]] as const) expect(seen(cls, maki), `${cls}/${maki}`).toBe(true);
    for (const [cls, maki] of [["education", "school"], ["education", "college"], ["religion", "place-of-worship"], ["medical", "doctor"], ["medical", "dentist"], ["medical", "pharmacy"], ["store_like", "shop"], ["store_like", "clothing-store"], ["store_like", "car"], ["commercial_services", "bank"], ["commercial_services", "car-repair"], ["public_facilities", "library"], ["public_facilities", "fire-station"], ["sport_and_leisure", "fitness-centre"], ["park_like", "dog-park"], ["arts_and_entertainment", "cinema"], ["general", undefined]] as const) expect(seen(cls, maki), `${cls}/${maki}`).toBe(false);
    expect(seen("commercial_services", "car-repair", { name: "Hatboro Motorcycle Works" })).toBe(true);
  });

  it("never says gas where there is a charger, or a repair where cars are sold", () => {
    expect(markOf("motorist", "fuel")).toBe("gas");
    expect(markOf("motorist", "charging-station")).toBe("charge");
    expect(markOf("commercial_services", "car-repair")).toBe("repair");
    expect(markOf("store_like", "car")).toBe("store");
    expect(markOf("lodging", "campsite")).toBe("camp");
  });

  it("has a picture for every mark", () => {
    const ids = new Set(namedPlaceImages().map(({ id }) => id));
    for (const [cls, maki] of [["motorist", "fuel"], ["food_and_drink", "bakery"], ["food_and_drink", "cafe"], ["store_like", "shop"], ["historic", "monument"], ["landmark", "viewpoint"], ["public_facilities", "toilet"], ["medical", "hospital"], ["religion", undefined], ["", undefined]] as const) expect(ids.has(`og-named-place-${markOf(cls, maki)}`), `${cls}/${maki}`).toBe(true);
    // Each has its glyph in white on its colour.
    for (const { data } of namedPlaceImages()) expect(data.data.filter((value, at) => at % 4 === 0 && value > 240 && data.data[at + 3] === 255).length).toBeGreaterThan(50);
  });

  it("gives the least known gas its room before the best known cafe, and falls back from an empty English name", () => {
    expect(Number(read("symbol-sort-key", { class: "motorist", maki: "fuel", filterrank: 5 }))).toBeLessThan(Number(read("symbol-sort-key", { class: "food_and_drink", maki: "cafe", filterrank: 0 })));
    expect(String(read("text-field", { name_en: "", name: "Joe's" }))).toBe("Joe's");
  });

  it("takes the businesses from our own list where it reaches, and everything else from the hosted map", () => {
    const both = namedPlacesLayerSpecs("composite", ["DIN Pro Medium"], "map", false, [-81, 38, -73, 43]) as unknown as readonly (Spec & { readonly source: string })[];
    expect(both.map(({ id }) => id)).toEqual([...NAMED_LAYER_IDS]);
    expect(validateStyleMin({ version: 8, glyphs: "https://a.test/{fontstack}/{range}.pbf", sprite: "https://a.test/s", sources: { composite: { type: "vector", url: "https://a.test" }, "og-own-places": { type: "vector", tiles: ["https://a.test"] } }, layers: both as never })).toEqual([]);
    const drawnFrom = (source: string, cls: string, lon: number): number => {
      const tile = { z: 14, x: Math.floor(((lon + 180) / 360) * 2 ** 14), y: 6192, wrap: 0, key: "", isChildOf: () => false, overscaledZ: 14, equals: () => false, toString: () => "" };
      const feature = { type: 1 as const, properties: { name: "A", class: cls, filterrank: 1 }, geometry: [[{ x: 4000, y: 4000 }]], extent: 8192 };
      return both.filter((spec) => spec.source === source).filter((spec) => featureFilter(spec.filter, "layers[0].filter").filter({ zoom: 16 } as never, feature as never, tile as never)).length;
    };
    expect(drawnFrom("composite", "food_and_drink", -75.1)).toBe(0);
    expect(drawnFrom("composite", "food_and_drink", -90)).toBe(1);
    expect(drawnFrom("composite", "park_like", -75.1)).toBe(1);
    expect(drawnFrom("og-own-places", "food_and_drink", -75.1)).toBe(1);
  });

  it("does not take an error page for an area", () => {
    expect(ownPlacesArea({ bounds: [-81, 38, -73, 43] })).toEqual([-81, 38, -73, 43]);
    for (const answer of [null, {}, { bounds: [1, 2] }, { bounds: ["a", 1, 2, 3] }]) expect(ownPlacesArea(answer)).toBeNull();
  });

  it("knows the hosted map's places, all of their layers, and leaves another map's alone", () => {
    const layer = { type: "symbol", source: "composite", "source-layer": "poi_label" };
    expect(placeSourceOf([{ id: "poi-label", ...layer }, { id: "poi-more", ...layer }])).toEqual({ source: "composite", basemapLayers: ["poi-label", "poi-more"] });
    expect(placeSourceOf([{ id: "poi", type: "symbol", source: "openmaptiles", "source-layer": "poi" }])).toBeNull();
  });
});
