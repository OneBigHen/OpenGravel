/**
 * The cartography table (05-MAP-INTERACTION-AND-CARTOGRAPHY §11–§15, §21, §23;
 * 12-DESIGN-SYSTEM-RESPONSIVE-ACCESSIBILITY §9).
 *
 * Every colour here comes from the design tokens in `src/app/globals.css`, read
 * at host-creation time from the document with the token values as documented
 * fallbacks. That is deliberate: the palette has one source of truth, the
 * stylesheet, and a layer can never drift into a colour that is not a token.
 *
 * The layer set is small on purpose (05 §14–§15: a layer catalogue is not a
 * feature). It is exactly what `MapScene` can draw:
 *
 * - routes, with the 05 §11 treatments (selected, alternative, preview, previous,
 *   proposed, and the `travelled` half of a ride in progress) and the selected
 *   one unmistakably heaviest,
 * - points (start, finish, stop, shaping) with a selection halo,
 * - avoid areas as a low-opacity warm fill with a solid selection edge (05 §21),
 * - road spans, split by mode so a `must` span and an `avoid` span never read as
 *   the same constraint,
 * - nearby place dots and listing-map pills (OGV-D-274), below every ride layer,
 * - the sketch corridor as a dashed transient line.
 *
 * Sources are declared here and layered by the host. The empty basemap has no
 * sources at all, which is what makes `empty` deterministic: no tile request, no
 * attribution, and the same pixels on every machine.
 */

import { INFO_SOURCE_ID, infoLayerSpecs } from "./info-layers";
import { alternativeTintMatch } from "@/application/map/route-colors";
import { assetUrl } from "@/application/map/asset-path";
import { ALTERNATIVE_COLORS, OPENING_IMAGE_IDS, PLACE_IMAGE_IDS, ROUTE_LABEL_IMAGE_IDS, ROUTE_TIME_IMAGE_IDS } from "./place-images";

export { ALTERNATIVE_COLORS };
import { PUCK_IMAGE_ID } from "./puck-image";
import { MARKER_IMAGE_IDS, ROUTE_ARROW_IMAGE_ID } from "./marker-images";
import { ROUTE_AFTER_SUNSET_FEATURE_STATE, ROUTE_OFF_ROUTE_FEATURE_STATE, ROUTE_STEEP_FEATURE_STATE, ROUTE_SUNSET_MARKER_FEATURE_STATE, ROUTE_SURFACE_FEATURE_STATE, ROUTE_UNMEASURED_FEATURE_STATE } from "@/application/map/types";

/** The tokens the cartography uses, as literal CSS colour values. */
export interface MapPalette {
  readonly ink: string;
  readonly paper: string;
  readonly canvas: string;
  readonly ember: string;
  readonly emberStrong: string;
  readonly slate: string;
  readonly topoSage: string;
  readonly signalBlue: string;
  readonly goldenHour: string;
  readonly trailBrown: string;
  readonly deepSpruce: string;
  /** A stretch the rider keeps in the ride; always with a dot at each end, never colour alone. */
  readonly kept: string;
  readonly routePlum: string;
  readonly routePlumStrong: string;
  /** Explore's overview lines: the quiet grey of `--og-route-alt`. */
  readonly routeAlt: string;
  /**
   * The selected route's casing: `auto` draws it in the route's own strong
   * tint; a colour (Ride Focus in Day) gives the line a dark edge that holds
   * up in direct sunlight.
   */
  readonly routeCasing: string;
  /** A width multiplier for the route and the rider's mark (Ride Focus in Day). */
  readonly emphasis: string;
}

/** The `globals.css` token values, used when the stylesheet cannot be read. */
export const DEFAULT_MAP_PALETTE: MapPalette = {
  ink: "#161d1c",
  paper: "#fbf9f4",
  canvas: "#f4f0e7",
  ember: "#d65a36",
  emberStrong: "#bf4829",
  slate: "#68716f",
  topoSage: "#9da98f",
  signalBlue: "#397c96",
  goldenHour: "#c99a46",
  trailBrown: "#776353",
  deepSpruce: "#243a35",
  kept: "#8ff0c8",
  routePlum: "#7b4fa0",
  routePlumStrong: "#5e3a7c",
  routeAlt: "#7d8a84",
  routeCasing: "auto",
  emphasis: "1",
};

/** Token name per palette slot, in the order `readMapPalette` reads them. */
const TOKEN_NAMES: Readonly<Record<keyof MapPalette, string>> = {
  ink: "--og-map-ink",
  paper: "--og-map-paper",
  canvas: "--og-map-canvas",
  ember: "--og-map-record",
  emberStrong: "--og-map-record-strong",
  slate: "--og-map-slate",
  topoSage: "--og-map-sage",
  signalBlue: "--og-map-signal",
  goldenHour: "--og-map-gold",
  trailBrown: "--og-map-brown",
  deepSpruce: "--og-map-spruce",
  kept: "--og-map-kept",
  routePlum: "--og-map-route",
  routePlumStrong: "--og-map-route-strong",
  routeAlt: "--og-route-alt",
  routeCasing: "--og-map-route-casing",
  emphasis: "--og-map-emphasis",
};

/**
 * Reads the palette from the live design tokens, falling back per slot.
 *
 * A slot whose token is missing or unreadable keeps the documented literal, so a
 * renderer can never end up with an empty colour (which MapLibre would reject at
 * `addLayer` time, taking the whole layer with it).
 */
export function readMapPalette(root: HTMLElement | null = null): MapPalette {
  const element = root ?? (typeof document === "undefined" ? null : document.documentElement);
  if (element === null) return DEFAULT_MAP_PALETTE;
  const computed = getComputedStyle(element);
  const palette = { ...DEFAULT_MAP_PALETTE } as Record<keyof MapPalette, string>;
  for (const key of Object.keys(TOKEN_NAMES) as (keyof MapPalette)[]) {
    const value = computed.getPropertyValue(TOKEN_NAMES[key]).trim();
    if (value.length > 0) palette[key] = value;
  }
  return palette;
}

/** Source ids. One GeoJSON source per drawable part of the scene. */
export const MAP_SOURCE_IDS = {
  routes: "ogv-routes",
  points: "ogv-points",
  avoidAreas: "ogv-avoid-areas",
  avoidPreview: "ogv-avoid-preview",
  roadSpans: "ogv-road-spans",
  roadSpanPreview: "ogv-road-span-preview",
  sketch: "ogv-sketch",
  sketchDraft: "ogv-sketch-draft",
  changedSpan: "ogv-changed-span",
  riderPosition: "ogv-rider-position",
  places: "ogv-places",
  infoLayers: INFO_SOURCE_ID,
  scrubMarker: "ogv-scrub-marker",
  turn: "ogv-turn",
} as const;

