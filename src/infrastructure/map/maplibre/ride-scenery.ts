/**
 * What makes the ride map look like the land the rider is in, at a cost a phone
 * can carry: shaded hills, standing buildings and haze in the hour's own light.
 *
 * It is not 3D terrain. Terrain keeps a picture of every tile and once took the
 * iPhone page past its 2 GB limit; this is one shading layer from coarse height
 * tiles (a tile covers about three miles, so a ride needs a handful) and the
 * building shapes the basemap already downloaded.
 */

import type { PhotoSupplier } from "@/infrastructure/map/basemap";
import type { BasemapLook } from "@/infrastructure/map/night-contrast-style";

import { IN_FULL_LEAF, type LeafSeason } from "@/application/map/leaf-season";

import { MAPTERHORN_TILES, type HostedStyleLayer } from "./visual-detail";
import type { SunTone } from "./sun-lighting";

export const RIDE_RELIEF_SOURCE_ID = "og-ride-relief-dem";
export const RIDE_RELIEF_LAYER_ID = "og-ride-relief";

/** Heights at about 8 m a dot: every hollow a road follows, in a few small tiles. */
export function rideReliefSourceSpec(): Readonly<Record<string, unknown>> {
  return {
    type: "raster-dem",
    tiles: [MAPTERHORN_TILES],
    encoding: "terrarium",
    tileSize: 512,
    maxzoom: 13,
    // The trees and roofs are credited here: they stand whether or not there is a photo.
    attribution: "<a href='https://mapterhorn.com/attribution'>© Mapterhorn</a> · Tree heights © Meta, World Resources Institute (CC BY 4.0) · Colours USGS",
  };
}

/** The heights written along a hill's lines: true, and nothing a rider reads at 50 mph. */
export const QUIET_ON_RIDE: readonly string[] = ["contour-label"];

/**
 * Small marks between the road layers: one-way arrows, turning circles, gates.
 * Over raised ground each of them cuts the ground in two, and every cut keeps one
 * more large picture of every tile: ten where two do. The route says which way.
 */
const CUTS_THE_GROUND = /oneway-arrow|road_one_way|turning-feature|level-crossing|gate-label/;
export function quietOnRide(layers: readonly { readonly id: string; readonly type: string }[], standingHills: boolean): readonly string[] {
  return [...QUIET_ON_RIDE, ...(standingHills ? layers.filter(({ id, type }) => (type === "symbol" || type === "circle") && CUTS_THE_GROUND.test(id)).map(({ id }) => id) : [])];
}

/** Where what stands on the ground belongs: over every road, under the first name. */
export function standingAnchor(layers: readonly { readonly id: string; readonly type: string }[]): string | undefined {
  const roads = layers.reduce((last, { id, type }, at) => (type === "line" && /^(road|bridge)[-_]/.test(id) ? at : last), -1);
  return roads < 0 ? undefined : layers.slice(roads + 1).find(({ id, type }) => type === "symbol" || id.startsWith("ogv-"))?.id;
}

const ON_THE_GROUND = new Set(["background", "fill", "line", "raster", "hillshade", "color-relief"]);
export interface GroundMove { readonly id: string; /** What it lay under before: where it goes back to. */ readonly before: string | undefined }
/**
 * Over raised ground the whole land is painted once more for every run of flat
 * layers between names and marks: four times over, for a rider who sees one. Every
 * flat layer above the standing things moves in one run, in its own order, under
 * the names; `before` is the layer they all go under. `null` when there is nothing to move.
 */
export function groundInOneRun(layers: readonly { readonly id: string; readonly type: string }[], standing: string): { readonly under: string; readonly moves: readonly GroundMove[] } | null {
  const from = layers.findIndex(({ id }) => id === standing);
  const flat = ({ type }: { readonly type: string }): boolean => ON_THE_GROUND.has(type);
  const first = from < 0 ? -1 : layers.findIndex((layer, at) => at > from && flat(layer));
  const name = first < 0 ? -1 : layers.findIndex((layer, at) => at > first && !flat(layer));
  if (name < 0) return null;
  const moves = layers.flatMap((layer, at): GroundMove[] => (at > name && flat(layer) ? [{ id: layer.id, before: layers[at + 1]?.id }] : []));
  return moves.length === 0 ? null : { under: layers[name]!.id, moves };
}

