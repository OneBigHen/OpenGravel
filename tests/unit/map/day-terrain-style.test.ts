/** Day terrain, run over the two real styles it paints: Mapbox Outdoors and OpenFreeMap Liberty. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createExpression, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";

import { ATLAS_NIGHT, DAY_TERRAIN, toDayTerrain } from "@/infrastructure/map/day-terrain-style";
import { contrastRatio } from "../../helpers/contrast";

interface Layer { id: string; type: string; paint?: Record<string, unknown>; layout?: Record<string, unknown>; [key: string]: unknown }
interface Style { layers: Layer[]; [key: string]: unknown }
const load = (path: string): Style => JSON.parse(readFileSync(resolve(path), "utf8")) as Style;
const OUTDOORS = load("tests/fixtures/map/outdoors-v12.json");
const LIBERTY = load("tests/unit/infrastructure/fixtures/openfreemap-liberty-slice.json");
const paintOf = (style: Style, id: string): Record<string, unknown> => style.layers.find((layer) => layer.id === id)!.paint!;

function drawn(value: unknown, properties: Record<string, unknown>, zoom = 14): string {
  if (typeof value === "string") return value;
  const parsed = createExpression(value, "layers[0].paint.line-color");
  if (parsed.result !== "success") throw new Error(JSON.stringify(parsed.value));
  return String(parsed.value.evaluate({ zoom }, { type: 2, properties } as never));
}

describe("Day terrain", () => {
  const outdoors = toDayTerrain(OUTDOORS);

  it("lays the app's paper under the map and keeps every layer", () => {
    expect(paintOf(outdoors, "land")["background-color"]).toBe(DAY_TERRAIN.land);
    // The engraved woods and fields are extra layers; every one of the publisher's is still there, in order.
    expect(outdoors.layers.map(({ id }) => id).filter((id) => !id.includes("-ogv-atlas-"))).toEqual(OUTDOORS.layers.map(({ id }) => id));
    expect(paintOf(OUTDOORS, "land")["background-color"]).not.toBe(DAY_TERRAIN.land);
  });

  it("draws only recorded gravel in tan, and claims nothing for an unknown surface", () => {
    for (const id of ["road-secondary-tertiary", "road-minor", "road-street", "bridge-minor"]) {
      const colour = paintOf(outdoors, id)["line-color"];
      expect(drawn(colour, { surface: "unpaved", class: "tertiary" })).toBe(DAY_TERRAIN.unpaved);
      expect(drawn(colour, { surface: "paved", class: "tertiary" })).toBe(DAY_TERRAIN.road);
      expect(drawn(colour, { class: "tertiary" })).toBe(DAY_TERRAIN.road);
    }
    expect(drawn(paintOf(outdoors, "road-minor")["line-color"], { class: "track" })).toBe(DAY_TERRAIN.unpaved);
    expect(drawn(paintOf(outdoors, "road-minor")["line-color"], { class: "track", surface: "paved" })).toBe(DAY_TERRAIN.road);
  });

  it("tells a motorway from a trunk road, which share a layer", () => {
    const colour = paintOf(outdoors, "road-motorway-trunk")["line-color"];
    expect(drawn(colour, { class: "motorway" })).toBe(DAY_TERRAIN.motorway);
    expect(drawn(colour, { class: "trunk" })).toBe(DAY_TERRAIN.primary);
  });

  it("paints OpenFreeMap in the same colours", () => {
    const liberty = toDayTerrain(LIBERTY);
    expect(paintOf(liberty, "background")["background-color"]).toBe(DAY_TERRAIN.land);
    expect(drawn(paintOf(liberty, "road_minor")["line-color"], { surface: "unpaved", class: "minor" })).toBe(DAY_TERRAIN.unpaved);
  });

  it("changes nothing the renderer would refuse", () => {
    const ours = validateStyleMin(outdoors as never).map(({ message }) => message);
    expect(ours).toEqual(validateStyleMin(OUTDOORS as never).map(({ message }) => message));
  });

  it("keeps names readable on paper and on woods", () => {
    for (const ground of [DAY_TERRAIN.land, DAY_TERRAIN.wood]) {
      expect(contrastRatio(DAY_TERRAIN.label, ground)).toBeGreaterThan(7);
      expect(contrastRatio(DAY_TERRAIN.labelSoft, ground)).toBeGreaterThan(4.2);
      expect(contrastRatio(DAY_TERRAIN.waterLabel, DAY_TERRAIN.water)).toBeGreaterThan(3);
    }
  });

  it("prints the woods and fields over their own ground, never over water or roads", () => {
    const ids = outdoors.layers.map(({ id }) => id);
    const engraved = ids.filter((id) => id.includes("-ogv-atlas-"));
    expect(engraved.length).toBeGreaterThan(0);
    for (const id of engraved) expect(ids.indexOf(id)).toBeLessThan(ids.indexOf("water"));
  });

  it("keeps names readable on the night page too", () => {
    const night = toDayTerrain(OUTDOORS, ATLAS_NIGHT);
    expect(paintOf(night, "land")["background-color"]).toBe(ATLAS_NIGHT.land);
    for (const ground of [ATLAS_NIGHT.land, ATLAS_NIGHT.wood]) {
      expect(contrastRatio(ATLAS_NIGHT.label, ground)).toBeGreaterThan(7);
      expect(contrastRatio(ATLAS_NIGHT.labelSoft, ground)).toBeGreaterThan(4.2);
    }
    expect(contrastRatio(ATLAS_NIGHT.waterLabel, ATLAS_NIGHT.water)).toBeGreaterThan(3);
  });
});