/** Layer ids. Exported because hit-testing and the E2E seam both name them. */
export const MAP_LAYER_IDS = {
  background: "ogv-background",
  basemapRaster: "ogv-basemap-raster",
  nightScrim: "ogv-night-scrim",
  sketchLine: "ogv-sketch-line",
  sketchDraftLine: "ogv-sketch-draft-line",
  avoidFill: "ogv-avoid-fill",
  avoidOutline: "ogv-avoid-outline",
  avoidHandle: "ogv-avoid-handle",
  avoidPreviewFill: "ogv-avoid-preview-fill",
  avoidPreviewOutline: "ogv-avoid-preview-outline",
  roadSpanMust: "ogv-road-span-must",
  roadSpanKept: "ogv-road-span-kept",
  roadSpanEnds: "ogv-road-span-ends",
  roadSpanAvoid: "ogv-road-span-avoid",
  roadSpanPreviewLine: "ogv-road-span-preview-line",
  roadSpanPreviewHandle: "ogv-road-span-preview-handle",
  routePrevious: "ogv-route-previous",
  routeTravelled: "ogv-route-travelled",
  routeLaterCasing: "ogv-route-later-casing",
  routeLater: "ogv-route-later",
  routeAlternativeCasing: "ogv-route-alternative-casing",
  routeAlternative: "ogv-route-alternative",
  routeOverview: "ogv-route-overview",
  routePreview: "ogv-route-preview",
  routeProposed: "ogv-route-proposed",
  routeCasing: "ogv-route-casing",
  routeSelected: "ogv-route-selected",
  routeOffRouteCasing: "ogv-route-off-route-casing",
  routeOffRoute: "ogv-route-off-route",
  routeOffRouteSteep: "ogv-route-off-route-steep",
  routeAfterSunset: "ogv-route-after-sunset",
  routeSurface: "ogv-route-surface",
  routeUnmeasured: "ogv-route-unmeasured",
  routeArrow: "ogv-route-arrow",
  routeLabel: "ogv-route-label",
  routeSunsetMarker: "ogv-route-sunset-marker",
  bendEdge: "ogv-bend-edge",
  bendHairpin: "ogv-bend-hairpin",
  turnGap: "ogv-turn-gap",
  turnEdge: "ogv-turn-edge",
  turnShaft: "ogv-turn-shaft",
  turnHead: "ogv-turn-head",
  turnThroughEdge: "ogv-turn-through-edge",
  turnThrough: "ogv-turn-through",
  changedSpan: "ogv-changed-span",
  pointShaping: "ogv-point-shaping",
  pointStop: "ogv-point-stop",
  pointStart: "ogv-point-start",
  pointFinish: "ogv-point-finish",
  pointSelected: "ogv-point-selected",
  pointPreview: "ogv-point-preview",
  pointPin: "ogv-point-pin",
  avoidSelected: "ogv-avoid-selected",
  roadSpanSelected: "ogv-road-span-selected",
  riderPositionHalo: "ogv-rider-position-halo",
  riderPosition: "ogv-rider-position",
  riderHeading: "ogv-rider-heading",
  placeDot: "ogv-place-dot",
  searchPin: "ogv-search-pin",
  searchLabel: "ogv-search-label",
  placePill: "ogv-place-pill",
  placeSelected: "ogv-place-selected",
  scrubMarker: "ogv-scrub-marker",
} as const;

export interface MapSourceSpec {
  readonly type: "geojson";
  readonly data: unknown;
}

export interface MapLayerSpec {
  readonly id: string;
  readonly type: string;
  readonly source?: string;
  readonly filter?: unknown;
  readonly paint?: Readonly<Record<string, unknown>>;
  readonly layout?: Readonly<Record<string, unknown>>;
  readonly minzoom?: number;
  readonly maxzoom?: number;
}

export interface MapStyleSpec {
  readonly version: 8;
  readonly glyphs?: string;
  readonly sources: Readonly<Record<string, MapSourceSpec | Record<string, unknown>>>;
  readonly layers: readonly MapLayerSpec[];
}

/** The empty basemap: paper and same-origin glyphs, with no tile provider. */
export function emptyBasemapStyle(palette: MapPalette, assetBasePath?: string): MapStyleSpec {
  return {
    version: 8,
    glyphs: assetUrl(assetBasePath, "/basemap-assets/fonts/{fontstack}/{range}.pbf"),
    sources: {},
    layers: [
      {
        id: MAP_LAYER_IDS.background,
        type: "background",
        paint: { "background-color": palette.canvas },
      },
    ],
  };
}

/** The OSM raster fallback: one source, one layer, its own attribution (05 §23). */
export function osmBasemapStyle(palette: MapPalette, tiles: string, attribution: string): MapStyleSpec {
  return {
    version: 8,
    sources: {
      "ogv-basemap": {
        type: "raster",
        tiles: [tiles],
        tileSize: 256,
        attribution,
      },
    },
    layers: [
      {
        id: MAP_LAYER_IDS.background,
        type: "background",
        paint: { "background-color": palette.canvas },
      },
      { id: MAP_LAYER_IDS.basemapRaster, type: "raster", source: "ogv-basemap" },
    ],
  };
}

/**
 * `["==", ["get", key], value]` — the filter shape every layer below uses. The
 * value keeps its JSON type, so a boolean feature property is compared with a
 * boolean literal and never with the string `"true"`.
 */
function equals(key: string, value: string | boolean): unknown {
  return ["==", ["get", key], value];
}

/** Road paint: the same white and dark edge in both looks, like the marking it stands for. */
export const TURN_INK = { fill: "#fffdf8", edge: "#1b1226" } as const;
/** Copper, like nothing else on the map: the outside edge of a tight bend. */
export const BEND_INK = "#e8894a";
export const TURN_HEAD_IMAGE_ID = "ogv-turn-head";

const LINE_LAYOUT = { "line-join": "round", "line-cap": "round" } as const;
const OFF_ROUTE_LAYOUT = { "line-join": "round", "line-cap": "butt" } as const;

/** The palette's width multiplier, clamped to a sane range (1 when unreadable). */
const PUCK_ICON_SIZE = 1.35;

export function emphasisOf(palette: MapPalette): number {
  const value = Number.parseFloat(palette.emphasis);
  return Number.isFinite(value) ? Math.min(2, Math.max(1, value)) : 1;
}

/**
 * Route colours (DESIGN.md §2, §4): the chosen ride is plum, every alternative
 * is one quiet grey, as in the sheet's list of choices. Colour means "the one
 * you will ride", never which slot a candidate came from. Signal Blue is not a
 * route colour: it is reserved for the rider's position.
 */
function selectedRouteColor(palette: MapPalette, strong: boolean): string {
  return strong ? palette.routePlumStrong : palette.routePlum;
}

/**
 * Hike mode's palette: the chosen line is the earthy trail brown with a paper
 * edge instead of the ride plum, so a walked route never reads as a ridden one.
 */
export function hikeRoutePalette(palette: MapPalette): MapPalette {
  return { ...palette, routePlum: palette.trailBrown, routePlumStrong: palette.paper };
}

/**
 * Zooms between which the later part of a ride being ridden goes from one ride
 * with the rest to a thin pale line: seen whole it is the ride, up close it is
 * a road the rider must not mistake for theirs.
 */
