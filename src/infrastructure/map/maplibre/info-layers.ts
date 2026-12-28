/**
 * The rider's map layers on the MapLibre host (UX rework phase 8).
 *
 * Provider features for the layers the rider switched on, drawn under the ride:
 * alert areas as tinted fills, road layers as lines styled per layer, and stops
 * as coloured dots with a paper ring. The traffic-flow raster is a separate
 * source the host inserts under the basemap's labels, like satellite imagery.
 */

import { MAP_LAYERS, windArrowProperties, type InfoFeature, type MapLayerId } from "@/application/map-layers";
import type { MapScene } from "@/application/map/types";

import type { MapLayerSpec, MapPalette } from "./style";


/** Dirt evidence draws dashed, like a dirt road on a paper map. */
const DASHED_LINE_LAYERS = ["gravel", "rough-tracks"];
/** Points that are not dots: wind draws arrows, and a twisty road's point is where its name goes. */
const OWN_POINT_LAYERS = ["wind", "great-roads", "river-levels"];
/** Layers whose features each carry the colour that says how bad it is. */
const OWN_COLOUR_LAYERS: readonly MapLayerId[] = ["river-levels", "storm-risk"];
export const INFO_SOURCE_ID = "ogv-info";
export const TRAFFIC_FLOW_SOURCE_ID = "ogv-traffic-flow";
/** A picture layer's source and layer: "ogv-snow-depth". */
export const rasterOverlayId = (layerId: MapLayerId): string => `ogv-${layerId}`;

export const INFO_LAYER_IDS = {
  fill: "ogv-info-fill",
  slope: "ogv-info-slope",
  outline: "ogv-info-outline",
  line: "ogv-info-line",
  lineCasing: "ogv-info-line-casing",
  point: "ogv-info-point",
  pointSelected: "ogv-info-point-selected",
  /** River gauges stand miles apart, so theirs show before the other dots do. */
  gauge: "ogv-info-gauge",
  /** The wind layer's arrows (map-experience wave 3, item 13). */
  windArrow: "ogv-info-wind-arrow",
  label: "ogv-info-label",
  /** Twisty roads have their own line, under the ride: the info lines above it carry warnings. */
  twisty: "ogv-info-twisty",
  twistyCasing: "ogv-info-twisty-casing",
  /** The names of the twisty roads, upright at their middles: no label can follow bends like these. */
  roadName: "ogv-info-road-name",
} as const;

/** Layers a tap can land on, top first. */
export const INFO_HIT_LAYERS = [
  INFO_LAYER_IDS.pointSelected,
  INFO_LAYER_IDS.point,
  INFO_LAYER_IDS.gauge,
  INFO_LAYER_IDS.windArrow,
  INFO_LAYER_IDS.line,
  INFO_LAYER_IDS.twisty,
  INFO_LAYER_IDS.roadName,
  "ogv-info-surface",
  INFO_LAYER_IDS.slope,
  INFO_LAYER_IDS.fill,
] as const;

/** `["match", ["get", "layerId"], id, colour, …, fallback]` from the catalogue. */
function colourByLayer(palette: MapPalette): unknown {
  const themed: Partial<Record<InfoFeature["layerId"], string>> = {
    contours: palette.trailBrown, slope: palette.goldenHour, mvum: palette.deepSpruce,
    "work-zones": palette.ember, "active-fire": palette.emberStrong, "public-land": palette.topoSage,
  };
  return ["match", ["get", "layerId"], ...MAP_LAYERS.flatMap((layer) => [layer.id, OWN_COLOUR_LAYERS.includes(layer.id) ? ["coalesce", ["get", "color"], layer.color] : themed[layer.id] ?? layer.color]), palette.slate];
}

/** Dots wait for this zoom, so the overview stays roads and places. */
const DOTS_ZOOM = 11;

export function infoLayerSpecs(palette: MapPalette): readonly MapLayerSpec[] {
  return baseInfoLayerSpecs(palette).map((spec) => (spec.id === INFO_LAYER_IDS.point ? calmPoints(spec) : spec));
}

