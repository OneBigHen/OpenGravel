import { validateStyleMin, featureFilter, expression } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";

import { namedPlaceImages, namedPlacesLayerSpec, placeSourceOf } from "@/infrastructure/map/maplibre/named-places";

const spec = namedPlacesLayerSpec("composite", ["DIN Pro Medium"], "map", true) as { readonly filter: never; readonly layout: Record<string, unknown> };
const place = (properties: Record<string, unknown>) => ({ type: 1 as const, properties: { name: "Somewhere", filterrank: 1, ...properties }, geometry: [] });
const shown = (properties: Record<string, unknown>, zoom = 17): boolean => featureFilter(spec.filter, "layers[0].filter").filter({ zoom } as never, place(properties) as never);
const read = (name: string, properties: Record<string, unknown>): unknown => {
  const made = expression.createExpression(spec.layout[name] as never, `layers[0].layout.${name}`);
  if (made.result === "error") throw new Error(JSON.stringify(made.value));
  return made.value.evaluate({ zoom: 17 } as never, place(properties) as never);
};

describe("places by name", () => {
  it("is a layer the map can draw", () => {
    expect(validateStyleMin({ version: 8, glyphs: "https://a.test/{fontstack}/{range}.pbf", sprite: "https://a.test/s", sources: { composite: { type: "vector", url: "https://a.test" } }, layers: [spec as never, { ...namedPlacesLayerSpec("composite", ["DIN Pro Medium"], "night", false), id: "night" } as never] })).toEqual([]);
  });

  it("shows shops and diners close up, and never a car park or a nameless block", () => {
    expect(shown({ class: "store_like", maki: "shop", filterrank: 5 })).toBe(true);
    expect(shown({ class: "store_like", maki: "shop", filterrank: 5 }, 14)).toBe(false);
    expect(shown({ class: "motorist", maki: "fuel", filterrank: 3 }, 14)).toBe(true);
    expect(shown({ class: "motorist", maki: "parking" })).toBe(false);
    expect(shown({ class: "building", maki: "marker" })).toBe(false);
  });

  it("gives every kind a mark that exists, and gas the first place", () => {
    const ids = new Set(namedPlaceImages().map(({ id }) => id));
    for (const [cls, maki] of [["motorist", "fuel"], ["food_and_drink", "restaurant-pizza"], ["food_and_drink", "cafe"], ["store_like", "shop"], ["commercial_services", "car-repair"], ["historic", "monument"], ["religion", "x"], ["", undefined]]) expect(ids.has(String(read("icon-image", { class: cls, maki }))), `${cls}/${maki}`).toBe(true);
    const gas = Number(read("symbol-sort-key", { class: "motorist", maki: "fuel", filterrank: 3 }));
    expect(gas).toBeLessThan(Number(read("symbol-sort-key", { class: "food_and_drink", maki: "restaurant", filterrank: 1 })));
  });

  it("knows the hosted map's places and leaves another map's alone", () => {
    expect(placeSourceOf([{ id: "poi-label", type: "symbol", source: "composite", "source-layer": "poi_label" }])).toEqual({ source: "composite", basemapLayer: "poi-label" });
    expect(placeSourceOf([{ id: "poi", type: "symbol", source: "openmaptiles", "source-layer": "poi" }])).toBeNull();
  });
});
