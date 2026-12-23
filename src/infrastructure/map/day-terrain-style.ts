/**
 * Day terrain: OpenGravel's own daytime basemap, the partner of Night terrain
 * (`night-contrast-style.ts`). A hosted style repainted at load time, so it
 * stays in version control and needs no token beyond the one the tiles use.
 *
 * It is a county atlas (DESIGN.md, 2026-12-22): straw farmland with furrows,
 * woods engraved tree by tree, blue streams, and hills with real shade, so the
 * red ride line is the strongest colour on the page. {@link ATLAS_NIGHT} is the
 * same page on dark green paper.
 *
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

export const DAY_TERRAIN = {
  land: "#f4ecc9",
  wood: "#a9bd7e",
  grass: "#e3e2a6",
  town: "#efe3c6",
  water: "#8fbccb",
  waterLabel: "#1f5666",
  shadow: "rgba(54, 66, 30, 0.30)",
  highlight: "rgba(255, 250, 214, 0.55)",
  contour: "#8d8a55",
  road: "#fffaea",
  roadEdge: "#a79f7c",
  primary: "#fff3cf",
  primaryEdge: "#8f8558",
  motorway: "#f6d98f",
  motorwayEdge: "#8a7338",
  unpaved: "#a4662a",
  unpavedEdge: "#f9f1d6",
  path: "#d3cba0",
  rail: "#a39c7c",
  boundary: "#80794f",
  parkEdge: "#6f8a4c",
  building: "#dccfa6",
  label: "#08271f",
  labelSoft: "#2b4a40",
  halo: "#fbf4da",
} as const;

type AtlasPalette = Readonly<Record<keyof typeof DAY_TERRAIN, string>>;

/** The same atlas printed on dark green paper: every ink keeps its job. */
export const ATLAS_NIGHT: AtlasPalette = {
  land: "#152c25",
  wood: "#1f3f31",
  grass: "#1b362b",
  town: "#1a312a",
  water: "#0c2430",
  waterLabel: "#8fc0cf",
  shadow: "rgba(2, 10, 8, 0.55)",
  highlight: "rgba(126, 160, 124, 0.20)",
  contour: "#4b6a57",
  road: "#4c665a",
  roadEdge: "#0d1f1a",
  primary: "#6d8577",
  primaryEdge: "#0d1f1a",
  motorway: "#93a58f",
  motorwayEdge: "#0d1f1a",
  unpaved: "#c89a5b",
  unpavedEdge: "#0d1f1a",
  path: "#35503f",
  rail: "#3d574a",
  boundary: "#587262",
  parkEdge: "#3d6a4c",
  building: "#223c32",
  label: "#fff5dc",
  labelSoft: "#b9c7b4",
  halo: "#0f231d",
};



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
/** Tan on the map: an `unpaved` surface, or a track nobody recorded as paved. */
const GRAVEL: unknown = ["any", UNPAVED, ["all", ["==", ["get", "class"], "track"], ["!=", ["get", "surface"], "paved"]]];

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

function paintRoad(layer: StyleLayer, kind: RoadClass, paint: Record<string, unknown>, ink: AtlasPalette): void {
  if (kind === "path") {
    // A footpath is not somewhere to ride: it stays quiet.
    if (!/[-_](bg|case|casing)$/.test(layer.id)) paint["line-color"] = ink.path;
    else paint["line-color"] = ink.halo;
    return;
  }
  const edge = /[-_](case|casing)$/.test(layer.id);
  if (kind === "motorway") {
    // Mapbox draws trunk roads in the motorway layer; the class says which is which.
    const [main, trunk] = edge ? [ink.motorwayEdge, ink.primaryEdge] : [ink.motorway, ink.primary];
    paint["line-color"] = /trunk/.test(layer.id) ? ["match", ["get", "class"], ["trunk", "trunk_link"], trunk, main] : main;
    return;
  }
  if (kind === "primary") {
    paint["line-color"] = edge ? ink.primaryEdge : ink.primary;
    return;
  }
  paint["line-color"] = edge
    ? ["case", GRAVEL, ink.unpavedEdge, ink.roadEdge]
    : ["case", GRAVEL, ink.unpaved, ink.road];
  if (!edge) paint["line-width"] = gravelWidth(paint["line-width"]);
  if (paint["line-width"] === undefined) delete paint["line-width"];
}

function paintLine(layer: StyleLayer, paint: Record<string, unknown>, ink: AtlasPalette): void {
  const id = layer.id;
  const road = roadClass(id);
  if (road !== null) paintRoad(layer, road, paint, ink);
  else if (/^(road|bridge|tunnel)[-_].*rail/.test(id)) paint["line-color"] = ink.rail;
  else if (/^waterway/.test(id)) paint["line-color"] = ink.water;
  else if (id === "contour-line") paint["line-color"] = ink.contour;
  else if (/^national-park|^park_outline/.test(id)) paint["line-color"] = ink.parkEdge;
  else if (/^(admin|boundary)/.test(id)) paint["line-color"] = /-bg$/.test(id) ? ink.halo : ink.boundary;
  else if (/^land-structure/.test(id)) paint["line-color"] = ink.land;
}