/**
 * The light everything on the ground is drawn in, asked once for all of it: a
 * rider who chose Day at ten at night gets a map they can read, not half of each.
 * The sky keeps the real hour.
 */
export function rideHour(look: BasemapLook, tone: SunTone): SunTone {
  return look !== "night" && tone === "night" ? "unknown" : tone;
}

/** Colours mixed by the year's shares: `#rrggbb` in, `#rrggbb` out. */
function mixed(inks: readonly string[], shares: readonly number[]): string {
  const part = (at: number): string => Math.round(inks.reduce((sum, ink, nth) => sum + parseInt(ink.slice(at, at + 2), 16) * shares[nth]!, 0)).toString(16).padStart(2, "0");
  return `#${part(1)}${part(3)}${part(5)}`;
}

interface LandInk { readonly land: string; readonly forest: string; readonly meadow: string; readonly road: string; readonly asphalt: string; readonly gravel: string; readonly shoulder: string }

/** The ground itself, by the hour: fresh by day, warm late, cooler but still a map to read at dusk, and at night dark but never black. */
const LAND: Readonly<Record<"night" | SunTone, LandInk>> = {
  day: { land: "#e9eadd", forest: "#b3cba6", meadow: "#d5dfbe", road: "#c4c2b8", asphalt: "#8d9192", gravel: "#cfb78d", shoulder: "#ece8dc" },
  unknown: { land: "#e9eadd", forest: "#b3cba6", meadow: "#d5dfbe", road: "#c4c2b8", asphalt: "#8d9192", gravel: "#cfb78d", shoulder: "#ece8dc" },
  golden: { land: "#efe3ca", forest: "#b9c598", meadow: "#dcd9ab", road: "#cdbfa8", asphalt: "#96918b", gravel: "#d8b781", shoulder: "#f3e4c8" },
  dusk: { land: "#dcdad4", forest: "#a3bb9d", meadow: "#c6cdb6", road: "#b3b2ae", asphalt: "#83878d", gravel: "#c3ac8a", shoulder: "#e2dfd8" },
  night: { land: "#1d2b31", forest: "#203832", meadow: "#283b36", road: "#626f76", asphalt: "#626f76", gravel: "#8b7a5e", shoulder: "#1d2b31" },
};

const HIGHWAY_EDGE = "#efc27a";

/** The same road colours, for what is painted on the road (`road-detail.ts`). */
export function rideRoadInk(look: BasemapLook, tone: SunTone): Pick<LandInk, "road" | "asphalt" | "gravel" | "shoulder"> {
  return LAND[look === "night" ? "night" : tone];
}

export interface LandPaint { readonly id: string; readonly property: string; readonly value: unknown }

const STREET_NAME = /^(road-label|highway-name-(minor|major)|highway_name_(other|motorway))$/;

/** Keep letters upright on the tilted ground while still following each street.
 * Give the single arrow through the junction priority over repeated chevrons. */
export function rideRoadLayout(layers: readonly HostedStyleLayer[]): readonly LandPaint[] {
  return layers.flatMap(({ id, type }): LandPaint[] => {
    if (type !== "symbol") return [];
    if (id === "ogv-route-arrow") return [{ id, property: "symbol-spacing", value: 210 }];
    if (!STREET_NAME.test(id)) return [];
    return [
      { id, property: "text-max-angle", value: 22 },
      { id, property: "text-pitch-alignment", value: "viewport" },
      { id, property: "text-size", value: ["interpolate", ["linear"], ["zoom"], 12, 12, 15, 14, 17, 16] },
      { id, property: "symbol-spacing", value: 360 },
    ];
  });
}