const LATER_WHOLE_ZOOM = 13;
const LATER_QUIET_ZOOM = 14;
/** What belongs to the later part disappears up close; the same thing on the road being ridden stays. */
const quietWhenLater = (isLater: unknown, shown: number): unknown => ["interpolate", ["linear"], ["zoom"], LATER_WHOLE_ZOOM, shown, LATER_QUIET_ZOOM, ["case", isLater, 0, shown]];

/** How far the after-sunset stretch goes from the line's colour towards its edge. */
const AFTER_SUNSET_DEPTH = 0.35;

/**
 * The chosen line's casing colour: its own strong tint, unless the surface has
 * overridden the casing (Ride Focus in daylight gives the line a dark edge).
 *
 * One reading, used by the casing layer and by the after-sunset veil that dims it,
 * so the veil can never be a colour the line's edge is not.
 */
function routeCasingColor(palette: MapPalette): string {
  return palette.routeCasing === "auto" ? selectedRouteColor(palette, true) : palette.routeCasing;
}

/**
 * The surface band's colour per measured run (05 §11, 12 §9).
 *
 * The three hues are the route card's own surface strip
 * (`.og-route-card__strip[data-surface]`), so the map and the card name the same
 * surface with the same colour. The last stop is **transparent, not paved**: an
 * unknown run must never acquire a surface colour, and a band feature for an
 * unknown stretch is one the projection never emits in the first place. This is
 * the belt to that braces — if an unknown ever reached the paint, it would draw
 * nothing rather than a lie.
 */
function surfaceBandColor(palette: MapPalette): unknown {
  return [
    "match",
    ["get", "surface"],
    // Paved draws nothing: the line keeps its own bold colour on asphalt, and
    // only dirt and gravel paint over it (owner, 2026-11-12: a sage band inside
    // the line read as "everything is a white line" on satellite).
    "gravel",
    palette.goldenHour,
    "dirt",
    palette.trailBrown,
    "rgba(0,0,0,0)",
  ];
}

/**
 * Route layers, drawn in ascending weight: the ridden part of the ride's answer,
 * the previous route, the alternatives, the preview, the proposal, then the
 * selected line's casing and core, then the surface band and the direction
 * arrows it carries. The selected route is last for the same reason it is
 * heaviest: it must never be overdrawn by something the rider did not choose
 * (05 §11).
 */
