/**
 * Day terrain: OpenGravel's own daytime basemap, the partner of Night terrain
 * (`night-contrast-style.ts`). A hosted style repainted at load time, so it
 * stays in version control and needs no token beyond the one the tiles use.
 *
 * - land is the app's warm paper; woods and public land are soft sage, so the
 *   purple ride line is the strongest colour on the map;
 * - hills are drawn in warm brown shade and are easier to see than stock;
 * - gravel is tan, a little wider than a paved road, wherever the tiles say
 *   `unpaved`. A road whose surface nobody recorded keeps the plain road
 *   colour, which claims nothing;
 * - big roads are pale gold, small ones white with a sand edge.
 *
 * It paints both Mapbox Outdoors and OpenFreeMap Liberty: a layer is painted by
 * the job its id names, and a layer it does not know keeps its own paint, so an
 * upstream change degrades to stock and never to blank. Pure; the input is not
 * mutated.
 */

import { contoursInFeet } from "./contour-feet";

export const DAY_TERRAIN = {
  land: "#f2ede0",
  wood: "#d3dcbc",
  grass: "#e4e6cb",
  town: "#ebe4d5",
  water: "#a9c9d3",
  waterLabel: "#33606f",
  shadow: "rgba(92, 74, 46, 0.17)",
  highlight: "rgba(255, 252, 242, 0.42)",
  contour: "#a08f6f",
  road: "#fffdf7",
  roadEdge: "#cbbfa8",
  primary: "#f8e6bf",
  primaryEdge: "#c9ac74",
  motorway: "#eec27f",
  motorwayEdge: "#b98c45",
  unpaved: "#b07a35",
  unpavedEdge: "#f7f0e0",
  unknownTrack: "#b5b3a8",
  path: "#d9cdb6",
  rail: "#b9b1a0",
  boundary: "#9a917f",
  parkEdge: "#a9b78c",
  building: "#ddd4c2",
  label: "#26343c",
  labelSoft: "#566267",
  halo: "#f7f3e9",
} as const;

interface StyleLayer {
  id: string;
  type: string;
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
  [key: string]: unknown;
}

interface StyleDocument {
  layers?: StyleLayer[];
  [key: string]: unknown;
}

const UNPAVED: unknown = ["==", ["get", "surface"], "unpaved"];
/** Tan is for a surface somebody recorded as `unpaved`; a track is not proof of one. */
const GRAVEL: unknown = UNPAVED;
/** A track whose surface nobody recorded: seen to be a track, and claimed to be nothing. */
const UNKNOWN_TRACK: unknown = ["all", ["==", ["get", "class"], "track"], ["!", ["has", "surface"]]];

type RoadClass = "motorway" | "primary" | "small" | "path";

/** Which kind of road a layer draws, in either supplier's names. */
function roadClass(id: string): RoadClass | null {
  if (!/^(road|bridge|tunnel)[-_]/.test(id) || /rail|pattern|arrow|label|shield|construction|intersection/.test(id)) return null;
  if (/path|pedestrian|steps|trail|cycleway|piste/.test(id)) return "path";
  if (/motorway/.test(id)) return "motorway";
  if (/primary|trunk|major-link/.test(id)) return "primary";
  return "small";
}

/** Half a pixel wider where the road is gravel. The zoom curve stays the outer expression. */
function gravelWidth(width: unknown): unknown {
  if (!Array.isArray(width) || width[0] !== "interpolate") return width;
  return width.map((part: unknown, index) =>
    index >= 4 && index % 2 === 0 && typeof part === "number" && part > 0 ? ["case", GRAVEL, part + 0.5, part] : part);
}

function paintRoad(layer: StyleLayer, kind: RoadClass, paint: Record<string, unknown>): void {
  if (kind === "path") {
    // A footpath is not somewhere to ride: it stays quiet.
    if (!/[-_](bg|case|casing)$/.test(layer.id)) paint["line-color"] = DAY_TERRAIN.path;
    else paint["line-color"] = DAY_TERRAIN.halo;
    return;
  }
  const edge = /[-_](case|casing)$/.test(layer.id);
  if (kind === "motorway") {
    // Mapbox draws trunk roads in the motorway layer; the class says which is which.
    const [main, trunk] = edge ? [DAY_TERRAIN.motorwayEdge, DAY_TERRAIN.primaryEdge] : [DAY_TERRAIN.motorway, DAY_TERRAIN.primary];
    paint["line-color"] = /trunk/.test(layer.id) ? ["match", ["get", "class"], ["trunk", "trunk_link"], trunk, main] : main;
    return;
  }
  if (kind === "primary") {
    paint["line-color"] = edge ? DAY_TERRAIN.primaryEdge : DAY_TERRAIN.primary;
    return;
  }
  paint["line-color"] = edge
    ? ["case", GRAVEL, DAY_TERRAIN.unpavedEdge, DAY_TERRAIN.roadEdge]
    : ["case", GRAVEL, DAY_TERRAIN.unpaved, UNKNOWN_TRACK, DAY_TERRAIN.unknownTrack, DAY_TERRAIN.road];
  if (!edge) paint["line-width"] = gravelWidth(paint["line-width"]);
  if (paint["line-width"] === undefined) delete paint["line-width"];
}