/** A value from 600 (worth showing) to 1200 (very twisty): the twistier the road, the bolder. */
function byTwistiness(least: unknown, most: unknown): unknown {
  return ["interpolate", ["linear"], ["coalesce", ["get", "weight"], 0], 600, least, 1200, most];
}

/** Orange and red dots wait for zoom 11, then grow from 3px to 5px at zoom 14. */
function calmPoints(spec: MapLayerSpec): MapLayerSpec {
  return {
    ...spec,
    minzoom: DOTS_ZOOM,
    paint: { ...(spec.paint as Record<string, unknown>), "circle-radius": ["interpolate", ["linear"], ["zoom"], DOTS_ZOOM, 3, 14, 5] },
  };
}

function baseInfoLayerSpecs(palette: MapPalette): readonly MapLayerSpec[] {
  const isPolygon = ["==", ["geometry-type"], "Polygon"];
  const isLine = ["==", ["geometry-type"], "LineString"];
  const isPoint = ["==", ["geometry-type"], "Point"];
  const isTwisty = ["all", isLine, ["==", ["get", "layerId"], "great-roads"]];
  return [
    {
      id: INFO_LAYER_IDS.fill,
      type: "fill",
      source: INFO_SOURCE_ID,
      filter: ["all", isPolygon, ["!=", ["get", "layerId"], "slope"]],
      paint: {
        "fill-color": colourByLayer(palette),
        "fill-opacity": ["match", ["get", "layerId"], "weather", 0.16, "storm-risk", 0.28, 0.12],
      },
    },
    {
      id: INFO_LAYER_IDS.slope,
      type: "fill",
      source: INFO_SOURCE_ID,
      filter: ["all", isPolygon, ["==", ["get", "layerId"], "slope"]],
      paint: {
        // Adjacent DEM cells are a continuous tint, not a grid of outlined boxes.
        "fill-antialias": false,
        "fill-color": ["step", ["get", "weight"], palette.trailBrown, 10, palette.goldenHour, 25, palette.ember],
        // Flat ground (including water) stays clear; steep ground never hides roads.
        "fill-opacity": ["step", ["get", "weight"], 0, 10, 0.12, 25, 0.22],
      },
    },
    {
      id: INFO_LAYER_IDS.outline,
      type: "line",
      source: INFO_SOURCE_ID,
      filter: ["all", isPolygon, ["!=", ["get", "layerId"], "slope"]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": colourByLayer(palette),
        "line-width": 1.5,
        "line-opacity": 0.7,
        "line-dasharray": [3, 2],
      },
    },
    {
      id: INFO_LAYER_IDS.twistyCasing,
      type: "line",
      source: INFO_SOURCE_ID,
      filter: isTwisty,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": palette.paper, "line-opacity": 0.85, "line-width": ["interpolate", ["linear"], ["zoom"], 8, byTwistiness(3.2, 5.4), 14, byTwistiness(6, 10)] },
    },
    {
      id: INFO_LAYER_IDS.twisty,
      type: "line",
      source: INFO_SOURCE_ID,
      filter: isTwisty,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": byTwistiness(palette.ember, palette.emberStrong), "line-opacity": 1, "line-width": ["interpolate", ["linear"], ["zoom"], 8, byTwistiness(1.6, 3.4), 14, byTwistiness(3.5, 7)] },
    },
    {
      id: INFO_LAYER_IDS.lineCasing,
      type: "line",
      source: INFO_SOURCE_ID,
      filter: ["all", isLine, ["in", ["get", "layerId"], ["literal", ["road-history", "live-traffic", "trails"]]]],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": ["case", ["==", ["get", "layerId"], "trails"], ["coalesce", ["get", "color"], "#b54e36"], palette.paper],
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          8,
          ["match", ["get", "layerId"], "road-history", 2, "trails", 4, 3.5],
          14,
          ["match", ["get", "layerId"], "road-history", 4, "trails", 8, 8],
        ],
        "line-opacity": ["match", ["get", "layerId"], "road-history", 0.34, 0.85],
      },
    },
    {
      id: INFO_LAYER_IDS.line,
      type: "line",
      source: INFO_SOURCE_ID,
      filter: ["all", isLine, ["!", ["in", ["get", "layerId"], ["literal", [...DASHED_LINE_LAYERS, "great-roads"]]]]],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        // Terrain and access use the active Day/Night palette.
        "line-color": [
          "case",
          ["==", ["get", "layerId"], "trails"], palette.paper,
          ["==", ["get", "layerId"], "mvum"],
          ["step", ["get", "weight"], palette.ember, 0.25, palette.goldenHour, 0.75, palette.deepSpruce],
          colourByLayer(palette),
        ],
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          8,
          ["match", ["get", "layerId"], "rider-picked", 1, "road-history", 1.2, "contours", ["get", "weight"], "live-traffic", 2.5, "trails", 1.4, 1.5],
          // Riding zooms: a dirt road has to read from the handlebar, not only from a desk.
          12,
          ["match", ["get", "layerId"], "rider-picked", 1.8, "road-history", 2.4, "contours", ["get", "weight"], "live-traffic", 4.8, "trails", 2.5, "gravel", 4.4, 2.8],
          14,
          ["match", ["get", "layerId"], "rider-picked", 2.2, "road-history", 3, "contours", ["get", "weight"], "live-traffic", 6, "trails", 3, "gravel", 5.5, 3.5],
        ],
        // Rider-picked outlines recede: in a dense library (south-east PA) a
        // hundred plum loops at zoom 10 buried the map (QA 2026-12-15).
        "line-opacity": ["match", ["get", "layerId"], "rider-picked", 0.45, "road-history", 0.42, 0.85],
      },
    },
    {
      id: "ogv-info-surface", type: "line", source: INFO_SOURCE_ID,
      filter: ["all", isLine, ["in", ["get", "layerId"], ["literal", DASHED_LINE_LAYERS]]],
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": palette.trailBrown, "line-width": ["interpolate", ["linear"], ["zoom"], 8, ["interpolate", ["linear"], ["coalesce", ["get", "weight"], 0], 0, 1.5, 1, 3], 14, ["interpolate", ["linear"], ["coalesce", ["get", "weight"], 0], 0, 3, 1, 6]], "line-dasharray": [2, 1.2], "line-opacity": 0.92 },
    },
    {
      id: INFO_LAYER_IDS.point,
      type: "circle",
      source: INFO_SOURCE_ID,
      // Wind points are arrows, not dots: they must never be drawn twice.
      filter: ["all", isPoint, ["!", ["in", ["get", "layerId"], ["literal", OWN_POINT_LAYERS]]], ["!=", ["get", "selected"], true]],
      paint: {
        // Small at overview zooms so a busy layer never buries the ride.
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 11, 4, 14, 7],
        "circle-color": colourByLayer(palette),
        "circle-stroke-color": palette.paper,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 12, 2],
      },
    },
    {
      id: INFO_LAYER_IDS.gauge,
      type: "circle",
      source: INFO_SOURCE_ID,
      filter: ["all", isPoint, ["==", ["get", "layerId"], "river-levels"]],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 5, 12, 8],
        "circle-color": colourByLayer(palette),
        "circle-stroke-color": palette.paper,
        "circle-stroke-width": ["case", ["==", ["get", "selected"], true], 4, 2],
      },
    },
    {
      id: INFO_LAYER_IDS.pointSelected,
      type: "circle",
      source: INFO_SOURCE_ID,
      // Points only: a circle layer would put a ball on every corner of a tapped area.
      filter: ["all", isPoint, ["==", ["get", "selected"], true], ["!", ["in", ["get", "layerId"], ["literal", OWN_POINT_LAYERS]]]],
      paint: {
        "circle-radius": 10,
        "circle-color": colourByLayer(palette),
        "circle-stroke-color": palette.ink,
        "circle-stroke-width": 3,
      },
    },
    {
      // Wind arrows (map-experience wave 3, item 13): an image per strength band,
      // turned downwind by the reading. The size and image are the reading's own
      // projection ({@link windArrowProperties}), so the layer has no scale of its own.
      id: INFO_LAYER_IDS.windArrow,
      type: "symbol",
      source: INFO_SOURCE_ID,
      filter: ["all", isPoint, ["==", ["get", "layerId"], "wind"]],
      minzoom: 8,
      // The catalogue stops the layer at zoom 12; the renderer's own maxzoom is
      // exclusive, so 13 keeps every zoom the layer is on for.
      maxzoom: 13,
      layout: {
        "icon-image": ["get", "icon"],
        "icon-rotate": ["coalesce", ["get", "direction"], 0],
        "icon-rotation-alignment": "map",
        "icon-pitch-alignment": "map",
        "icon-size": ["case", ["==", ["get", "selected"], true], ["*", ["get", "size"], 1.3], ["get", "size"]],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "icon-padding": 0,
        // The speed sits under the arrow, upright, so the reading is legible at a glance.
        "text-field": ["to-string", ["get", "speed"]],
        "text-font": ["Open Sans Bold"],
        "text-size": 12,
        "text-offset": [0, 1.6],
        "text-rotation-alignment": "viewport",
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "icon-opacity": 0.92, "text-color": palette.ink, "text-halo-color": palette.paper, "text-halo-width": 1.5 },
    },
    {
      id: INFO_LAYER_IDS.roadName,
      type: "symbol",
      source: INFO_SOURCE_ID,
      filter: ["all", isPoint, ["==", ["get", "layerId"], "great-roads"]],
      minzoom: 10,
      layout: {
        // The twistier road keeps its name where two would touch.
        "symbol-sort-key": ["-", 0, ["coalesce", ["get", "weight"], 0]],
        "text-field": ["get", "name"],
        "text-font": ["Open Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 14, 13],
        "text-variable-anchor": ["left", "right", "bottom", "top"],
        "text-radial-offset": 0.8,
        "text-justify": "auto",
        "text-max-width": 8,
      },
      paint: { "text-color": palette.emberStrong, "text-halo-color": palette.paper, "text-halo-width": 1.8 },
    },
    {
      id: INFO_LAYER_IDS.label,
      type: "symbol",
      source: INFO_SOURCE_ID,
      filter: ["all", isPoint, ["!", ["in", ["get", "layerId"], ["literal", OWN_POINT_LAYERS]]]],
      minzoom: 13,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Open Sans Bold"],
        "text-size": 11.5,
        "text-offset": [0, 1.1],
        "text-anchor": "top",
        "text-max-width": 9,
        "text-optional": true,
      },
      paint: {
        "text-color": palette.ink,
        "text-halo-color": palette.paper,
        "text-halo-width": 1.5,
      },
    },
  ];
}