export function routeLayers(palette: MapPalette): readonly MapLayerSpec[] {
  const dashed = { "line-dasharray": [2, 2] } as const;
  // A Breadcrumb line is selected too, but it is not a road: it has its own state and layers.
  const offRouteSelected = equals("state", ROUTE_OFF_ROUTE_FEATURE_STATE);
  return [
    {
      // The road just ridden (08 §5): the same answer as the selected line, cut
      // at the matcher's progress point and dimmed so the rider reads "how far I
      // have come" without opening the sheet. Topo Sage rather than the `previous`
      // treatment, which means "the answer a replan replaced": a ridden stretch
      // was not replaced, it was used. No casing, and a flat 5 px against the
      // selected line's 6–13 px by zoom, so the road ahead always reads heaviest.
      // The Day ride map is brighter, and gets the extra opacity (`routeCasing` is
      // the sunlight ride palette's own signal, see `.og-ride .og-map` in the
      // stylesheet); Night keeps the quieter 0.5.
      id: MAP_LAYER_IDS.routeTravelled,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "travelled"),
      layout: LINE_LAYOUT,
      paint: {
        // PF-7: ridden road is flat grey at 55%, the same width as the line ahead.
        "line-color": "#68716f",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 6 * emphasisOf(palette), 14, 7 * emphasisOf(palette), 15, 10, 15.4, 14, 16, 15, 17, 18],
        "line-opacity": 0.55,
      },
    },
    {
      id: MAP_LAYER_IDS.routePrevious,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "previous"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.topoSage,
        "line-width": 4,
        "line-opacity": 0.45,
      },
    },
    {
      id: MAP_LAYER_IDS.routeAlternativeCasing,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "alternative"),
      layout: LINE_LAYOUT,
      paint: {
        // A dark edge, not a paper one: a white edge vanished into satellite
        // roads and made every choice look like the basemap.
        "line-color": palette.deepSpruce,
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 7, 12, 9, 15, 12],
        // Comparing lifts every choice to full strength (PF-8); otherwise quiet.
        "line-opacity": ["case", ["==", ["get", "quiet"], true], 0, ["==", ["get", "compare"], true], 0.9, 0.55],
      },
    },
    {
      id: MAP_LAYER_IDS.routeAlternative,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "alternative"),
      layout: LINE_LAYOUT,
      paint: {
        // Each choice gets its own colour, matched by its label and its row in
        // Compare, so two rides can be told apart at a glance on any basemap.
        "line-color": ["case", ["==", ["get", "quiet"], true], palette.routeAlt, alternativeTintMatch(ALTERNATIVE_COLORS)],
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 12, 5.5, 15, 8],
        "line-opacity": ["case", ["==", ["get", "compare"], true], 1, 0.95],
      },
    },
    {
      // Explore's whole list (`.fable/DESIGN-PICKS.md` §4.1): one thin grey line
      // per route, no casing. A hundred casings merge into a solid blob at state
      // zoom; the thin lines show the network and leave the land readable.
      id: MAP_LAYER_IDS.routeOverview,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "overview"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": ["case", ["==", ["get", "showcase"], true], ["case", ["==", ["get", "tint"], 1], palette.trailBrown, palette.routePlum], palette.routeAlt],
        // Told apart by shape too: gravel is broken, pavement is whole.
        "line-dasharray": ["case", ["all", ["==", ["get", "showcase"], true], ["==", ["get", "tint"], 1]], ["literal", [2.2, 1.6]], ["literal", [1, 0]]],
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 2.5, 9, 3],
        "line-opacity": ["case", ["==", ["get", "showcase"], true],
          ["case", equals("named", true), 1, 0.7], 0.6],
      },
    },
    {
      id: MAP_LAYER_IDS.routePreview,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "preview"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.ember,
        "line-width": 5,
        "line-opacity": 0.9,
        ...dashed,
      },
    },
    {
      id: MAP_LAYER_IDS.routeProposed,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "proposed"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.signalBlue,
        "line-width": 4,
        "line-opacity": 0.9,
        ...dashed,
      },
    },
    {
      // Under the road being ridden, so where a loop crosses itself the way on runs unbroken over it.
      id: MAP_LAYER_IDS.routeLaterCasing,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "later"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": routeCasingColor(palette),
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 11 * emphasisOf(palette), LATER_QUIET_ZOOM, 13 * emphasisOf(palette)],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], LATER_WHOLE_ZOOM, 0.9, LATER_QUIET_ZOOM, 0],
      },
    },
    {
      id: MAP_LAYER_IDS.routeLater,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "later"),
      layout: LINE_LAYOUT,
      paint: {
        // Solid, like the after-sunset stretch: a see-through line shows its joins.
        "line-color": ["interpolate", ["linear"], ["zoom"], LATER_WHOLE_ZOOM, selectedRouteColor(palette, false), LATER_QUIET_ZOOM, ["interpolate", ["linear"], 0.6, 0, selectedRouteColor(palette, false), 1, palette.paper]],
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 6 * emphasisOf(palette), LATER_WHOLE_ZOOM, 6.5 * emphasisOf(palette), LATER_QUIET_ZOOM, 5, 17, 8],
      },
    },
    {
      id: MAP_LAYER_IDS.routeCasing,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "selected"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": routeCasingColor(palette),
        // Street zoom (riding) draws the line bold, like turn-by-turn apps;
        // overview zooms keep the planner's weight.
        // PF-7: at riding zooms the line is glove-sized, 10 / 14 / 18 px at zoom
        // 15 / 16 / 17, and its edge is always the core plus 6 px.
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 11 * emphasisOf(palette), 14, 13 * emphasisOf(palette), 15, 16, 15.4, 20, 16, 21, 17, 24],
        // 0.9 on both looks: Night's plum-black edge (PF-5) lets a hint of the
        // dark map through, so the bright core reads as the line, not the edge.
        "line-opacity": 0.9,
      },
    },
    {
      id: MAP_LAYER_IDS.routeSelected,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", "selected"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": selectedRouteColor(palette, false),
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 6 * emphasisOf(palette), 14, 7 * emphasisOf(palette), 15, 10, 15.4, 14, 16, 15, 17, 18],
      },
    },
    {
      // An off-route (Breadcrumb) path: a paper casing under a dashed trail-brown
      // core, so it reads as a footpath over open ground, never as the green
      // planned road. Steep legs are redrawn over it in the record colour with a
      // tighter dash. Butt caps keep the dashes crisp.
      id: MAP_LAYER_IDS.routeOffRouteCasing,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: offRouteSelected,
      layout: OFF_ROUTE_LAYOUT,
      paint: {
        "line-color": palette.paper,
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 8, 15, 10, 17, 14],
        "line-opacity": 0.92,
      },
    },
    {
      id: MAP_LAYER_IDS.routeOffRoute,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: offRouteSelected,
      layout: OFF_ROUTE_LAYOUT,
      paint: {
        "line-color": palette.trailBrown,
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 4, 15, 5, 17, 8],
        "line-dasharray": [2, 1.4],
      },
    },
    {
      id: MAP_LAYER_IDS.routeOffRouteSteep,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", ROUTE_STEEP_FEATURE_STATE),
      layout: OFF_ROUTE_LAYOUT,
      paint: {
        "line-color": palette.ember,
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 4, 15, 5, 17, 8],
        "line-dasharray": [2, 1.4],
      },
    },
    {
      // Where the light runs out (MAP-EXPERIENCE-NEXT Wave 2, item 8): the stretch
      // of the chosen line ridden after sunset is the line's own colour taken part
      // way to its edge. Solid, not a see-through veil: a veil showed every join
      // where the line overlaps itself and made the ride look broken. It lies
      // under the surface band and the arrows, because gravel and which way to go
      // are not daylight facts.
      id: MAP_LAYER_IDS.routeAfterSunset,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", ROUTE_AFTER_SUNSET_FEATURE_STATE),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": ["interpolate", ["linear"], AFTER_SUNSET_DEPTH, 0, selectedRouteColor(palette, false), 1, routeCasingColor(palette)],
        // Exactly the core's width, so the edge stays the edge.
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 6 * emphasisOf(palette), 14, 7 * emphasisOf(palette), 15, 10, 15.4, 14, 16, 15, 17, 18],
      },
    },
    {
      // Where the surface changes along the chosen line: a band inside the line's
      // own width, one feature per measured run, in the same three hues as the
      // route card's surface strip. Only the selected route carries one — the
      // alternatives are compared by colour and time, not read surface by
      // surface — and an unmeasured stretch draws nothing at all, so the line
      // keeps the route colour there (CLAUDE.md: unknown is never paved).
      id: MAP_LAYER_IDS.routeSurface,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", ROUTE_SURFACE_FEATURE_STATE),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": surfaceBandColor(palette),
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3, 12, 3.5, 15, 4.5, 17, 6.5],
        "line-opacity": quietWhenLater(equals("later", true), 0.95),
      },
    },
    {
      // Nobody measured it: the line is broken up, in the paper's own colour, so it
      // reads as "not known" and never as a surface of its own.
      id: MAP_LAYER_IDS.routeUnmeasured,
      type: "line",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", ROUTE_UNMEASURED_FEATURE_STATE),
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: {
        "line-color": palette.paper,
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3, 12, 3.5, 15, 4.5, 17, 6.5],
        "line-dasharray": [0.7, 1.3],
        "line-opacity": quietWhenLater(equals("later", true), 0.8),
      },
    },
    // Drawn with the line, under every sign on it: hills lay one run of lines at a time over the ground.
    ...turnLayers().slice(0, 4),
    {
      // Which way to go, without opening anything: chevrons laid along the
      // selected line by MapLibre's own line placement, so they follow a bend
      // instead of pointing at a bearing the geometry left behind. The spacing
      // is in screen pixels, so the arrows thin out as the rider zooms in and a
      // 300 km route never becomes a caterpillar of icons.
      id: MAP_LAYER_IDS.routeArrow,
      type: "symbol",
      source: MAP_SOURCE_IDS.routes,
      filter: ["in", ["get", "state"], ["literal", ["selected", "later"]]],
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 12, 180, 14, 120, 17, 72],
        "icon-image": ROUTE_ARROW_IMAGE_ID,
        "icon-size": 1,
        // Line placement lays the image's own left-to-right along the line, and
        // this image points up: a quarter turn makes it point the way you ride.
        "icon-rotate": 90,
        // They give way to the turn's own arrow (`turnGap`), and to nothing they stand on themselves.
        "icon-allow-overlap": false,
        "icon-ignore-placement": true,
        "symbol-sort-key": 0,
      },
      paint: { "icon-opacity": quietWhenLater(equals("state", "later"), 1) },
    },
    {
      // "Fastest · 1 h 57 min" where each choice stands apart from the others,
      // so the rider compares routes on the map instead of in a list beside it.
      id: MAP_LAYER_IDS.routeLabel,
      type: "symbol",
      source: MAP_SOURCE_IDS.routes,
      // Route names are point features of this source; the sunset marker is a point
      // too, and it must never be drawn as a name with a plum pill behind it.
      filter: [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!=", ["get", "state"], ROUTE_SUNSET_MARKER_FEATURE_STATE],
      ],
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Open Sans Bold"],
        "text-size": 12.5,
        "text-anchor": "center",
        "text-max-width": 14,
        "text-allow-overlap": false,
        "text-padding": 4,
        // Far out a few ready-made rides stand well apart; the rest come as the rider zooms in.
        "icon-padding": ["interpolate", ["linear"], ["zoom"],
          7, ["case", ["==", ["get", "showcase"], true], ["literal", [12]], ["literal", [2]]],
          8, ["case", ["==", ["get", "showcase"], true], ["literal", [6]], ["literal", [2]]],
          10, ["literal", [2]]],
        // The chosen ride's tag carries a plum dot, the others a grey one.
        // Where the lines carry no colours of their own, neither do the tags.
        "icon-image": ["case",
          ["==", ["get", "showcase"], true], ["case", ["==", ["get", "tint"], 1], OPENING_IMAGE_IDS.gravel, OPENING_IMAGE_IDS.road],
          ["==", ["get", "quiet"], true], ["case", equals("state", "selected"), ROUTE_TIME_IMAGE_IDS.picked, ROUTE_TIME_IMAGE_IDS.other],
          equals("state", "selected"), ROUTE_LABEL_IMAGE_IDS[0],
          alternativeTintMatch([ROUTE_LABEL_IMAGE_IDS[1], ROUTE_LABEL_IMAGE_IDS[2], ROUTE_LABEL_IMAGE_IDS[3]])],
        "icon-text-fit": "both",
        "icon-text-fit-padding": [3, 8, 3, 8],
        // The chosen route's name wins a collision.
        // The dirt tag gives way to every ride's letter.
        "symbol-sort-key": ["case", equals("state", "selected"), 0, equals("note", true), 2, ["==", ["get", "showcase"], true], ["+", 3, ["get", "rank"]], 1],
      },
      paint: {
        "text-color": ["case", ["all", ["==", ["get", "quiet"], true], equals("state", "selected")], palette.paper, palette.ink],
        // Alternatives' names recede a step, as their lines do.
        "icon-opacity": ["case", equals("showcase", true), 1, equals("state", "selected"), 1, 0.92],
        "text-opacity": ["case", equals("showcase", true), 1, equals("state", "selected"), 1, 0.82],
      },
    },
    {
      // Where the light runs out, on the line: a Golden Hour disc with a Paper
      // ring, small enough not to read as a stop and warm enough to read as the
      // sun. It is an annotation, not an object — never in HIT_LAYER_IDS, so a tap
      // on it is a tap on the route beneath it — and its meaning is carried by the
      // accessible label the surface renders beside the map, since a canvas has no
      // text a screen reader can find.
      id: MAP_LAYER_IDS.routeSunsetMarker,
      type: "circle",
      source: MAP_SOURCE_IDS.routes,
      filter: equals("state", ROUTE_SUNSET_MARKER_FEATURE_STATE),
      paint: {
        "circle-radius": 6.5,
        "circle-color": palette.goldenHour,
        "circle-stroke-color": palette.paper,
        "circle-stroke-width": 2.5,
      },
    },
  ];
}

