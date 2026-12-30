import { describe, expect, it, vi } from "vitest";

import { keepAboveGround, missedGround } from "@/infrastructure/map/maplibre/follow-ground";
import { rideLight, rideRoadLayout, rideLandPaint, rideWaterLayerSpecs, RIDE_WATER_LAYER_IDS, rideNameGapLayerSpec, ridePhotoLayerSpec, rideSky } from "@/infrastructure/map/maplibre/ride-scenery";

describe("the ride map's land", () => {
  const layers = [
    { id: "land", type: "background" }, { id: "landuse", type: "fill" }, { id: "road-street", type: "line" },
    { id: "road-minor", type: "line" }, { id: "road-label", type: "symbol" }, { id: "ogv-background", type: "background" },
  ];

  it("repaints ground and streets it knows, makes street names stand out, and leaves our own layers alone", () => {
    expect([...new Set(rideLandPaint(layers, "map", "day").map(({ id }) => id))]).toEqual(["land", "landuse", "road-street", "road-minor", "road-label"]);
  });

  it("hides parking aisles, never a dirt track", () => {
    const minor = rideLandPaint(layers, "map", "day").find(({ id }) => id === "road-minor");
    expect(minor?.value).toEqual(["match", ["get", "class"], "service", 0, 0.85]);
  });

  it("leaves the slip roads to their own colours, and paints water only where the map has it", () => {
    expect(rideLandPaint([{ id: "road-minor-link", type: "line" }], "map", "day")[0]?.property).toBe("line-color");
    expect(rideWaterLayerSpecs([{ type: "fill", source: "composite", "source-layer": "water" }, { type: "line", source: "composite", "source-layer": "waterway" }], "map").map(({ id }) => id)).toEqual(RIDE_WATER_LAYER_IDS);
    expect(rideWaterLayerSpecs([{ type: "fill", source: "a", "source-layer": "other" }], "night")).toEqual([]);
  });

  it("draws pavement as asphalt, gravel as gravel, and a road of unknown surface as neither", () => {
    const paint = rideLandPaint([{ id: "road-street", type: "line" }, { id: "road-street-case", type: "line" }, { id: "bridge-motorway-trunk-2", type: "line" }], "map", "day");
    const [, , paved, asphalt, unpaved, gravel, unknown] = paint[0]!.value as unknown[];
    expect([paved, unpaved]).toEqual(["paved", "unpaved"]);
    expect(new Set([asphalt, gravel, unknown, paint[1]!.value]).size).toBe(4);
    // A big road is no exception: nothing is drawn as pavement on a guess.
    expect(paint[2]!.value).toEqual(paint[0]!.value);
    expect(rideLandPaint([{ id: "road-street", type: "line" }], "night", "day")).toEqual([]);
  });

  it("keeps an unknown surface apart from pavement at night, without dots", () => {
    const [dots, colour] = rideLandPaint([{ id: "road-secondary-tertiary", type: "line" }], "night", "night");
    expect(dots).toMatchObject({ property: "line-dasharray", value: undefined });
    const [, , , paved, , gravel, unknown] = colour!.value as unknown[];
    expect(new Set([paved, gravel, unknown]).size).toBe(3);
  });

  it("keeps the photo dark at night", () => {
    const most = (look: "map" | "night") => (ridePhotoLayerSpec(look, "day")["paint"] as Record<string, number>)["raster-brightness-max"]!;
    expect(most("night")).toBeLessThan(0.5);
    expect(most("map")).toBeGreaterThan(0.9);
  });

  it("claims the room on the ride line without drawing anything", () => {
    expect(rideNameGapLayerSpec("routes", "arrow")).toMatchObject({ paint: { "icon-opacity": 0 }, layout: { "icon-ignore-placement": false } });
  });
});