/** Mapbox keeps every land cover in one layer and tells them apart by class. */
const landCover = (ink: AtlasPalette): unknown => ["match", ["get", "class"],
  ["wood", "scrub"], ink.wood,
  ["grass", "park", "pitch", "cemetery", "glacier", "crop", "agriculture"], ink.grass,
  ink.town];

function paintFill(layer: StyleLayer, paint: Record<string, unknown>, ink: AtlasPalette): void {
  const id = layer.id;
  const flat = (colour: unknown, opacity?: number): void => {
    paint["fill-color"] = colour;
    if (opacity !== undefined) paint["fill-opacity"] = opacity;
  };
  if (id === "landcover") flat(landCover(ink));
  else if (id === "landuse") flat(landCover(ink), 0.85);
  else if (id === "hillshade") {
    paint["fill-color"] = ["interpolate", ["linear"], ["zoom"],
      14, ["match", ["get", "class"], "shadow", ink.shadow, ink.highlight],
      16, ["match", ["get", "class"], "shadow", "rgba(54, 66, 30, 0)", "rgba(255, 250, 214, 0)"]];
  }
  else if (id === "national-park" || id === "park") {
    // Game lands, state forests and parks: where the gravel usually is.
    flat(ink.wood);
    if (paint["fill-outline-color"] !== undefined) paint["fill-outline-color"] = ink.parkEdge;
  }
  else if (id === "landcover_wood") flat(ink.wood, 0.9);
  else if (/^landcover_grass$|^landuse_(pitch|track|cemetery)$/.test(id)) flat(ink.grass);
  else if (/^landuse_(residential|hospital|school)$/.test(id)) flat(ink.town);
  else if (id === "water" || id === "water-shadow") flat(ink.water);
  else if (id === "water-depth") flat("rgba(120, 168, 184, 0.22)");
  else if (id === "land-structure-polygon") flat(ink.land);
  else if (/^building/.test(id)) {
    flat(ink.building);
    if (paint["fill-outline-color"] !== undefined) paint["fill-outline-color"] = ink.roadEdge;
  }
}

function paintSymbol(layer: StyleLayer, paint: Record<string, unknown>, ink: AtlasPalette): void {
  const id = layer.id;
  // Shields keep their own sprites: a rider knows them at a glance.
  if (/shield|arrow/.test(id) || layer.layout?.["text-field"] === undefined) return;
  const water = /water|ferry/.test(id);
  const place = /settlement|state|country|continent|^label_/.test(id) && !/subdivision|other/.test(id);
  paint["text-color"] = water ? ink.waterLabel : place ? ink.label : ink.labelSoft;
  paint["text-halo-color"] = ink.halo;
}

/** The atlas's two engravings: tree crowns on woods, furrows on farmland. The host adds the images. */
export const ATLAS_WOODS_IMAGE_ID = "ogv-atlas-woods";
export const ATLAS_FIELDS_IMAGE_ID = "ogv-atlas-fields";

function engraving(layer: StyleLayer, image: string, classes: readonly string[] | null): StyleLayer {
  const only = classes === null ? undefined : ["match", ["get", "class"], classes, true, false];
  const { paint: _paint, layout: _layout, filter, ...rest } = layer;
  return {
    ...rest,
    id: `${layer.id}-${image}`,
    ...(only === undefined ? (filter === undefined ? {} : { filter }) : { filter: filter === undefined ? only : ["all", filter, only] }),
    paint: {
      "fill-pattern": image,
      // Whole counties are plain colour; the trees come up as the rider comes down to the roads.
      "fill-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0, 9, 0.75, 13, 0.9, 16, 0.5],
    },
  };
}

function engravings(layer: StyleLayer): readonly StyleLayer[] {
  if (layer.type !== "fill") return [];
  if (layer.id === "landcover_wood") return [engraving(layer, ATLAS_WOODS_IMAGE_ID, null)];
  if (layer.id !== "landcover" && layer.id !== "landuse") return [];
  return [
    engraving(layer, ATLAS_FIELDS_IMAGE_ID, ["crop", "agriculture"]),
    engraving(layer, ATLAS_WOODS_IMAGE_ID, ["wood"]),
  ];
}

/** Repaints a hosted day style as the County Atlas, by day or by night. */
export function toDayTerrain<T extends StyleDocument>(style: T, ink: AtlasPalette = DAY_TERRAIN): T {
  const layers = (style.layers ?? []).flatMap((layer) => {
    const paint: Record<string, unknown> = { ...(layer.paint ?? {}) };
    if (layer.type === "background") paint["background-color"] = ink.land;
    else if (layer.type === "fill") paintFill(layer, paint, ink);
    else if (layer.type === "line") paintLine(layer, paint, ink);
    else if (layer.type === "symbol") paintSymbol(layer, paint, ink);
    // Shield plates are printed for daylight: at night they step back.
    if (ink !== DAY_TERRAIN && /shield/.test(layer.id)) paint["icon-opacity"] = 0.55;
    return [{ ...layer, paint }, ...engravings(layer)];
  });
  return { ...style, layers };
}