/** Points: endpoints loudest, stops and shaping anchors quieter (05 §11). */
export function pointLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.pointShaping,
      type: "circle",
      source: MAP_SOURCE_IDS.points,
      filter: equals("kind", "shaping"),
      paint: {
        "circle-radius": ["case", ["==", ["get", "tone"], "trail"], 6, 4],
        "circle-color": ["case", ["==", ["get", "tone"], "trail"], palette.paper, palette.goldenHour],
        "circle-stroke-color": ["case", ["==", ["get", "tone"], "trail"], palette.trailBrown, palette.ink],
        "circle-stroke-width": ["case", ["==", ["get", "tone"], "trail"], 3, 1],
      },
    },
    {
      id: MAP_LAYER_IDS.pointStop,
      type: "circle",
      source: MAP_SOURCE_IDS.points,
      filter: equals("kind", "stop"),
      paint: {
        "circle-radius": 6,
        "circle-color": palette.topoSage,
        "circle-stroke-color": palette.ink,
        "circle-stroke-width": 2,
      },
    },
    {
      id: MAP_LAYER_IDS.pointStart,
      type: "circle",
      source: MAP_SOURCE_IDS.points,
      filter: equals("kind", "start"),
      paint: {
        "circle-radius": 7,
        "circle-color": palette.signalBlue,
        "circle-stroke-color": palette.paper,
        "circle-stroke-width": 3,
      },
    },
    {
      id: MAP_LAYER_IDS.pointFinish,
      type: "circle",
      source: MAP_SOURCE_IDS.points,
      filter: equals("kind", "finish"),
      paint: {
        // 05 §25: the destination is not "the other colour". It is larger with a
        // heavier ring than the start, so the two ends of the ride differ by more
        // than a hue. The shape cue the previous renderer had (a rounded square)
        // is a recorded gap for the accessibility wave (OGV-D-217).
        "circle-radius": 9,
        "circle-color": palette.ink,
        "circle-stroke-color": palette.paper,
        "circle-stroke-width": 4,
      },
    },
    {
      // The pins over the circles (owner review 2026-10-04): a green "go" start,
      // a checkered finish, numbered white stops. The circles stay underneath as
      // the fallback when the images cannot be added.
      id: MAP_LAYER_IDS.pointPin,
      type: "symbol",
      source: MAP_SOURCE_IDS.points,
      filter: ["match", ["get", "kind"], ["start", "finish", "stop"], true, false],
      layout: {
        "icon-image": [
          "match",
          ["get", "kind"],
          "start",
          MARKER_IMAGE_IDS.start,
          "finish",
          MARKER_IMAGE_IDS.finish,
          MARKER_IMAGE_IDS.stop,
        ],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "text-field": ["coalesce", ["get", "order"], ""],
        "text-font": ["Open Sans Bold"],
        "text-size": 13,
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        // The finish draws over the start on a loop, and stops over both.
        "symbol-sort-key": ["match", ["get", "kind"], "start", 0, "finish", 1, 2],
      },
      paint: { "text-color": "#161d1c" },
    },
    {
      id: MAP_LAYER_IDS.pointSelected,
      type: "circle",
      source: MAP_SOURCE_IDS.points,
      filter: equals("selected", true),
      paint: {
        "circle-radius": 21,
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-color": palette.ember,
        "circle-stroke-width": 3,
      },
    },
    {
      // The drag ghost (04 §15): hollow, Ember-ringed and *unfilled*, so it reads
      // as a proposal in flight rather than as a placed object — and it is drawn
      // last, above every authored marker. It is deliberately absent from
      // `HIT_LAYER_IDS`: a proposal is not a selectable object (05 §4).
      id: MAP_LAYER_IDS.pointPreview,
      type: "circle",
      source: MAP_SOURCE_IDS.points,
      filter: equals("kind", "preview"),
      paint: {
        "circle-radius": 16,
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-color": palette.ember,
        "circle-stroke-width": 3,
      },
    },
  ];
}

/** Avoid areas: low-opacity warm fill, with a solid edge when selected (05 §21). */
export function avoidAreaLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.avoidFill,
      type: "fill",
      source: MAP_SOURCE_IDS.avoidAreas,
      paint: { "fill-color": palette.goldenHour, "fill-opacity": 0.22 },
    },
    {
      id: MAP_LAYER_IDS.avoidOutline,
      type: "line",
      source: MAP_SOURCE_IDS.avoidAreas,
      layout: LINE_LAYOUT,
      paint: { "line-color": palette.trailBrown, "line-width": 2 },
    },
    {
      id: MAP_LAYER_IDS.avoidSelected,
      type: "line",
      source: MAP_SOURCE_IDS.avoidAreas,
      filter: equals("selected", true),
      layout: LINE_LAYOUT,
      paint: { "line-color": palette.ember, "line-width": 3 },
    },
    {
      // The vertex handles of the selected area (05 §21 "accessible handles"):
      // Paper-filled with an Ink ring, so each handle reads as a grabbable point
      // on the area's edge at any zoom. Drawn last, and deliberately absent from
      // `HIT_LAYER_IDS` — the workspace resolves a vertex drag against the
      // pointer's own coordinate, so the handle must not steal the tap that
      // selects the area underneath it.
      id: MAP_LAYER_IDS.avoidHandle,
      type: "circle",
      source: MAP_SOURCE_IDS.avoidAreas,
      filter: equals("kind", "handle"),
      paint: {
        "circle-radius": 6,
        "circle-color": palette.paper,
        "circle-stroke-color": palette.ink,
        "circle-stroke-width": 2,
      },
    },
  ];
}