/** The hosted map's ground, repainted for the ride. Only layers it knows; the rest keep their paint. */
export function rideLandPaint(layers: readonly { readonly id: string; readonly type: string }[], look: BasemapLook, tone: SunTone, leaves: LeafSeason = IN_FULL_LEAF): readonly LandPaint[] {
  const hour = LAND[look === "night" ? "night" : tone];
  const ink = look === "night" ? hour : { ...hour, forest: mixed(["#a08d74", "#b5c796", hour.forest, "#b99a6c"], leaves), meadow: mixed(["#cfc8ac", hour.meadow, hour.meadow, "#d3c9a0"], leaves) };
  const cover = ["match", ["get", "class"], ["wood", "scrub"], ink.forest, ["grass", "park", "pitch", "cemetery", "crop", "agriculture"], ink.meadow, ink.land];
  return layers.flatMap(({ id, type }): LandPaint[] => {
    if (type === "background" && !id.startsWith("ogv-")) return [{ id, property: "background-color", value: ink.land }];
    if (id === "landcover" || id === "landuse") return [{ id, property: "fill-color", value: cover }];
    if (id === "landcover_wood") return [{ id, property: "fill-color", value: ink.forest }];
    // OpenFreeMap's Liberty and Dark styles have different road classes.
    // Keep painted surfaces intact, and keep service tracks at their own width.
    const street = /^(?:road|bridge)_(minor|secondary_tertiary|trunk_primary|motorway)(_casing)?$/.exec(id)
      ?? /^highway_(minor|major|motorway)(_casing|_inner)?$/.exec(id);
    if (type === "line" && street) {
      const extra = street[2] === "_casing" ? 2 : 0;
      const minor = street[1] === "minor";
      const width = minor ? 9 : street[1] === "secondary_tertiary" || street[1] === "major" ? 13 : 17;
      // Dark groups service lanes and tracks into highway_minor. Give only
      // ordinary streets the full width, without asserting a surface.
      const at = (size: number) => id === "highway_minor"
        ? ["match", ["get", "class"], "minor", size, size * 0.45] : size;
      const changes: LandPaint[] = [{ id, property: "line-width", value: [
        "interpolate", ["exponential", 1.5], ["zoom"], 6, 0.5, 12, minor ? 1 : 2 + extra,
        14, at(width / 3 + extra), 16, at(width + extra), 18, at(width * 3 + extra),
      ] }];
      if (minor && extra) changes.push({ id, property: "line-color", value: "#a49e8b" });
      if (id === "highway_minor") changes.push({ id, property: "line-color", value: "#48595e" });
      if (id === "highway_major_inner") changes.push({ id, property: "line-color", value: "#647578" });
      return changes;
    }
    // The photo shows every parking aisle already; drawn white they outshone the road being ridden.
    if (/^(road|bridge)-minor(?!-link)/.test(id)) return [{ id, property: "line-opacity", value: ["match", ["get", "class"], "service", 0, 0.85] }];
    if (/^(road|bridge)-(path|steps|pedestrian)/.test(id) && type === "line") return [{ id, property: "line-opacity", value: 0 }];
    // Asphalt grey between pale shoulders, gravel as gravel. A road whose surface the map does not say is neither.
    const road = look === "night" ? null : /^(?:road|bridge)-(street|street-low|minor-link|secondary-tertiary|primary)(-case)?$/.exec(id);
    if (road !== null) return [{ id, property: "line-color", value: road[2] !== undefined ? ink.shoulder : ["match", ["get", "surface"], "paved", ink.asphalt, "unpaved", ink.gravel, ink.road] }];
    // Close up the night map's dots for an unknown surface turn into a string of beads: here it is a darker grey than pavement.
    if (look === "night" && /^(road|bridge)-secondary-tertiary$/.test(id)) {
      return [
        { id, property: "line-dasharray", value: undefined },
        { id, property: "line-color", value: ["match", ["get", "surface"], "paved", "#7f8c86", "unpaved", "#b8925a", "#59645f"] },
      ];
    }
    // Over a dark photo the main road outshone the line being ridden.
    if (look === "night" && /^(road|bridge)-(primary|minor-link|motorway-trunk|major-link)(-2)?$/.test(id)) return [{ id, property: "line-color", value: ["match", ["get", "surface"], "paved", "#74807b", "unpaved", "#b8925a", "#5f6a65"] }];
    // The amber edge says it is the big road.
    const highway = look === "night" ? null : /^(?:road|bridge)-(?:motorway-trunk|major-link)(?:-2)?(-case)?$/.exec(id);
    if (highway !== null) return [{ id, property: "line-color", value: highway[1] === undefined ? ["match", ["get", "surface"], "paved", ink.asphalt, "unpaved", ink.gravel, ink.road] : HIGHWAY_EDGE }];
    // Over a photo a street's name has to stand out before a shop's.
    if (STREET_NAME.test(id) && type === "symbol") return look === "night"
      ? [{ id, property: "text-color", value: "#eaf2f5" }, { id, property: "text-halo-color", value: "#0d1820" }, { id, property: "text-halo-width", value: 1.8 }]
      : [{ id, property: "text-color", value: "#182b38" }, { id, property: "text-halo-color", value: "#f7f9f8" }, { id, property: "text-halo-width", value: 1.8 }];
    if (/^water(way|-line|-point)-label$/.test(id) && type === "symbol") return look === "night"
      ? [{ id, property: "text-color", value: "#98cadb" }, { id, property: "text-halo-color", value: "#0d1820" }, { id, property: "text-halo-width", value: 1.5 }]
      : [{ id, property: "text-color", value: "#1d4f68" }, { id, property: "text-halo-color", value: "#eef5f7" }, { id, property: "text-halo-width", value: 1.5 }];
    if (id === "contour-line") return [{ id, property: "line-opacity", value: 0.14 }];
    return [];
  });
}