function paintLine(layer: StyleLayer, paint: Record<string, unknown>): void {
  const id = layer.id;
  const road = roadClass(id);
  if (road !== null) paintRoad(layer, road, paint);
  else if (/^(road|bridge|tunnel)[-_].*rail/.test(id)) paint["line-color"] = DAY_TERRAIN.rail;
  else if (/^waterway/.test(id)) paint["line-color"] = DAY_TERRAIN.water;
  else if (id === "contour-line") paint["line-color"] = DAY_TERRAIN.contour;
  else if (/^national-park|^park_outline/.test(id)) paint["line-color"] = DAY_TERRAIN.parkEdge;
  else if (/^(admin|boundary)/.test(id)) paint["line-color"] = /-bg$/.test(id) ? DAY_TERRAIN.halo : DAY_TERRAIN.boundary;
  else if (/^land-structure/.test(id)) paint["line-color"] = DAY_TERRAIN.land;
}

/** Mapbox keeps every land cover in one layer and tells them apart by class. */
const LAND_COVER: unknown = ["match", ["get", "class"],
  ["wood", "scrub"], DAY_TERRAIN.wood,
  ["grass", "park", "pitch", "cemetery", "glacier", "crop", "agriculture"], DAY_TERRAIN.grass,
  DAY_TERRAIN.town];

function paintFill(layer: StyleLayer, paint: Record<string, unknown>): void {
  const id = layer.id;
  const flat = (colour: unknown, opacity?: number): void => {
    paint["fill-color"] = colour;
    if (opacity !== undefined) paint["fill-opacity"] = opacity;
  };
  if (id === "landcover") flat(LAND_COVER);
  else if (id === "landuse") flat(LAND_COVER, 0.7);
  else if (id === "hillshade") {
    paint["fill-color"] = ["interpolate", ["linear"], ["zoom"],
      14, ["match", ["get", "class"], "shadow", DAY_TERRAIN.shadow, DAY_TERRAIN.highlight],
      16, ["match", ["get", "class"], "shadow", "rgba(92, 74, 46, 0)", "rgba(255, 252, 242, 0)"]];
  }
  else if (id === "national-park" || id === "park") {
    // Game lands, state forests and parks: where the gravel usually is.
    flat(DAY_TERRAIN.wood);
    if (paint["fill-outline-color"] !== undefined) paint["fill-outline-color"] = DAY_TERRAIN.parkEdge;
  }
  else if (id === "landcover_wood") flat(DAY_TERRAIN.wood, 0.9);
  else if (/^landcover_grass$|^landuse_(pitch|track|cemetery)$/.test(id)) flat(DAY_TERRAIN.grass);
  else if (/^landuse_(residential|hospital|school)$/.test(id)) flat(DAY_TERRAIN.town);
  else if (id === "water" || id === "water-shadow") flat(DAY_TERRAIN.water);
  else if (id === "water-depth") flat("rgba(120, 168, 184, 0.22)");
  else if (id === "land-structure-polygon") flat(DAY_TERRAIN.land);
  else if (/^building/.test(id)) {
    flat(DAY_TERRAIN.building);
    if (paint["fill-outline-color"] !== undefined) paint["fill-outline-color"] = DAY_TERRAIN.roadEdge;
  }
}

function paintSymbol(layer: StyleLayer, paint: Record<string, unknown>): void {
  const id = layer.id;
  // Shields keep their own sprites: a rider knows them at a glance.
  if (/shield|arrow/.test(id) || layer.layout?.["text-field"] === undefined) return;
  const water = /water|ferry/.test(id);
  const place = /settlement|state|country|continent|^label_/.test(id) && !/subdivision|other/.test(id);
  paint["text-color"] = water ? DAY_TERRAIN.waterLabel : place ? DAY_TERRAIN.label : DAY_TERRAIN.labelSoft;
  paint["text-halo-color"] = DAY_TERRAIN.halo;
}

/** Repaints a hosted day style into Day terrain. */
export function toDayTerrain<T extends StyleDocument>(style: T): T {
  const layers = (style.layers ?? []).map((layer) => {
    const paint: Record<string, unknown> = { ...(layer.paint ?? {}) };
    if (layer.type === "background") paint["background-color"] = DAY_TERRAIN.land;
    else if (layer.type === "fill") paintFill(layer, paint);
    else if (layer.type === "line") paintLine(layer, paint);
    else if (layer.type === "symbol") paintSymbol(layer, paint);
    return { ...layer, paint };
  });
  return { ...style, layers: contoursInFeet(layers) };
}