/**
 * The in-flight avoid-area gesture (04 §18, 05 §21).
 *
 * A valid preview is Ember-dashed over a warm wash — the same "not yet authored"
 * language the point ghost uses; an invalid one drops to the muted trail colour
 * so a shape the store would refuse reads as refused *while* the rider is still
 * dragging, not as an error afterwards.
 */
export function avoidPreviewLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.avoidPreviewFill,
      type: "fill",
      source: MAP_SOURCE_IDS.avoidPreview,
      paint: { "fill-color": palette.goldenHour, "fill-opacity": 0.16 },
    },
    {
      id: MAP_LAYER_IDS.avoidPreviewOutline,
      type: "line",
      source: MAP_SOURCE_IDS.avoidPreview,
      layout: LINE_LAYOUT,
      paint: {
        "line-color": [
          "case",
          ["==", ["get", "valid"], true],
          palette.ember,
          palette.trailBrown,
        ],
        "line-width": 2,
        "line-dasharray": [2, 2],
      },
    },
  ];
}

/**
 * Road spans, split by mode. A `must` span is solid and confident, an `avoid`
 * span is dashed: the two are opposite instructions and must never read alike
 * (05 §20).
 */export function roadSpanLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.roadSpanAvoid,
      type: "line",
      source: MAP_SOURCE_IDS.roadSpans,
      filter: equals("mode", "avoid"),
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.trailBrown,
        "line-width": 6,
        "line-opacity": 0.8,
        "line-dasharray": [1, 1.5],
      },
    },
    {
      id: MAP_LAYER_IDS.roadSpanMust,
      type: "line",
      source: MAP_SOURCE_IDS.roadSpans,
      filter: equals("mode", "must"),
      layout: LINE_LAYOUT,
      paint: { "line-color": palette.deepSpruce, "line-width": 6, "line-opacity": 0.9 },
    },
    {
      id: MAP_LAYER_IDS.roadSpanSelected,
      type: "line",
      source: MAP_SOURCE_IDS.roadSpans,
      filter: equals("selected", true),
      layout: LINE_LAYOUT,
      paint: { "line-color": palette.ember, "line-width": 8 },
    },
  ];
}

/**
 * The stretch a rider keeps, drawn inside the ride's own line: the ride's colour
 * stays at both edges, so it is still that ride, with a dot where it starts and ends.
 */
export function keptStretchLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.roadSpanKept,
      type: "line",
      source: MAP_SOURCE_IDS.roadSpans,
      filter: equals("mode", "must"),
      layout: LINE_LAYOUT,
      paint: { "line-color": palette.kept, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3.5, 14, 4.5, 15, 6, 17, 9] },
    },
    {
      id: MAP_LAYER_IDS.roadSpanEnds,
      type: "circle",
      source: MAP_SOURCE_IDS.roadSpans,
      filter: equals("kind", "end"),
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4, 12, 6, 15, 8], "circle-color": palette.kept, "circle-stroke-color": palette.ink, "circle-stroke-width": 2.5 },
    },
  ];
}

/**
 * The in-flight road-span selection (04 §17, 05 §20): Ember-dashed with a Paper
 * handle at each end, so the span reads as *not yet authored* in the same visual
 * language the point ghost and the avoid-area draft use.
 */
export function roadSpanPreviewLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.roadSpanPreviewLine,
      type: "line",
      source: MAP_SOURCE_IDS.roadSpanPreview,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.ember,
        "line-width": 7,
        "line-opacity": 0.85,
        "line-dasharray": [2, 1.5],
      },
    },
    {
      // The two endpoints (04 §17 "span has visible handles/endpoints"). Drawn
      // last and deliberately absent from `HIT_LAYER_IDS`: the workspace resolves
      // a handle grab against the pointer's own coordinate, so a handle must not
      // steal the tap that selects the route underneath it.
      id: MAP_LAYER_IDS.roadSpanPreviewHandle,
      type: "circle",
      source: MAP_SOURCE_IDS.roadSpanPreview,
      filter: equals("kind", "handle"),
      paint: {
        "circle-radius": 7,
        "circle-color": palette.paper,
        "circle-stroke-color": palette.ember,
        "circle-stroke-width": 3,
      },
    },
  ];
}

/** The sketch corridor: transient, dashed, and never mistaken for a route (05 §19). */
export function sketchLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.sketchLine,
      type: "line",
      source: MAP_SOURCE_IDS.sketch,
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.ink,
        "line-width": 5,
        "line-opacity": 0.5,
        "line-dasharray": [1, 1],
      },
    },
  ];
}

/**
 * The in-flight sketch draft: solid, brighter, and above the committed corridor
 * (04 §19, 05 §18).
 *
 * The draft is what the rider's finger is drawing right now, so it reads as the
 * *current* line while a committed sketch stays faint behind it. It is drawn from
 * its own source, so a pointer move re-uploads a few dozen coordinates instead of
 * the authored scene around it.
 */
export function sketchDraftLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.sketchDraftLine,
      type: "line",
      source: MAP_SOURCE_IDS.sketchDraft,
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.emberStrong,
        "line-width": 4,
        "line-opacity": 0.95,
      },
    },
  ];
}

/**
 * The changed-span emphasis (05 §12): a bright dashed thread over the answer the
 * rider is looking at, from its own source.
 *
 * It is drawn **above** the selected route's casing and core — the whole point is
 * that the rider sees *which part* of the line changed after an update, so the
 * emphasis cannot be overdrawn by the route it annotates — and it is dashed and
 * Paper-bright so it reads as an annotation rather than as a sixth route treatment.
 * It is deliberately absent from `HIT_LAYER_IDS`: a tap on the emphasis is a tap on
 * the route beneath it, never a selection of presentation state.
 */
export function changedSpanLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.changedSpan,
      type: "line",
      source: MAP_SOURCE_IDS.changedSpan,
      layout: LINE_LAYOUT,
      paint: {
        "line-color": palette.paper,
        "line-width": 7,
        "line-opacity": 0.95,
        "line-dasharray": [1.5, 1.5],
      },
    },
  ];
}