interface ReliefInk { readonly shadow: string; readonly light: string }

/** The sunny and the shaded side of a hill, by the hour the map is lit in. */
const RELIEF: Readonly<Record<"night" | SunTone, ReliefInk>> = {
  day: { shadow: "rgba(40, 58, 66, 0.55)", light: "rgba(255, 253, 244, 0.4)" },
  unknown: { shadow: "rgba(40, 58, 66, 0.55)", light: "rgba(255, 253, 244, 0.4)" },
  golden: { shadow: "rgba(46, 52, 72, 0.6)", light: "rgba(255, 214, 140, 0.6)" },
  dusk: { shadow: "rgba(52, 58, 72, 0.55)", light: "rgba(255, 224, 196, 0.55)" },
  night: { shadow: "rgba(2, 6, 9, 0.56)", light: "rgba(118, 158, 170, 0.34)" },
};

/** Flat, lit from the upper left of the screen: a hill lit from below reads as a hole. Standing hills (`sunAzimuth`) cannot, and take the real sun. */
export function rideReliefLayerSpec(look: BasemapLook, tone: SunTone, sunAzimuth: number | null = null): Readonly<Record<string, unknown>> {
  const ink = RELIEF[look === "night" ? "night" : tone];
  return {
    id: RIDE_RELIEF_LAYER_ID,
    type: "hillshade",
    source: RIDE_RELIEF_SOURCE_ID,
    paint: {
      "hillshade-method": "igor",
      "hillshade-illumination-anchor": sunAzimuth === null ? "viewport" : "map",
      "hillshade-illumination-direction": sunAzimuth === null ? 320 : Math.round(sunAzimuth) % 360,
      "hillshade-exaggeration": sunAzimuth === null ? 0.62 : 0.5,
      "hillshade-shadow-color": ink.shadow,
      "hillshade-highlight-color": ink.light,
    },
  };
}

