import { describe, expect, it } from "vitest";

import { MAP_LAYERS } from "@/application/map-layers";
import { clampLayerBounds } from "@/application/map-layers";
import { INFO_HIT_LAYERS, INFO_LAYER_IDS, infoFeatureCollection, infoLayerSpecs } from "@/infrastructure/map/maplibre/info-layers";
import { DEFAULT_MAP_PALETTE, MAP_SOURCE_IDS, overlayLayers } from "@/infrastructure/map/maplibre/style";
import { planSceneSync } from "@/infrastructure/map/maplibre/scene-diff";
import { TWISTY_FOCUS_DIM, rideFocusChanges } from "@/infrastructure/map/maplibre/ride-focus-dim";
import type { MapScene } from "@/application/map/types";
import { filterTrafficCamerasToRoute, zoomOf } from "@/ui/layers/useMapLayers";

const EMPTY_SCENE: MapScene = {
  mode: "plan",
  routes: [],
  selectedRouteId: null,
  points: [],
  preview: null,
  avoidAreas: [],
  roadSpans: [],
  sketch: null,
  avoidHandles: [],
  previewArea: null,
  selectedObject: null,
};

describe("map layers on the renderer (phase 8)", () => {
  it("every layer has a distinct id, a colour and a source", () => {
    expect(new Set(MAP_LAYERS.map((layer) => layer.id)).size).toBe(MAP_LAYERS.length);
    for (const layer of MAP_LAYERS) {
      expect(layer.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(layer.source.length).toBeGreaterThan(0);
    }
  });

  it("draws info features under places and routes", () => {
    const ids = overlayLayers({} as never).map((layer) => layer.id);
    const infoIds = infoLayerSpecs({} as never).map((layer) => layer.id);
    expect(ids.slice(0, infoIds.length)).toEqual(infoIds);
    expect(Object.values(MAP_SOURCE_IDS)).toContain("ogv-info");
  });

  it("marks the selected feature and re-uploads only when the features or selection change", () => {
    const feature = { id: "f1", layerId: "fuel", name: "Wawa", detail: null, weight: null, geometry: { type: "Point", coordinates: [-75.4, 40.1] } } as const;
    const scene = { ...EMPTY_SCENE, infoLayers: { features: [feature], trafficFlowTiles: null, selectedId: "f1", visible: ["fuel"] } } as MapScene;
    const collection = infoFeatureCollection(scene);
    expect(collection.features[0]).toMatchObject({ properties: { id: "f1", layerId: "fuel", selected: true } });
    const first = planSceneSync(null, scene);
    const same = planSceneSync(first.fingerprints, scene);
    expect(same.infoLayers).toBe(false);
    const deselected = planSceneSync(first.fingerprints, { ...scene, infoLayers: { ...scene.infoLayers!, selectedId: null } });
    expect(deselected.infoLayers).toBe(true);
    expect(deselected.routes).toBe(false);
  });

  it("reads the zoom of a view and clips views to the served span", () => {
    // MapLibre's 512 px tiles: one degree across 1024 px is zoom ~9.5.
    expect(zoomOf({ minLon: -76, minLat: 39, maxLon: -75, maxLat: 40 }, 1024)).toBeCloseTo(9.49, 1);
    expect(clampLayerBounds({ west: -80, south: 30, east: -70, north: 50 })).toEqual({ west: -75.8, south: 39.5, east: -74.2, north: 40.5 });
  });

  it("can keep traffic cameras near the selected route without filtering other layers", () => {
    const near = { id: "near", layerId: "traffic-cameras", name: "Near", detail: null, weight: 1, geometry: { type: "Point", coordinates: [-75.25, 40.01] } } as const;
    const far = { id: "far", layerId: "traffic-cameras", name: "Far", detail: null, weight: 1, geometry: { type: "Point", coordinates: [-75.25, 40.1] } } as const;
    const fuel = { id: "fuel", layerId: "fuel", name: "Fuel", detail: null, weight: null, geometry: { type: "Point", coordinates: [-75.25, 40.2] } } as const;
    const filtered = filterTrafficCamerasToRoute(
      [near, far, fuel],
      [[-75.5, 40], [-75.0, 40]],
      5_000,
    );
    expect(filtered.map((feature) => feature.id)).toEqual(["near", "fuel"]);
  });
});

it("renders slope separately without cell seams or a mask over flat ground", () => {
  const specs = infoLayerSpecs(DEFAULT_MAP_PALETTE);
  const slope = specs.find((layer) => layer.id === "ogv-info-slope");
  expect(INFO_HIT_LAYERS).toContain("ogv-info-slope");
  expect(slope).toMatchObject({
    type: "fill",
    filter: ["all", ["==", ["geometry-type"], "Polygon"], ["==", ["get", "layerId"], "slope"]],
    paint: {
      "fill-antialias": false,
      "fill-opacity": ["step", ["get", "weight"], 0, 10, 0.12, 25, 0.22],
    },
  });
  expect(specs.find((layer) => layer.id === "ogv-info-fill")?.filter).toEqual(["all", ["==", ["geometry-type"], "Polygon"], ["!=", ["get", "layerId"], "slope"]]);
});

describe("a calmer home map (PF-6)", () => {
  const layers = infoLayerSpecs(DEFAULT_MAP_PALETTE);
  const byId = (id: string) => layers.find((layer) => layer.id === id);

  it("the dots wait for zoom 11", () => {
    expect(byId("ogv-info-point")?.minzoom).toBe(11);
    expect(byId("ogv-info-point")?.paint?.["circle-radius"]).toEqual(["interpolate", ["linear"], ["zoom"], 11, 3, 14, 5]);
  });

  it("twisty roads draw as named roads at every zoom, never as blurred spots (they read as a rash)", () => {
    expect(layers.some((layer) => layer.type === "heatmap")).toBe(false);
    expect(byId(INFO_LAYER_IDS.twisty)?.minzoom).toBeUndefined();
  });

  it("names each twisty road once, at its middle, and never as a dot", () => {
    const road = (name: string) => ({ id: name, layerId: "great-roads", name, detail: null, weight: 900, geometry: { type: "LineString", coordinates: [[-75.4, 40.1], [-75.5, 40.2], [-75.6, 40.3]] } });
    const scene = { ...EMPTY_SCENE, infoLayers: { features: [road("Swamp Creek Road"), road("Twisty road")], trafficFlowTiles: null, selectedId: null, visible: ["great-roads"] } } as unknown as MapScene;
    const points = (infoFeatureCollection(scene).features as { geometry: { type: string; coordinates: unknown }; properties: { name: string } }[]).filter((feature) => feature.geometry.type === "Point");
    expect(points.map((point) => [point.properties.name, point.geometry.coordinates])).toEqual([["Swamp Creek Road", [-75.5, 40.2]]]);
    expect(byId(INFO_LAYER_IDS.roadName)?.layout).toMatchObject({ "text-field": ["get", "name"] });
    for (const id of [INFO_LAYER_IDS.point, INFO_LAYER_IDS.pointSelected, INFO_LAYER_IDS.label]) expect(JSON.stringify(byId(id)?.filter)).toContain("great-roads");
  });

  it("a ride on the map does not hide the twisty roads beside it", () => {
    const [change] = rideFocusChanges(layers.filter((layer) => layer.id === INFO_LAYER_IDS.twisty) as never, true, new Map());
    expect(change).toMatchObject({ property: "line-opacity", value: TWISTY_FOCUS_DIM });
    expect(INFO_HIT_LAYERS).toContain(INFO_LAYER_IDS.twisty);
  });
});