/** Nearby provider places (OGV-D-274): dots at low zoom and listing-map pills above it. */
export function placeLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.placeDot,
      type: "circle",
      source: MAP_SOURCE_IDS.places,
      paint: {
        // Marigold is the places colour at every zoom; live places are the
        // larger, fully opaque dots (UX rework: ink dots read as map noise).
        "circle-radius": ["case", equals("kind", "search"), ["case", equals("selected", true), 20, 16], ["match", ["get", "tone"], "live", 5, 4]],
        "circle-color": palette.goldenHour,
        // Search pins remain visible and tappable when optional map fonts fail.
        "circle-opacity": ["step", ["zoom"], ["match", ["get", "tone"], "live", 1, "soon", 0.85, 0.6], 11.5, ["case", equals("kind", "search"), 1, 0]],
        "circle-stroke-color": palette.paper,
        "circle-stroke-width": 1.5,
      },
    },
    {
      id: MAP_LAYER_IDS.placePill,
      type: "symbol",
      source: MAP_SOURCE_IDS.places,
      filter: ["all", equals("selected", false), ["!=", ["get", "kind"], "search"]],
      minzoom: 11.5,
      layout: {
        "symbol-sort-key": ["get", "priority"],
        "text-field": ["get", "pill"],
        "text-font": ["Open Sans Bold"],
        "text-size": 12.5,
        "text-variable-anchor-offset": ["center", [0, 0], "bottom", [0, -3.5], "top", [0, 3.5]],
        "text-allow-overlap": false,
        "text-ignore-placement": false,
        "text-padding": 2,
        "icon-image": [
          "match",
          ["get", "tone"],
          "live",
          PLACE_IMAGE_IDS.live,
          "soon",
          PLACE_IMAGE_IDS.soon,
          "quiet",
          PLACE_IMAGE_IDS.quiet,
          PLACE_IMAGE_IDS.quiet,
        ],
        "icon-text-fit": "both",
        "icon-text-fit-padding": [3, 7, 3, 7],
        "icon-padding": 3,
        "icon-allow-overlap": false,
        "icon-ignore-placement": false,
      },
      paint: {
        "text-color": ["match", ["get", "tone"], "quiet", palette.slate, palette.ink],
        // The quiet pill is quieter by its colour and its faded dot, not by
        // thinning the text: 72% of slate on paper fell under 4.5:1 (QA-05).
        "icon-opacity": ["match", ["get", "tone"], "quiet", 0.7, 1],
      },
    },
    {
      id: MAP_LAYER_IDS.placeSelected,
      type: "symbol",
      source: MAP_SOURCE_IDS.places,
      filter: ["all", equals("selected", true), ["!=", ["get", "kind"], "search"]],
      minzoom: 0,
      layout: {
        "symbol-sort-key": ["get", "priority"],
        "text-field": ["get", "pill"],
        "text-font": ["Open Sans Bold"],
        "text-size": 12.5,
        "text-anchor": "center",
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        "text-padding": 2,
        "icon-image": PLACE_IMAGE_IDS.selected,
        "icon-text-fit": "both",
        "icon-text-fit-padding": [3, 7, 3, 7],
        "icon-padding": 3,
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "text-color": palette.paper,
        "icon-opacity": 1,
      },
    },
    {
      id: MAP_LAYER_IDS.searchPin,
      type: "symbol",
      source: MAP_SOURCE_IDS.places,
      filter: equals("kind", "search"),
      layout: {
        "icon-image": ["get", "pinImage"],
        "icon-size": ["case", equals("selected", true), 1.25, 1],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "symbol-sort-key": ["case", equals("selected", true), 1, 0],
      },
    },
    {
      id: MAP_LAYER_IDS.searchLabel,
      type: "symbol",
      source: MAP_SOURCE_IDS.places,
      filter: ["all", equals("kind", "search"), equals("selected", true)],
      layout: {
        "icon-image": ["get", "labelImage"],
        "icon-anchor": "bottom",
        "icon-offset": [0, -26],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
  ];
}

/**
 * Night over the rider's own basemap, for a deployment with no dark style.
 *
 * A background layer paints the whole viewport, so one flat fill darkens every
 * basemap layer beneath it and nothing else: the route, the pins and the labels
 * are drawn above it and keep their colour. It is a *dimmer*, not a claim that
 * the map is the Night contrast cartography, which is why it is one translucent
 * fill and not a palette of its own.
 *
 * Not a CSS `filter` on the canvas: that would dim the route with the map and
 * cost a full-screen composite on exactly the cheap phones a night rider is
 * most likely to be holding.
 */
export function nightScrimLayer(): MapLayerSpec {
  return {
    id: MAP_LAYER_IDS.nightScrim,
    type: "background",
    paint: {
      // The Night contrast land colour, thinned out so the road network and the
      // place names under it stay readable rather than disappearing.
      "background-color": "#07100c",
      "background-opacity": 0.38,
    },
  };
}

/** On the ride's line, under its arrows and everything written on it. */
function withKept(routes: readonly MapLayerSpec[], kept: readonly MapLayerSpec[]): readonly MapLayerSpec[] {
  const at = routes.findIndex(({ id }) => id === MAP_LAYER_IDS.routeArrow);
  return at < 0 ? [...routes, ...kept] : [...routes.slice(0, at), ...kept, ...routes.slice(at)];
}

/** Every non-basemap layer, in draw order. */
export function overlayLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    ...infoLayerSpecs(palette),
    ...placeLayers(palette),
    ...sketchLayers(palette),
    ...sketchDraftLayers(palette),
    ...avoidAreaLayers(palette),
    ...avoidPreviewLayers(palette),
    ...roadSpanLayers(palette),
    ...roadSpanPreviewLayers(palette),
    ...withKept(routeLayers(palette), keptStretchLayers(palette)),
    ...turnLayers().slice(4),
    ...changedSpanLayers(palette),
    ...pointLayers(palette),
    ...riderPositionLayers(palette),
    ...scrubMarkerLayers(palette),
  ];
}

/** The next turn on the road: from where a rider can tell one street from the next. */
const TURN_ZOOM = 14.6;

/**
 * One white arrow through the junction, over the ride line, by day and by night:
 * a road marking, and the only white thing on the line's own road.
 */