export const RIDE_PHOTO_ID = "og-ride-photo";

/** Two photo dots to a point: trees, fields and driveways hold their edges on a phone. */
export function ridePhotoSourceSpec(photo: Pick<PhotoSupplier, "tiles" | "credit" | "ride">): Readonly<Record<string, unknown>> {
  return { type: "raster", tiles: [photo.tiles], tileSize: photo.ride.tileSize, maxzoom: photo.ride.maxzoom, attribution: photo.credit };
}

/**
 * The real ground from the air, under the roads and toned to the hour: the photo is
 * always a summer noon, so evening warms and darkens it and night leaves only its
 * shapes. It is laid thinner by night, where a bright field would outshine the line.
 */
const PHOTO: Readonly<Record<"night" | SunTone, Readonly<Record<string, number>>>> = {
  day: { "raster-opacity": 0.92, "raster-saturation": -0.06, "raster-contrast": -0.04, "raster-brightness-min": 0.07, "raster-brightness-max": 0.97 },
  unknown: { "raster-opacity": 0.92, "raster-saturation": -0.06, "raster-contrast": -0.04, "raster-brightness-min": 0.07, "raster-brightness-max": 0.97 },
  golden: { "raster-opacity": 0.84, "raster-saturation": -0.12, "raster-contrast": -0.02, "raster-brightness-min": 0.07, "raster-brightness-max": 0.93, "raster-hue-rotate": -5 },
  dusk: { "raster-opacity": 0.86, "raster-saturation": -0.14, "raster-contrast": -0.02, "raster-brightness-min": 0.07, "raster-brightness-max": 0.86, "raster-hue-rotate": 0 },
  night: { "raster-opacity": 0.72, "raster-saturation": -0.5, "raster-contrast": 0.03, "raster-brightness-min": 0.025, "raster-brightness-max": 0.48, "raster-hue-rotate": 12 },
};

/** Under rain clouds there is no warm light and little colour. After dark the photo is dull already. */
const WET_PHOTO: Readonly<Record<string, number>> = { ...PHOTO.day, "raster-saturation": -0.2, "raster-brightness-min": 0.04, "raster-brightness-max": 0.88 };
/** Day chosen after dark: cool and even, no sun that is not there. */
const AFTER_DARK: Readonly<Record<string, number>> = { "raster-opacity": 0.86, "raster-saturation": -0.32, "raster-contrast": -0.05, "raster-brightness-min": 0.13, "raster-brightness-max": 0.84, "raster-hue-rotate": 3 };
const isLight = (look: BasemapLook, tone: SunTone): boolean => look !== "night" && (tone === "day" || tone === "unknown" || tone === "golden");

export function ridePhotoLayerSpec(look: BasemapLook, tone: SunTone, wetSky = false, leaves: LeafSeason = IN_FULL_LEAF): Readonly<Record<string, unknown>> {
  const light = wetSky && isLight(look, tone) ? WET_PHOTO : look !== "night" && tone === "night" ? AFTER_DARK : PHOTO[look === "night" ? "night" : tone];
  // The photo is a summer's: out of leaf its green goes, and the land under it shows more.
  const faded = look === "night" ? 0 : 0.3 * leaves[0] + 0.14 * leaves[3];
  const paint = { ...light, "raster-saturation": Math.max(-0.6, light["raster-saturation"]! - faded), "raster-opacity": light["raster-opacity"]! - faded / 4, "raster-hue-rotate": (light["raster-hue-rotate"] ?? 0) - 110 * faded, "raster-brightness-min": light["raster-brightness-min"]! + faded / 4 };
  return { id: RIDE_PHOTO_ID, type: "raster", source: RIDE_PHOTO_ID, minzoom: 12, paint: { "raster-fade-duration": 250, ...paint } };
}

const [WATER_ID, STREAM_ID] = ["og-ride-water", "og-ride-stream"];
/** The stream goes under the water: in a wide river its own line would show as a stripe. */
export const RIDE_WATER_LAYER_IDS: readonly string[] = [STREAM_ID, WATER_ID];

