import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { RIDE_DAY, toRideDay, toRideNight, isRideStyleLook } from "@/infrastructure/map/ride-style";
import { NIGHT_CONTRAST } from "@/infrastructure/map/night-contrast-style";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { contrastRatio } from "../../helpers/contrast";

const require = createRequire(import.meta.url);
type Layer = { id: string; type: string; paint?: Record<string, unknown> };
type Style = { layers: Layer[] };
// Real layers sliced from OpenFreeMap's Liberty and Dark styles (2026-12-13).
const liberty = (): Style => structuredClone(require("./fixtures/openfreemap-liberty-slice.json"));
const dark = (): Style => structuredClone(require("./fixtures/openfreemap-dark-slice.json"));
const paintOf = (style: Style, id: string) => style.layers.find((layer) => layer.id === id)!.paint!;

/** Evaluates the `case` the transform writes, for a road with this surface. */
function colourFor(value: unknown, surface: string): unknown {
  if (Array.isArray(value) && value[0] === "case") return surface === "unpaved" ? value[2] : value[3];
  return value;
}

describe("OpenGravel's native ride basemap", () => {
  it("draws gravel tan by day and leaves paved roads their own colour", () => {
    const before = liberty();
    const style = toRideDay(liberty());
    for (const id of ["road_minor", "road_service_track", "bridge_street"]) {
      const colour = paintOf(style, id)["line-color"];
      expect(colourFor(colour, "unpaved")).toBe(RIDE_DAY.unpaved);
      expect(colourFor(colour, "paved")).toEqual(paintOf(before, id)["line-color"]);
    }
    expect(colourFor(paintOf(style, "road_minor_casing")["line-color"], "unpaved")).toBe(RIDE_DAY.unpavedCasing);
    // Gravel reads against the day ground.
    expect(contrastRatio(RIDE_DAY.unpaved, RIDE_DAY.ground)).toBeGreaterThanOrEqual(3);
    // Tracks are drawn from z12, not hidden until z15.5.
    const width = paintOf(style, "road_service_track")["line-width"] as unknown[];
    expect(width[3]).toBe(12);
    expect(width[4]).toEqual(["case", ["==", ["get", "class"], "track"], 0.6, 0]);
    // Major roads and POIs are untouched.
    expect(paintOf(style, "road_trunk_primary")).toEqual(paintOf(before, "road_trunk_primary"));
    expect(paintOf(style, "poi_r1")).toEqual(paintOf(before, "poi_r1"));
  });

  it("repaints Dark in the Night palette with gravel tan a step back", () => {
    const style = toRideNight(dark());
    expect(paintOf(style, "background")["background-color"]).toBe("#0b100e");
    const minor = paintOf(style, "highway_minor");
    expect(colourFor(minor["line-color"], "unpaved")).toBe(NIGHT_CONTRAST.unpaved);
    expect(colourFor(minor["line-color"], "paved")).not.toBe(NIGHT_CONTRAST.unpaved);
    expect(colourFor(minor["line-opacity"], "unpaved")).toBe(NIGHT_CONTRAST.unpavedOpacity);
    expect(contrastRatio(NIGHT_CONTRAST.unpaved, "#0b100e")).toBeGreaterThanOrEqual(4.5);
  });

  it("leaves a zoom-curved road colour stock instead of writing an invalid style", () => {
    const style = liberty();
    const curve = ["interpolate", ["linear"], ["zoom"], 10, "#eee", 16, "#fff"];
    style.layers.find((layer) => layer.id === "road_minor")!.paint!["line-color"] = curve;
    expect(paintOf(toRideDay(style), "road_minor")["line-color"]).toEqual(curve);
  });

  it("writes styles MapLibre accepts", () => {
    const withSource = (style: Style) => ({ ...style, sources: { openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/planet" } } });
    expect(validateStyleMin(withSource(toRideDay(liberty())) as never)).toEqual([]);
    expect(validateStyleMin(withSource(toRideNight(dark())) as never)).toEqual([]);
  });

  it("knows only day and night", () => {
    expect(isRideStyleLook("day")).toBe(true);
    expect(isRideStyleLook("night")).toBe(true);
    expect(isRideStyleLook("../etc")).toBe(false);
  });
});