export function turnLayers(): readonly MapLayerSpec[] {
  const width = (stops: readonly [number, number, number]): unknown => ["interpolate", ["linear"], ["zoom"], 15, stops[0], 16, stops[1], 17, stops[2]];
  const shaft = equals("id", "turn");
  /** Beside the ride line, on the outside of the bend: past its edge by `gap` points. */
  const beside = (gap: number): unknown => width3((stop) => ["*", ["get", "side"], stop + gap]);
  const width3 = (of: (half: number) => unknown): unknown => ["interpolate", ["linear"], ["zoom"], 15, of(8), 16, of(10.5), 17, of(12)];
  const flat = { "line-join": "round", "line-cap": "butt" } as const;
  const through = (id: string, colour: string, radius: unknown): MapLayerSpec => ({
    id, type: "circle", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: equals("id", "turn-dot"),
    paint: { "circle-color": colour, "circle-radius": radius, "circle-pitch-alignment": "map" },
  });
  return [
    { id: MAP_LAYER_IDS.bendEdge, type: "line", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: equals("id", "bend"), layout: flat,
      paint: { "line-color": BEND_INK, "line-width": width([7, 9, 10]), "line-offset": beside(4.5) } },
    { id: MAP_LAYER_IDS.bendHairpin, type: "line", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: ["all", equals("id", "bend"), equals("hairpin", true)], layout: flat,
      paint: { "line-color": BEND_INK, "line-width": width([4, 5, 6]), "line-offset": beside(14) } },
    { id: MAP_LAYER_IDS.turnEdge, type: "line", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: shaft, layout: LINE_LAYOUT,
      paint: { "line-color": TURN_INK.edge, "line-width": width([9, 13, 16]) } },
    { id: MAP_LAYER_IDS.turnShaft, type: "line", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: shaft, layout: LINE_LAYOUT,
      paint: { "line-color": TURN_INK.fill, "line-width": width([5, 8, 10]) } },
    { id: MAP_LAYER_IDS.turnGap, type: "symbol", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: shaft,
      layout: { "symbol-placement": "line", "symbol-spacing": 14, "icon-image": ROUTE_ARROW_IMAGE_ID, "icon-allow-overlap": true, "icon-ignore-placement": false, "icon-padding": 0 },
      paint: { "icon-opacity": 0 } },
    // The shaft again as dots: a line lies on the ground, so a building downtown hid the
    // way round the corner. Circles stand over buildings, and where the line shows they match it.
    through(MAP_LAYER_IDS.turnThroughEdge, TURN_INK.edge, width([4.5, 6.5, 8])),
    through(MAP_LAYER_IDS.turnThrough, TURN_INK.fill, width([2.5, 4, 5])),
    { id: MAP_LAYER_IDS.turnHead, type: "symbol", source: MAP_SOURCE_IDS.turn, minzoom: TURN_ZOOM, filter: equals("id", "turn-head"),
      layout: {
        "icon-image": TURN_HEAD_IMAGE_ID, "icon-rotate": ["get", "bearing"], "icon-rotation-alignment": "map", "icon-pitch-alignment": "map",
        "icon-size": width([0.62, 0.86, 1.05]), "icon-allow-overlap": true, "icon-ignore-placement": true,
      } },
  ];
}

/**
 * The rider's current position (05 §3, 08 §2, §4, §9; 12 §9).
 *
 * Signal Blue is the location colour and is used for nothing else on the map, so
 * "where am I" is never confused with "the chosen route" (Ember). The mark is
 * drawn **last**, above every route and point layer: the rider's own position must
 * never be hidden under the line they are following.
 *
 * Freshness is drawn, not just labelled: a good fix is a filled Signal Blue disc
 * with a Paper ring, a weak fix is the same mark at reduced opacity (readable, but
 * not asserted), and a stale fix is drawn hollow with a muted outline — the shape
 * says "last known" without relying on colour alone (12 §16).
 *
 * It is deliberately absent from `HIT_LAYER_IDS`: a tap on your own position is a
 * tap on the map, and nothing here is selectable at speed.
 */
export function riderPositionLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.riderPositionHalo,
      type: "circle",
      source: MAP_SOURCE_IDS.riderPosition,
      paint: {
        "circle-radius": ["case", ["has", "heading"], 26 * emphasisOf(palette), 18 * emphasisOf(palette)],
        "circle-color": palette.signalBlue,
        "circle-opacity": ["case", ["has", "unseen"], 0, ["match", ["get", "confidence"], "good", 0.18, 0.08]],
        "circle-pitch-alignment": "map",
      },
    },
    {
      id: MAP_LAYER_IDS.riderPosition,
      type: "circle",
      source: MAP_SOURCE_IDS.riderPosition,
      // With a heading the arrow below is the mark; the dot is for "where, not which way".
      filter: ["!", ["has", "heading"]],
      paint: {
        "circle-radius": 7,
        "circle-color": ["match", ["get", "confidence"], "stale", "rgba(0,0,0,0)", palette.signalBlue],
        "circle-opacity": ["match", ["get", "confidence"], "good", 1, 0.75],
        "circle-stroke-color": ["match", ["get", "confidence"], "stale", palette.signalBlue, palette.paper],
        "circle-stroke-width": 3,
        "circle-stroke-opacity": ["match", ["get", "confidence"], "stale", 0.6, 1],
      },
    },
    {
      // The heading arrow's collision box also keeps text off the location
      // dot when heading is unavailable and the arrow is transparent.
      id: MAP_LAYER_IDS.riderHeading,
      type: "symbol",
      source: MAP_SOURCE_IDS.riderPosition,
      layout: {
        "icon-image": PUCK_IMAGE_ID,
        // PF-7: the arrow and its white ring measure 44 px on screen on both
        // looks (the image is 72 px at ratio 2, the ring is 65 of its 72).
        "icon-size": PUCK_ICON_SIZE,
        "icon-rotate": ["coalesce", ["get", "heading"], 0],
        "icon-rotation-alignment": "map",
        // Upright on the screen, not laid on the tilted ground: a map-aligned
        // icon z-fights with the street names' depth and a road name painted
        // over the puck (PF-7).
        "icon-pitch-alignment": "viewport",
        "icon-allow-overlap": true,
        "icon-ignore-placement": false,
      },
      paint: {
        "icon-opacity": ["case", ["has", "unseen"], 0, ["has", "heading"], ["match", ["get", "confidence"], "good", 1, 0.75], 0],
      },
    },
  ];
}

/**
 * Hit-test priority: the small, on-top targets first, the long lines last, so a
 * point drawn over a route is what the rider selected. Only route-over-route
 * produces the 05 §6 chooser — a point over a route is one meaningful object.
 */
export const HIT_LAYER_IDS: readonly string[] = [
  MAP_LAYER_IDS.pointSelected,
  MAP_LAYER_IDS.pointStart,
  MAP_LAYER_IDS.pointFinish,
  MAP_LAYER_IDS.pointStop,
  MAP_LAYER_IDS.pointShaping,
  MAP_LAYER_IDS.roadSpanSelected,
  MAP_LAYER_IDS.roadSpanMust,
  MAP_LAYER_IDS.roadSpanAvoid,
  MAP_LAYER_IDS.avoidFill,
  MAP_LAYER_IDS.routeLabel,
  MAP_LAYER_IDS.routeCasing,
  MAP_LAYER_IDS.routeSelected,
  MAP_LAYER_IDS.routeAlternative,
  MAP_LAYER_IDS.routeAlternativeCasing,
  MAP_LAYER_IDS.routeOverview,
  MAP_LAYER_IDS.routePreview,
  MAP_LAYER_IDS.routeProposed,
  MAP_LAYER_IDS.routePrevious,
];

/**
 * The elevation-profile scrub marker (UX rework phase 3): a paper disc with an
 * ink ring on the route, drawn last and outside hit-testing — it answers "where
 * is this point of the profile", and a tap on it is a tap on the map.
 */
export function scrubMarkerLayers(palette: MapPalette): readonly MapLayerSpec[] {
  return [
    {
      id: MAP_LAYER_IDS.scrubMarker,
      type: "circle",
      source: MAP_SOURCE_IDS.scrubMarker,
      paint: {
        "circle-radius": 7,
        "circle-color": palette.paper,
        "circle-stroke-color": palette.ink,
        "circle-stroke-width": 3,
      },
    },
  ];
}