/** Rivers and creeks over the photo, where trees hide them: the way a rider knows which valley they are in. */
export function rideWaterLayerSpecs(layers: readonly { readonly type: string; readonly source?: string; readonly "source-layer"?: string }[], look: BasemapLook): readonly Readonly<Record<string, unknown>>[] {
  const from = (type: string, words: string): string | undefined => layers.find((layer) => layer.type === type && layer["source-layer"] === words)?.source;
  const [water, stream] = [from("fill", "water"), from("line", "waterway")];
  const night = look === "night";
  return [
    ...(stream === undefined ? [] : [{
      id: STREAM_ID, type: "line", source: stream, "source-layer": "waterway", minzoom: 12,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": night ? "#2a6079" : "#4288a8", "line-opacity": 0.7, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1, 14, 1.6, 16, 2.6, 18, 4] },
    }]),
    ...(water === undefined ? [] : [{ id: WATER_ID, type: "fill", source: water, "source-layer": "water", paint: { "fill-color": night ? "#17435b" : "#4f93b3", "fill-opacity": night ? 0.85 : 0.66 } }]),
  ];
}

/**
 * The air over raised ground: each ridge paler than the one before it, the last
 * one standing against the sky, the way the Blue Ridge looks from its own road.
 * Evening keeps the hour's colours; night has a pale skyline, so the hills still show.
 * In rain or snow the sky is cloud and the far hills go into it sooner.
 */
export function rideSky(sky: Readonly<Record<string, unknown>>, look: BasemapLook, tone: SunTone, wetSky = false): Readonly<Record<string, unknown>> {
  const cloud = wetSky && isLight(look, tone);
  const noon = look !== "night" && (tone === "day" || tone === "unknown");
  return {
    ...sky,
    ...(noon ? { "sky-color": "#5f9fd0", "horizon-color": "#e6eef2", "fog-color": "#cfdde2" } : {}),
    ...(look === "night" ? { "sky-color": "#0e1a29", "horizon-color": "#4a6078", "fog-color": "#2b3d50" } : {}),
    ...(cloud ? { "sky-color": "#7f8d99", "horizon-color": "#c2cbd1", "fog-color": "#aeb9c0" } : {}),
    "sky-horizon-blend": 0.7,
    "horizon-fog-blend": 0.94,
    "fog-ground-blend": wetSky ? 0.72 : 0.82,
  };
}

/**
 * The light on the standing buildings. Cloud scatters the sun: a weaker light
 * without its gold. Clear, only a touch of the hour's colour: the sunset's full
 * orange turned every white roof brown.
 */
export function rideLight(light: Readonly<Record<string, unknown>>, wetSky: boolean): Readonly<Record<string, unknown>> {
  if (wetSky) return { ...light, color: "#dfe6ec", intensity: Number(light["intensity"] ?? 0.4) * 0.6 };
  const hour = light["color"];
  return typeof hour === "string" && /^#[0-9a-f]{6}$/i.test(hour) ? { ...light, color: mixed([hour, "#ffffff"], [0.3, 0.7]) } : light;
}

/** The road being ridden, bright enough to lead the eye across a dark forest. */
export function rideLinePaint(look: BasemapLook): { readonly line: string; readonly later: string; readonly edge: string } {
  // `later` is the same ride, further on than the next stretch: still purple and full width, never the way on now.
  return look === "night" ? { line: "#cda6f7", later: "#8660c4", edge: "#170b26" } : { line: "#9355ea", later: "#c0a5f2", edge: "#321059" };
}

export const RIDE_NAME_GAP_LAYER_ID = "og-ride-name-gap";
/** The same beside a planned line. */
export const ROUTE_NAME_GAP_LAYER_ID = "og-route-name-gap";

/**
 * Keeps basemap names off the ride line. The line is drawn over road names, which
 * left half letters sticking out from under it; unseen marks along the line claim
 * that space, so a name is either whole beside the line or not there.
 */