/** GeoJSON for the info source: each feature carries its layer and selection. */
export function infoFeatureCollection(scene: MapScene): {
  readonly type: "FeatureCollection";
  readonly features: readonly unknown[];
} {
  const layers = scene.infoLayers ?? null;
  if (layers === null) return { type: "FeatureCollection", features: [] };
  return {
    type: "FeatureCollection",
    features: layers.features.flatMap((feature: InfoFeature) => {
      const properties = {
        id: feature.id,
        layerId: feature.layerId,
        name: feature.name,
        weight: feature.weight ?? 0,
        ...(feature.color === undefined ? {} : { color: feature.color }),
        ...(feature.overlay === undefined ? {} : { overlay: feature.overlay }),
        ...windArrowProperties(feature.wind),
        selected: feature.id === layers.selectedId,
      };
      const drawn = { type: "Feature", id: undefined, properties, geometry: feature.geometry };
      // A twisty road also has a point at its middle, for its name. A road without one says nothing.
      if (feature.layerId !== "great-roads" || feature.geometry.type !== "LineString" || feature.name === "Twisty road") return [drawn];
      const line = feature.geometry.coordinates;
      return [drawn, { ...drawn, geometry: { type: "Point", coordinates: line[Math.floor(line.length / 2)] } }];
    }),
  };
}