describe("the sky over 3D hills", () => {
  const evening = { "sky-color": "#111111", "horizon-color": "#222222", "atmosphere-blend": 0 };
  it("keeps the evening's own colours and gives day and night their own", () => {
    expect(rideSky(evening, "map", "golden")).toMatchObject(evening);
    expect(rideSky(evening, "map", "day")["sky-color"]).not.toBe("#111111");
    expect(rideSky(evening, "night", "golden")["horizon-color"]).not.toBe("#222222");
  });
  it("is cloud in the rain by day, and stays the night's own after dark", () => {
    expect(rideSky(evening, "map", "golden", true)["sky-color"]).not.toBe("#111111");
    expect(rideSky(evening, "night", "night", true)["sky-color"]).toBe(rideSky(evening, "night", "night")["sky-color"]);
    const colour = (wet: boolean) => (ridePhotoLayerSpec("map", "golden", wet)["paint"] as Record<string, number>)["raster-saturation"]!;
    expect(colour(true)).toBeLessThan(colour(false));
  });
  it("leaves the ground near the rider clear of haze", () => expect(rideSky(evening, "map", "day")["fog-ground-blend"]).toBeGreaterThanOrEqual(0.6));
});

describe("the camera over 3D ground", () => {
  const map = (elevation: number, ground: number | null, terrain: unknown = {}) => {
    const wanted = { elevation, center: {}, setElevation: vi.fn() };
    keepAboveGround({ getTerrain: () => terrain, queryTerrainElevation: () => ground, _camera: { _requestedCameraState: wanted } });
    return wanted.setElevation;
  };

  it("goes straight to the ground when it never knew the height", () => expect(map(0, 713)).toHaveBeenCalledWith(713));
  it("eases over rolling hills", () => expect(map(700, 710)).toHaveBeenCalledWith(701.2));
  it("does nothing on a flat map, or before the heights load", () => {
    expect(map(0, 713, null)).not.toHaveBeenCalled();
    expect(map(0, null)).not.toHaveBeenCalled();
    expect(() => keepAboveGround({ getTerrain: () => ({}) })).not.toThrow();
  });
  it("knows a resting camera that was set down before the heights came", () => {
    const at = (elevation: number, ground: number | null, moving = false, terrain: unknown = {}) =>
      missedGround({ getTerrain: () => terrain, isMoving: () => moving, getCenter: () => ({}), getCenterElevation: () => elevation, queryTerrainElevation: () => ground });
    expect([at(0, 757), at(755, 757), at(0, 757, true), at(0, 757, false, null), at(0, null)]).toEqual([757, null, null, null, null]);
  });
});

describe("the light on the buildings", () => {
  it("keeps only a touch of the sunset's orange, so a white roof stays white", () => {
    const soft = rideLight({ color: "#ff0000", intensity: 0.3 }, false);
    expect(soft).toEqual({ color: "#ffb3b3", intensity: 0.3 });
    expect(rideLight({ color: "#ff0000", intensity: 0.5 }, true)).toEqual({ color: "#dfe6ec", intensity: 0.3 });
  });
});

it("keeps street names readable at a tilt across both styles without flattening route shields or POIs", () => {
  const layers = ["road-label", "highway-name-minor", "highway-name-major", "highway_name_other", "road_shield_us", "poi"].map(id => ({ id, type: "symbol" }));
  const layout = rideRoadLayout(layers);
  expect(layout.filter(p => p.property === "text-pitch-alignment" && p.value === "viewport").map(p => p.id)).toEqual(["road-label", "highway-name-minor", "highway-name-major", "highway_name_other"]);
  expect(layout.filter(p => p.property === "text-max-angle" && p.value === 22)).toHaveLength(4);
  expect(layout.some(p => p.id === "poi" || p.id === "road_shield_us")).toBe(false);
  expect(rideLandPaint(layers, "night", "night").filter(p => p.property === "text-halo-width")).toHaveLength(4);
});

it("distinguishes side streets, main roads and their edges in both OpenFreeMap styles", () => {
  for (const [minor, major, edge] of [["road_minor", "road_secondary_tertiary", "road_secondary_tertiary_casing"], ["highway_minor", "highway_major_inner", "highway_major_casing"]] as const) {
    const layers = [minor, major, edge, "road_service_track"].map(id => ({ id, type: "line" }));
    const paint = rideLandPaint(layers, minor === "highway_minor" ? "night" : "map", "day");
    const widths = paint.filter(p => p.property === "line-width").map(p => (p.value as unknown[]).at(-3));
    expect(widths).toEqual([minor === "highway_minor" ? ["match", ["get", "class"], "minor", 9, 4.05] : 9, 13, 15]);
  }
});