export function rideNameGapLayerSpec(source: string, image: string): Readonly<Record<string, unknown>> {
  return {
    id: RIDE_NAME_GAP_LAYER_ID,
    type: "symbol",
    source,
    filter: ["in", ["get", "state"], ["literal", ["selected", "later"]]],
    layout: { "symbol-placement": "line", "symbol-spacing": 22, "icon-image": image, "icon-allow-overlap": true, "icon-ignore-placement": false, "icon-padding": 4 },
    paint: { "icon-opacity": 0 },
  };
}

/** The ride's own line, slimmer than the planner's: the asphalt shows beside it. */
export const RIDE_LINE_WIDTHS = {
  line: ["interpolate", ["linear"], ["zoom"], 12, 6, 14, 7, 15, 9, 16, 12, 17, 15],
  edge: ["interpolate", ["linear"], ["zoom"], 12, 10, 14, 11.5, 15, 13, 16, 16, 17, 19],
} as const;

export const RIDE_SHADOW_LAYER_ID = "ogv-ride-shadow";

/** A soft shadow under the road being ridden, so it sits on the land and stands clear of bright fields. */
export function rideShadowLayerSpec(source: string): Readonly<Record<string, unknown>> {
  return {
    id: RIDE_SHADOW_LAYER_ID,
    type: "line",
    source,
    filter: ["==", ["get", "state"], "selected"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#0d1420",
      "line-width": ["interpolate", ["linear"], ["zoom"], 14, 22, 15, 26, 16, 30, 17, 36],
      "line-blur": 14,
      "line-opacity": 0.36,
    },
  };
}

/** Sheds and houses in timber and brick, taller ones in stone, towers in concrete. */
const BUILDINGS: Readonly<Record<"night" | SunTone, readonly [string, string, string, string]>> = {
  day: ["#b9a591", "#c9bba8", "#bdbab0", "#a5afb4"],
  unknown: ["#b9a591", "#c9bba8", "#bdbab0", "#a5afb4"],
  golden: ["#c4a583", "#d6ba97", "#cdb79a", "#b8aa9a"],
  dusk: ["#a89b92", "#b5aaa0", "#aeaca6", "#9da6ab"],
  night: ["#4a4f55", "#535960", "#515860", "#4e5762"],
};

/** How much of a roof's own colour (`ride-roofs.ts`) this hour leaves. */
const ROOF_LIGHT: Readonly<Record<"night" | SunTone, readonly [number, number, number]>> = {
  day: [255, 252, 246], unknown: [255, 252, 246], golden: [268, 246, 222], dusk: [214, 208, 204], night: [98, 108, 126],
};

/** The same light for the pitched roofs, as shares. */
export function rideRoofLight(look: BasemapLook, tone: SunTone): readonly [number, number, number] {
  const [red, green, blue] = ROOF_LIGHT[look === "night" ? "night" : tone];
  return [red / 255, green / 255, blue / 255];
}

/** Standing buildings over the photo, each under its own roof colour where the photo shows it. Solid: a see-through one is drawn twice. */
export function rideBuildingPaint(look: BasemapLook, tone: SunTone): Readonly<Record<string, unknown>> {
  const hour = look === "night" ? "night" : tone;
  const inks = BUILDINGS[hour];
  const stone = ["interpolate", ["linear"], ["coalesce", ["get", "height"], ["get", "render_height"], 5], 3, inks[0], 8, inks[1], 18, inks[2], 40, inks[3]];
  const own = ["rgb", ...(["r", "g", "b"] as const).map((part, at) => ["min", 255, ["*", ["to-number", ["feature-state", part], 0], ROOF_LIGHT[hour][at]]])];
  return { "fill-extrusion-color": ["case", ["boolean", ["feature-state", "roof"], false], own, stone], "fill-extrusion-opacity": 1, "fill-extrusion-vertical-gradient": false };
}
