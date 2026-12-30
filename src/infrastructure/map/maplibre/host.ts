/**
 * The MapLibre host (05-MAP-INTERACTION-AND-CARTOGRAPHY §2–§9, §22–§23; VNX-012).
 *
 * MapLibre GL is the bounded basic renderer: OpenStreetMap-family vector or
 * raster tiles under OpenGravel's own GeoJSON layers, no token, no plugin
 * framework, and no claim to Mapbox Standard's premium cartography (which arrives
 * later as a separate adapter behind the same `MapHost` port).
 *
 * Five behaviours are the reason this file is written the way it is:
 *
 * 1. **One instance.** `createMapLibreHost` takes over a container that already
 *    has a host instead of stacking a second WebGL context, and `dispose()` is
 *    idempotent. React's StrictMode double-invokes effects, so "create, dispose,
 *    create" is the normal development path.
 * 2. **A scene change is a sync.** `applyScene` fingerprints the scene and re-sets
 *    only the parts that changed; the map object is never recreated for a route
 *    change, a selection, or a sheet opening (05 §2).
 * 3. **A release has one meaning.** Raw pointer events go through the pure
 *    interaction machine, which decides whether the release is a tap, a committed
 *    gesture, or nothing at all. Only a tap is hit-tested, so a pan drag or a
 *    finished stroke can never also fire a background click (05 §4).
 * 4. **The camera is fitted to what is visible.** `fitBounds` pads with the
 *    workspace's measured insets (05 §9) and never with a fixed reservation, and
 *    a user pan/zoom is reported as `camera-changed` so automatic fit suspends
 *    (05 §8).
 * 5. **The worker is a vendored asset.** MapLibre builds its worker URL from a
 *    dynamic expression, so neither Turbopack nor webpack emits a loadable worker
 *    chunk; one self-contained file is served from `public/vendor/maplibre` and registered
 *    with `setWorkerUrl`. Without it the map renders its background but every
 *    GeoJSON source stays unparsed — a silent, tile-less failure.
 * 6. **Nothing fails silently.** MapLibre reports a worker, style, source or tile
 *    failure through its own `error` event and nowhere else, and the default
 *    reading of a map that draws nothing is "an empty map". So every reported
 *    failure is classified into a bounded token and published as
 *    `data-map-error` (05 §22), in addition to the per-layer `data-layer-error`:
 *    a browser gate fails on it and a bounded notice explains it.
 * 7. **The host heals itself, within a bound.** A load that fails — a style or
 *    worker error before the first frame, a lost WebGL context, or the tile
 *    starvation that follows a `style.load` that never produces data — is
 *    rebuilt exactly once, in a fresh renderer inside a fresh container child
 *    (4.0s). A second failure is `failed`, never another attempt: a self-healing
 *    host that loops is a battery drain with a blank map on top.
 * 8. **A blank map is a state, not an absence.** `data-map-load` (with
 *    `data-map-load-reason`) says `loading` | `ready` | `retrying` | `failed`, so
 *    "no tiles and no error" is unrepresentable: either the map drew, or it is
 *    being rebuilt, or it said why it could not. The rider gets an honest,
 *    actionable surface instead of an unexplained canvas.
 *
 * Escape is deliberately **not** handled here: it is a presentation decision
 * (05 §4), so the workspace clears the armed placement and the map component
 * relays the event into this interaction machine, which drops any in-flight
 * gesture. A host that changed its own local tool would leave the UI's armed
 * placement armed — the behaviour the 4.0 review found.
 */

import { IN_FULL_LEAF, dayOfYear, leafSeason } from "@/application/map/leaf-season";
import { SEASON_CREDIT, SEASON_MAX_ZOOM, SEASON_MIN_ZOOM, type MapSeason } from "@/application/map/seasons";
import { getActivityMode, subscribeActivityMode } from "@/application/map/activity-mode";
import { solarPositionAt, type SolarPosition } from "@/application/map/solar-position";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { FLYOVER_PITCH, FLYOVER_ZOOM, flyoverDurationMs, flyoverFrame, flyoverPath, turnToward } from "@/application/map/flyover";
import { RASTER_OVERLAY_IDS, type MapLayerId, type RasterOverlay } from "@/application/map-layers";
import { INFO_HIT_LAYERS, INFO_LAYER_IDS, TRAFFIC_FLOW_SOURCE_ID, infoFeatureCollection, rasterOverlayId } from "./info-layers";
import {
  LONG_PRESS_MS,
  TAP_MAX_MS,
  gestureControlsPointer,
  initialInteractionState,
  isDrawingTool,
  exceedsTapThreshold,
  reduceInteraction,
  type InteractionEffect,
  type InteractionEvent,
  type InteractionState,
  type PointerPixel,
  type PointerTool,
} from "@/application/map/interaction";
import { assetUrl } from "@/application/map/asset-path";
import { isRoadTileVersion, ownRoadTileUrl } from "@/application/map/road-tiles";
import type { MapLayerDrawStatus, OverlayContext } from "@/application/map/map-host";
import type { MapExtent } from "@/application/map/build-map-scene";
import {
  isDrawableArea,
  isDrawableLine,
  isDrawableRoadSpan,
  isDrawableRoute,
  isDrawableSketch,
} from "@/application/map/drawable";
import type {
  MapCameraState,
  MapErrorKind,
  MapHost,
  MapHostOptions,
  MapLoadStatus,
  MapRenderError,
} from "@/application/map/map-host";
import type { PlaceId } from "@/application/places/types";
import { RADAR_ATTRIBUTION } from "@/application/map-layers/radar";
import { meanWindArrowDirectionDeg } from "@/application/map-layers/wind";
import { layoutOpening } from "./opening-layout";
import { clampInsetsToViewport, type MapInsets } from "@/application/map/insets";
import { MAX_MAP_PITCH, type RideCamera } from "@/application/map/ride-camera";
import { metersPerPixelAt } from "@/application/map/scale";
import { SKETCH_FINGER_PIXELS, SKETCH_POINTER_PIXELS } from "@/domain/sketch/snap";
import {
  isDraggablePointRef,
  type ChangedSpanScene,
  type MapIntent,
  type MapObjectRef,
  type MapScene,
} from "@/application/map/types";
import {
  describeBasemap,
  isPublicMapboxToken,
  mapboxRequestUrl,
  resolvePhotoSupplier,
  OPENFREEMAP_DARK_STYLE_URL,
  OPENFREEMAP_STYLE_URL,
} from "@/infrastructure/map/basemap";
import {
  avoidAreaFeatureCollection,
  avoidPreviewFeatureCollection,
  changedSpanFeatureCollection,
  placesFeatureCollection,
  pointFeatureCollection,
  riderPositionFeatureCollection,
  scrubMarkerFeatureCollection,
  turnFeatureCollection,
  roadSpanFeatureCollection,
  roadSpanPreviewFeatureCollection,
  routeFeatureCollection,
  sketchDraftFeatureCollection,
  sketchFeatureCollection,
} from "@/infrastructure/map/maplibre/geojson";
import { createPlacePillImages, type PlacePillImage } from "@/infrastructure/map/maplibre/place-images";
import { createPuckMarker, type PuckMarker } from "./puck-marker";
import { createPuckImage } from "@/infrastructure/map/maplibre/puck-image";
import { scaleOpacity } from "@/infrastructure/map/maplibre/scale-opacity";
import { type RoadOpacityEntry, basemapRoadChanges, basemapRoadOpacityFactor, rideFocusChanges } from "@/infrastructure/map/maplibre/ride-focus-dim";
import { routeLineAnchorId, routeLineBelowRoads } from "@/infrastructure/map/maplibre/route-anchor";
import { createSearchPinImages, createSelectedPlaceLabel, searchLabelImageId, searchLabelName } from "@/infrastructure/map/maplibre/search-pin-images";
import { createMarkerImages, createRouteArrowImage, createTurnHeadImage, ROUTE_ARROW_IMAGE_ID, type RouteArrowTone } from "@/infrastructure/map/maplibre/marker-images";
import { createWindArrowImages } from "@/infrastructure/map/maplibre/wind-arrow-image";
import { planSceneSync, type SceneFingerprints } from "@/infrastructure/map/maplibre/scene-diff";
import {
  HIT_LAYER_IDS,
  MAP_LAYER_IDS,
  MAP_SOURCE_IDS,
  emptyBasemapStyle,
  hikeRoutePalette,
  nightScrimLayer,
  osmBasemapStyle,
  overlayLayers,
  placeLayers,
  readMapPalette,
  routeLayers as styleRouteLayers,
  type MapStyleSpec,
  type MapLayerSpec,
  TURN_HEAD_IMAGE_ID,
} from "@/infrastructure/map/maplibre/style";
import {
  BUILDING_EXTRUSION_LAYER_ID,
  HILLSHADE_LAYER_ID,
  TERRAIN_EXAGGERATION,
  TERRAIN_SOURCE_ID,
  buildingExtrusionLayerSpec,
  skySpec,
  DEFAULT_LIGHT,
  SUN_LIGHT,
  buildingInsertion,
  thinGround,
  hillshadeBeforeId,
  hillshadeLayerSpec,
  terrainSourceSpec,
  type HostedStyleLayer,
} from "@/infrastructure/map/maplibre/visual-detail";
import type { MapLibreProtocolHost, MapView } from "@/infrastructure/map/offline-basemap";
import { createSignalWatch, type HostedTile } from "@/infrastructure/map/maplibre/signal-watch";
import { linkCheckPath, RIDE_PACK_MAX_ZOOM, RIDE_PACK_MIN_ZOOM } from "@/application/offline/ride-pack";
import { keepAboveGround, missedGround, type GroundedMap, type RestingMap } from "@/infrastructure/map/maplibre/follow-ground";
import {
  RIDE_NAME_GAP_LAYER_ID,
  RIDE_PHOTO_ID,
  RIDE_RELIEF_LAYER_ID,
  RIDE_RELIEF_SOURCE_ID,
  rideBuildingPaint,
  RIDE_LINE_WIDTHS,
  groundInOneRun,
  type GroundMove,
  rideRoofLight,
  rideLandPaint,
  rideRoadLayout,
  type LandPaint,
  rideLight,
  rideLinePaint,
  quietOnRide,
  RIDE_WATER_LAYER_IDS,
  ROUTE_NAME_GAP_LAYER_ID,
  rideNameGapLayerSpec,
  rideWaterLayerSpecs,
  standingAnchor,
  RIDE_SHADOW_LAYER_ID,
  rideShadowLayerSpec,
  ridePhotoLayerSpec,
  ridePhotoSourceSpec,
  rideReliefLayerSpec,
  rideReliefSourceSpec,
  rideSky,
  rideHour,
} from "@/infrastructure/map/maplibre/ride-scenery";
import { ROAD_DETAIL_LAYER_IDS, ROAD_DETAIL_SOURCE_ID, roadDetailImage, roadDetailLayerSpecs, roadDetailSourceSpec } from "@/infrastructure/map/maplibre/road-detail";
import { RIDE_TREES_LAYER_ID, createRideTrees, treeLook, type RideTreesLayer } from "@/infrastructure/map/maplibre/ride-trees-layer";
import { RIDE_ROOFS_LAYER_ID, createRideRoofsLayer, type RideRoofsLayer } from "./ride-roofs-layer";
import { createRideRoofs, type RideRoofs, type RoofMap } from "./ride-roofs";
import { NAMED_LAYER_IDS, NAMED_PLACES_LAYER_ID, NAMED_QUIET_IDS, OWN_PLACES_SOURCE_ID, namedPlaceImages, namedPlacesLayerSpecs, ownPlacesArea, ownPlacesSourceSpec, placeSourceOf, type OwnPlacesArea } from "./named-places";
import { RIDE_WALLS_LAYER_ID, createRideWalls, type RideWallsLayer } from "./ride-walls-layer";
import { RIDE_SHADOWS_LAYER_ID, createRideShadows, type RideShadowsLayer } from "./ride-shadows-layer";
import { releaseTilePhotos } from "./tile-photo-release";
import { declutterTargets, gasOnlyFilter } from "@/infrastructure/map/maplibre/ride-declutter";
import { sunLighting } from "@/infrastructure/map/maplibre/sun-lighting";
import { toDayTerrain } from "@/infrastructure/map/day-terrain-style";
import { NIGHT_CONTRAST_BASE_STYLE_URL, toNightContrast } from "@/infrastructure/map/night-contrast-style";
import { toNightLegible } from "@/infrastructure/map/night-legible-style";

/** The default location of the vendored worker module (see the header). */
export const DEFAULT_WORKER_PATH = "/vendor/maplibre/maplibre-gl-worker.mjs";

/** Starts fetching the map engine before a screen asks for it. A failure is left to the host, which tries again and says so. */
export function fetchMapEngine(): void {
  if (typeof window !== "undefined") void import("maplibre-gl").catch(() => undefined);
}

/** Routes/points never zoom in further than this on an automatic fit. */
const MAX_FIT_ZOOM = 15;

/** Camera animation, unless the rider asked for reduced motion (12 §13). */
const MOST_LANDINGS = 6;
const TIPPED_DEGREES = 4;
const FIT_DURATION_MS = 450;
/**
 * One press of a zoom button, or one tap on the compass, eases this long.
 *
 * Long enough to keep the rider's place on the map across the jump, short
 * enough that the map feels like an instrument rather than a slideshow; zero
 * under reduced motion.
 */
const CONTROL_CAMERA_DURATION_MS = 220;
/**
 * One fix a second, more or less: the arrow and the camera glide from one to the
 * next, on one clock. A glide outlasts the wait for the next fix, so the map never
 * comes to a stop in between (it did, once a second, while a glide took 950 ms).
 */
const GLIDE_STRETCH = 1.2;
const GLIDE_FIRST_MS = 1_200;
const GLIDE_LEAST_MS = 400;
const GLIDE_MOST_MS = 2_400;
/** Farther than this is another place (a tunnel, a phone that slept), not a stretch to glide along. */
const GLIDE_FAR_METERS = 250;
/** Only a column beside the map moves the rider off its middle; the round buttons do not. */
const SIDE_COLUMN_SHARE = 0.3;
/** The longest a ride's opening veil waits for the rider's own spot on the map to be drawn. */
const OPEN_ON_FOLLOW_MAX_MS = 8_000;
/**
 * How far the rider stands above the bottom controls, as a share of the map over
 * them. The card at the top does not count: it grows and shrinks through a ride,
 * and the arrow used to slide with it.
 */
const FOLLOW_RIDER_RISE = 0.18;
/** And this much higher at a junction. */
const TURN_RIDER_RISE = 0.05;
/** The most a slope is made up for, in pixels, and how old a frame may be to learn from. */
const MOST_DRIFT = 110;
const DRIFT_STALE_MS = 6_000;
/** How often a following camera reports its viewport to what loads for it. */
const FOLLOW_VIEWPORT_MS = 8_000;
/** A press that moves this far over a following map is the rider panning. */
const FOLLOW_PAN_PX = 8;

/** Attribute the host publishes so a browser gate can compute a click position. */
export const MAP_EXTENT_ATTRIBUTE = "data-map-extent";

/** The camera generation, bumped on every completed camera move. */
export const MAP_CAMERA_ATTRIBUTE = "data-map-camera";

/**
 * The sun the map is lit by, as `azimuth,altitude,tone` (or `unknown`).
 *
 * Published so a gate can prove the light came from the calculation rather than
 * from a fixed constant, and so a report can say which hour a screenshot shows.
 */
export const MAP_SUN_ATTRIBUTE = "data-map-sun";

/**
 * How often the map re-reads the sun while the rider holds it still.
 *
 * Two minutes is a small fraction of a degree at almost every hour, and a
 * chained timeout costs nothing next to the DEM and tile work already running.
 */
const SUN_REFRESH_MS = 120_000;

/**
 * A pan of this many degrees re-reads the sun.
 *
 * Latitude changes the altitude directly and longitude shifts solar time, so
 * both axes count; half a degree is about 55 km, far short of a ride but far
 * more than the drift the two-minute clock already covers.
 */
const SUN_PAN_DEGREES = 0.5;

/**
 * The map's rotation in whole degrees, clockwise from north.
 *
 * The compass reads this to know that the map is not north-up, and a browser
 * gate reads it without parsing the canvas. It is the renderer's own bearing,
 * not the compass's idea of it: a control that disagreed with the map under the
 * rider's finger would be worse than no control.
 */
export const MAP_BEARING_ATTRIBUTE = "data-bearing";

/** A compact description of what is drawn, for the browser gate's assertions. */
export const MAP_SCENE_ATTRIBUTE = "data-map-scene";

/** The basemap mode actually in use. */
export const MAP_BASEMAP_ATTRIBUTE = "data-basemap";

/**
 * Set when the renderer could not start or reported a failure, as a
 * comma-separated, sorted, de-duplicated list of the machine-readable tokens of
 * `MapErrorKind` (`worker`, `style`, `source`, `tile`, `renderer`, and the
 * start-up reasons `webgl-unavailable` / `renderer-unavailable`). A bounded
 * notice reads this instead of the whole app failing (05 §22), and a browser
 * gate fails on its presence — a worker or style 404 otherwise leaves the map
 * looking merely empty.
 */
export const MAP_ERROR_ATTRIBUTE = "data-map-error";

/**
 * Set when one or more overlay layers could not be added, listing their ids: the
 * layer is unavailable and the map says so, rather than silently drawing less
 * than the scene asked for (05 §22).
 */
export const MAP_LAYER_ERROR_ATTRIBUTE = "data-layer-error";

/**
 * The load health of the current renderer attempt (4.0s), one of `loading`,
 * `ready`, `retrying` or `failed`.
 *
 * `ready` means the style loaded *and* the renderer produced data for it — tiles
 * for a tile basemap, the layer sources for a local one — so a browser gate can
 * wait for the map instead of guessing from pixels, and the workspace can tell a
 * map that is still coming from one that is not coming back. Published from the
 * first moment the host exists, which is what makes "no tiles and no error"
 * impossible to observe.
 */
export const MAP_LOAD_ATTRIBUTE = "data-map-load";

/**
 * Why the load is pending or has failed, as a `MapErrorKind` (`style`, `tile`,
 * `context-lost`, `webgl-unavailable`, …), or absent when nothing is wrong.
 *
 * A separate attribute rather than part of the value: `data-map-load` stays a
 * four-value enum a gate can compare exactly, while the reason is the diagnosable
 * token the notice and the QA script quote.
 */
export const MAP_LOAD_REASON_ATTRIBUTE = "data-map-load-reason";

/**
 * `true` once the renderer has drawn a whole frame of what is in view, tiles
 * included (its first `idle`). `ready` means data is arriving, which can be
 * seconds before the basemap shows (AQ-01, ML-03, PP-02): the surface keeps a
 * visible loading veil up until this says the rider can see a map.
 */
export const MAP_PAINTED_ATTRIBUTE = "data-map-painted";

/**
 * The class of the container child one renderer attempt owns (4.0s).
 *
 * Each attempt builds its own child, so a recovery discards the dead WebGL
 * context (and the DOM it lived in) and can never stack two canvases. A gate can
 * assert exactly one of these exists whatever happened during the load.
 */
export const MAP_ATTEMPT_CLASS = "og-map__attempt";

/**
 * How long a renderer may take to reach `style.load` before its boot is a failure
 * (4.0s).
 *
 * A backstop, not the documented bound: an aborted style fetch is normally
 * reported through MapLibre's own `error` event, and this only exists for a boot
 * that goes silent without reporting anything at all. Generous on purpose — a
 * hosted style over a slow link is a slow load, not a failure.
 */
export const BOOT_WATCHDOG_MS = 15_000;

/** How long the first map may stay silent when the phone has its own for this place. The hosted one comes back when it can. */
export const KEPT_MAP_PATIENCE_MS = 5_000;

/**
 * How long after the first map data the "Loading map…" veil waits for the map
 * to settle before it lifts anyway (OG-26). The map is drawing by then; a tile
 * still on its way must not hide the whole map behind a loading card.
 */
export const PAINT_FALLBACK_MS = 1_500;

/**
 * How long the tiles may starve after `style.load` before the load is a failure
 * (4.0s; 05 §22).
 *
 * Armed when the style loads and cleared by the *first* data the renderer
 * produces, so it counts up to the first tiles and never past them: a slow but
 * working load cannot trip it, and a `style.load` that is never followed by any
 * data cannot hide.
 */
export const TILE_STARVATION_MS = 8_000;

/**
 * Unattended recoveries one load may spend (4.0s): exactly one.
 *
 * The 4.0s bound, as a number: a failed load is rebuilt once, a second failure is
 * reported as `failed` and waits for the rider. A rider-initiated `retry()` is not
 * counted here — it spends its own single attempt.
 */
export const MAX_AUTOMATIC_RETRIES = 1;

/**
 * A map that drew for this long was working: losing it then is a new failure,
 * with its own unattended recovery. On a long ride the phone may take the
 * graphics back more than once, and nobody presses "Retry map" in gloves. One
 * that keeps failing sooner than this still stops and says so.
 */
export const RECOVERED_AFTER_MS = 60_000;

/** Minimal structural views of the MapLibre API this adapter uses. */
interface MapLibreLayerSpec {
  readonly id: string;
}

/** The satellite raster source and layer id (M3, OGV-D-265). */
const SATELLITE_ID = "og-satellite";
/** A season's pictures, over the aerial photo so their gaps show it. */
const SEASON_ID = "og-satellite-season";

/** The animated rain radar's raster source and layer id (map-experience wave 3). */
const RADAR_TILE_SOURCE_ID = "ogv-radar-tiles";

interface MapLibreMap {
  resize?(): void;
  triggerRepaint?(): void;
  loaded?(): boolean;
  getCanvas(): HTMLCanvasElement;
  getCanvasContainer(): HTMLElement;
  getBounds(): { toArray(): readonly (readonly [number, number])[] };
  isMoving?(): boolean;
  stop?(): void;
  getZoom?(): number;
  getPitch?(): number;
  getBearing?(): number;
  getCenter?(): { readonly lng: number; readonly lat: number };
  getMinZoom?(): number;
  getMaxZoom?(): number;
  getContainer(): HTMLElement;
  project(coordinate: readonly [number, number]): { x: number; y: number };
  unproject(point: readonly [number, number]): { lng: number; lat: number };
  addSource(id: string, source: Record<string, unknown>): void;
  getSource(id: string): { setData(data: unknown): void; setTiles?(tiles: readonly string[]): void } | undefined;
  addLayer(layer: unknown, beforeId?: string): void;
  addImage(id: string, image: PlacePillImage["data"], options: PlacePillImage["options"]): void;
  updateImage?(id: string, image: PlacePillImage["data"]): void;
  removeImage?(id: string): void;
  hasImage(id: string): boolean;
  getLayer(id: string): unknown;
  /** Asks for these tiles again. A tile that failed is never asked for twice on its own. */
  refreshTiles?(sourceId: string, tiles: readonly { readonly x: number; readonly y: number; readonly z: number }[]): void;
  getStyle?():
    | {
        readonly glyphs?: string;
        readonly sources?: Readonly<Record<string, unknown>>;
        readonly layers?: readonly HostedStyleLayer[];
      }
    | undefined;
  setLayoutProperty?(layerId: string, name: string, value: unknown): void;
  setFilter?(layerId: string, filter: unknown): void;
  getPaintProperty?(layerId: string, name: string): unknown;
  setPaintProperty?(layerId: string, name: string, value: unknown): void;
  isSourceLoaded?(sourceId: string): boolean;
  getPitch?(): number;
  setTerrain?(terrain: { readonly source: string; readonly exaggeration?: number } | null): void;
  setSky?(sky: Readonly<Record<string, unknown>> | undefined): void;
  setLight?(light: Readonly<Record<string, unknown>>): void;
  easeTo?(options: Readonly<Record<string, unknown>>): void;
  moveLayer(id: string, beforeId?: string): void;
  setStyle?(style: unknown, options?: Record<string, unknown>): void;
  removeLayer(id: string): void;
  removeSource(id: string): void;
  queryRenderedFeatures(
    point:
      | readonly [number, number]
      | { x: number; y: number }
      | readonly [readonly [number, number], readonly [number, number]],
    options?: { layers?: readonly string[] },
  ): readonly {
    readonly layer: { readonly id: string; readonly type?: string };
    readonly sourceLayer?: string;
    readonly geometry?: { readonly type: string; readonly coordinates?: unknown };
    readonly properties?: Record<string, unknown> | null;
  }[];
  fitBounds(
    bounds: readonly [readonly [number, number], readonly [number, number]],
    options?: Record<string, unknown>,
  ): void;
  on(event: string, listener: (payload: unknown) => void): void;
  setMissingStyleImageResolver?(resolver: (id: string) => void): unknown;
  off(event: string, listener: (payload: unknown) => void): void;
  remove(): void;
  isStyleLoaded?(): boolean;
  loaded?(): boolean;
  dragPan?: {
    enable(): void;
    disable(): void;
    /** MapLibre's touch half of drag-pan; enabled alone, two-finger only, while drawing. */
    _touchPan?: TwoFingerCapableTouchPan;
  };
  boxZoom?: { enable(): void; disable(): void };
  doubleClickZoom?: { enable(): void; disable(): void };
}

/** How far from a pin a press still picks it up, in CSS pixels. */
const GRAB_RADIUS_PX = 18;
/** Touch must claim a pin deliberately before it owns the pan stream (05 §4). */
const PIN_HOLD_MS = 300;
const GESTURE_QUIET_MS = 300;
/** How far from the selected route line a press still picks it up. */
const ROUTE_GRAB_RADIUS_PX = 9;
/**
 * How far from another choice's line or tag a tap still picks that ride (PF-8):
 * a glove misses a 5px line by more than its width.
 */
const CHOICE_TAP_RADII_PX = [6, 12, 20] as const;
const CHOICE_TAP_LAYER_IDS: readonly string[] = [
  MAP_LAYER_IDS.routeLabel,
  MAP_LAYER_IDS.routeAlternative,
  MAP_LAYER_IDS.routeAlternativeCasing,
];
const GRAB_POINT_LAYER_IDS: readonly string[] = [
  MAP_LAYER_IDS.pointStart,
  MAP_LAYER_IDS.pointFinish,
  MAP_LAYER_IDS.pointStop,
  MAP_LAYER_IDS.pointShaping,
];

/**
 * The ride's line layers: drawn under the basemap's labels, so a town name or a
 * road number is never cut by the route (the owner's 2026-10-04 iPad review
 * showed "Buck ingham" and "War inster" split by the line).
 */
const ROUTE_LINE_LAYER_IDS: ReadonlySet<string> = new Set([
  MAP_LAYER_IDS.routeTravelled,
  MAP_LAYER_IDS.routeLaterCasing,
  MAP_LAYER_IDS.routeLater,
  MAP_LAYER_IDS.routePrevious,
  MAP_LAYER_IDS.routeAlternativeCasing,
  MAP_LAYER_IDS.routeAlternative,
  MAP_LAYER_IDS.routeOverview,
  MAP_LAYER_IDS.routePreview,
  MAP_LAYER_IDS.routeProposed,
  MAP_LAYER_IDS.routeCasing,
  MAP_LAYER_IDS.routeSelected,
  MAP_LAYER_IDS.routeOffRouteCasing,
  MAP_LAYER_IDS.routeOffRoute,
  MAP_LAYER_IDS.routeOffRouteSteep,
  MAP_LAYER_IDS.routeAfterSunset,
  MAP_LAYER_IDS.routeSurface,
  MAP_LAYER_IDS.routeUnmeasured,
]);

/**
 * The route's two look-only details (05 §11): where the surface changes, and
 * which way the line goes.
 */
const ROUTE_DETAIL_LAYER_IDS: readonly string[] = [
  MAP_LAYER_IDS.routeSurface,
  MAP_LAYER_IDS.routeUnmeasured,
  MAP_LAYER_IDS.routeArrow,
];

/**
 * Whether the surface band and the direction arrows show for a pointer tool.
 *
 * They belong to *looking*, not to editing: while a drawing tool owns the
 * pointer (a point drag, a span selection, a sketch stroke, a polygon edit) the
 * rider is authoring the line, and an annotation drawn along the answer already
 * on screen is noise under the finger. `pan` — the neutral tool — keeps them.
 */
export function routeDetailVisible(tool: PointerTool): boolean {
  return !isDrawingTool(tool);
}

/** The basemap's first label layer (never one of ours), or `undefined`. */
function firstBasemapLabelId(map: MapLibreMap): string | undefined {
  return map.getStyle?.()?.layers?.find((layer) => layer.type === "symbol" && !layer.id.startsWith("ogv-"))?.id;
}

/** Where the ride's lines go: above the basemap's roads, under its labels (PF-1). */
/** Tiles kept per source beyond the ones on screen: enough to look back, or turn round. */
const TILES_KEPT = 24;

function routeLineAnchor(map: MapLibreMap): string | undefined {
  return routeLineAnchorId(map.getStyle?.()?.layers ?? []);
}

/**
 * Where a late basemap-detail layer (satellite, traffic, radar, hillshade,
 * buildings) goes: before `beforeId`, or before our own first layer when that
 * comes earlier, so detail added after the ride is drawn never covers it.
 */
function belowOverlay(map: MapLibreMap, beforeId: string | undefined): string | undefined {
  const layers = map.getStyle?.()?.layers ?? [];
  const ours = layers.findIndex((layer) => layer.id.startsWith("ogv-") && layer.id !== MAP_LAYER_IDS.background && layer.id !== MAP_LAYER_IDS.basemapRaster);
  if (ours < 0) return beforeId;
  const wanted = beforeId === undefined ? -1 : layers.findIndex((layer) => layer.id === beforeId);
  return wanted >= 0 && wanted < ours ? beforeId : layers[ours]?.id;
}

interface MapLibreModule extends MapLibreProtocolHost {
  Map: new (options: Record<string, unknown>) => MapLibreMap;
  setWorkerUrl(url: string): void;
}

/** True when the browser says there is no network at all. */
/** Ours are named `og…`; whatever else the style brought is the map underneath, and so is the plain picture map. */
function isHostedSource(id: string | null | undefined): boolean {
  return id != null && (!id.startsWith("og") || id === "ogv-basemap");
}

function hostedTileOf(payload: unknown): HostedTile | null {
  const event = payload as { sourceId?: string; tile?: { tileID?: { canonical?: { z: number; x: number; y: number } } } } | null | undefined;
  const at = event?.tile?.tileID?.canonical;
  return at === undefined || !isHostedSource(event?.sourceId) ? null : { source: event!.sourceId!, z: at.z, x: at.x, y: at.y };
}

/** Whether a renderer event is about one tile of the hosted map. */
function isHostedTile(payload: unknown): boolean {
  const event = payload as { sourceId?: string; tile?: unknown } | null | undefined;
  return event?.tile !== undefined && isHostedSource(event.sourceId);
}

/** Long enough for a slow answer, short enough that one bar does not count as signal. */
const LINK_ANSWER_MS = 4_000;
/** A style that takes longer than this is not coming. The map does not wait for it that long (`bounded`). */
const STYLE_ANSWER_MS = 20_000;

function deviceOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * The message patterns MapLibre uses when it does not name a source, in the order
 * they are tested. First match wins, and the list is deliberately short: it is a
 * classifier for a notice, not a parser.
 */
const MESSAGE_ERROR_KINDS: readonly (readonly [RegExp, MapErrorKind])[] = [
  [/worker/i, "worker"],
  [/style/i, "style"],
  [/tile/i, "tile"],
  [/source|geojson/i, "source"],
];

/** The `Error` message a payload carries, or `""` when it carries none. */
function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    const message = (error as { readonly message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "";
}

/**
 * What kind of failure a MapLibre `error` payload is (05 §22).
 *
 * MapLibre reports asynchronous failures (a style that never fetched, a tile or
 * source that failed, a worker that could not load) through one `"error"` event,
 * and it is easy to treat the whole event as noise — which is exactly how a
 * 404'd worker stays invisible. This classifies the payload into a bounded,
 * machine-readable kind so the surface can say *what* failed without parsing a
 * message, and so a browser gate can fail on it.
 *
 * The payload order is deliberate: MapLibre names `sourceId` (and `tile` for a
 * tile failure) when it knows them, which is stronger evidence than the message;
 * the message is the fallback, read case-insensitively. Anything else is
 * `renderer` — still surfaced, never swallowed. A payload that carries no error
 * at all is `null`: there is nothing to report.
 */
export function classifyMapError(payload: unknown): MapRenderError | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as {
    readonly error?: unknown;
    readonly sourceId?: unknown;
    readonly tile?: unknown;
  };
  if (record.error === undefined) return null;
  const named = typeof record.sourceId === "string" ? record.sourceId : null;
  if (named !== null) {
    return { kind: record.tile === undefined ? "source" : "tile", detail: named };
  }
  const message = errorMessageOf(record.error);
  const detail = message.length > 0 ? message : null;
  const matched = MESSAGE_ERROR_KINDS.find(([pattern]) => pattern.test(message));
  return { kind: matched?.[1] ?? "renderer", detail };
}

const MAPBOX_REFUSAL_KEY = "ogv.mapbox-refused-until";
const MAPBOX_REFUSAL_MS = 60 * 60 * 1000;

/** Mapbox said no (quota, token, rate): 401, 403 or 429 from its API. */
export function isMapboxRefusal(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const error = (payload as { readonly error?: unknown }).error;
  if (typeof error !== "object" || error === null) return false;
  const { status, url } = error as { readonly status?: unknown; readonly url?: unknown };
  return (
    (status === 401 || status === 403 || status === 429) &&
    typeof url === "string" &&
    url.startsWith("https://api.mapbox.com/")
  );
}

/** True for an hour after Mapbox refused this browser, so reloads stop spending quota on failures. */
function mapboxRecentlyRefused(): boolean {
  try {
    const until = Number(window.localStorage.getItem(MAPBOX_REFUSAL_KEY));
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

function rememberMapboxRefusal(): void {
  try {
    window.localStorage.setItem(MAPBOX_REFUSAL_KEY, String(Date.now() + MAPBOX_REFUSAL_MS));
  } catch {
    // Storage can be blocked; the fallback still holds for this page view.
  }
}

/** Containers the host module has already claimed (05 §2, §26). */
const claimedContainers = new WeakMap<HTMLElement, { dispose(): void }>();

/** Which pointer tools need the map's own drag gestures switched off. */
/** The part of MapLibre's `TouchPanHandler` the drawing tool reconfigures. */
interface TwoFingerCapableTouchPan {
  enable(): void;
  disable(): void;
  _shouldBePrevented?: (touchesCount: number) => boolean;
}

/**
 * OG-03: with the pen armed one finger draws, so the map moved only by pinching
 * and a rider who tried to look around drew strokes that were snapped into new
 * routes. While drawing, two fingers pan the map: MapLibre's own touch pan is
 * enabled on its own, told to ignore a single finger (the rule its cooperative
 * gestures use, without their overlay). The mouse still draws.
 */
function setTwoFingerTouchPan(touchPan: TwoFingerCapableTouchPan | undefined, on: boolean): void {
  if (touchPan === undefined) return;
  if (on) {
    touchPan._shouldBePrevented = (touchesCount: number): boolean => touchesCount < 2;
    touchPan.enable();
  } else {
    // Back to the prototype's rule (one finger pans with the pan tool).
    delete touchPan._shouldBePrevented;
  }
}

function needsNativeGestures(tool: PointerTool): boolean {
  return tool === "pan";
}

/** The GeoJSON a source should carry, given the scene. */
function sourceData(sourceId: string, scene: MapScene): unknown {
  switch (sourceId) {
    case MAP_SOURCE_IDS.routes:
      return routeFeatureCollection(scene);
    case MAP_SOURCE_IDS.points:
      return pointFeatureCollection(scene);
    case MAP_SOURCE_IDS.avoidAreas:
      return avoidAreaFeatureCollection(scene);
    case MAP_SOURCE_IDS.avoidPreview:
      return avoidPreviewFeatureCollection(scene);
    case MAP_SOURCE_IDS.roadSpans:
      return roadSpanFeatureCollection(scene);
    case MAP_SOURCE_IDS.roadSpanPreview:
      return roadSpanPreviewFeatureCollection(scene);
    case MAP_SOURCE_IDS.sketch:
      return sketchFeatureCollection(scene);
    case MAP_SOURCE_IDS.sketchDraft:
      return sketchDraftFeatureCollection(scene);
    case MAP_SOURCE_IDS.changedSpan:
      return changedSpanFeatureCollection(scene);
    case MAP_SOURCE_IDS.riderPosition:
      return riderPositionFeatureCollection(scene);
    case MAP_SOURCE_IDS.scrubMarker:
      return scrubMarkerFeatureCollection(scene);
    case MAP_SOURCE_IDS.turn:
      return turnFeatureCollection(scene);
    case MAP_SOURCE_IDS.places:
      return placesFeatureCollection(scene);
    case MAP_SOURCE_IDS.infoLayers:
      return infoFeatureCollection(scene);
    default:
      return { type: "FeatureCollection", features: [] };
  }
}

/** What only planning draws: empty on every ride. */
const PLANNING_SOURCES: ReadonlySet<string> = new Set([
  MAP_SOURCE_IDS.avoidAreas, MAP_SOURCE_IDS.avoidPreview, MAP_SOURCE_IDS.roadSpans, MAP_SOURCE_IDS.roadSpanPreview,
  MAP_SOURCE_IDS.sketch, MAP_SOURCE_IDS.sketchDraft, MAP_SOURCE_IDS.changedSpan,
]);

/**
 * Hides a planning layer that has nothing to draw. On 3D terrain MapLibre keeps a
 * picture per terrain tile for every run of lines and fills between two label
 * layers, empty or not; these made four of a ride's seven runs.
 */
function hideWhenEmpty(map: MapLibreMap, layers: readonly MapLayerSpec[], sourceId: string, data: unknown): void {
  const visibility = (data as { readonly features: readonly unknown[] }).features.length > 0 ? "visible" : "none";
  for (const { id, source } of layers) {
    if (source === sourceId && map.getLayer(id) !== undefined) map.setLayoutProperty?.(id, "visibility", visibility);
  }
}

const INFO_LABEL_LAYER_IDS: ReadonlySet<string> = new Set([INFO_LAYER_IDS.label, INFO_LAYER_IDS.roadName]);
const PLACE_SYMBOL_LAYERS = [MAP_LAYER_IDS.placePill, MAP_LAYER_IDS.placeSelected] as const;
const PLACE_HIT_LAYERS = [
  MAP_LAYER_IDS.searchLabel,
  MAP_LAYER_IDS.searchPin,
  MAP_LAYER_IDS.placeSelected,
  MAP_LAYER_IDS.placePill,
  MAP_LAYER_IDS.placeDot,
] as const;

/** Base-map tile layers whose points are places to go: OpenMapTiles, Protomaps and Mapbox names. */
const NAMED_SOURCE_LAYERS: ReadonlySet<string> = new Set(["place", "poi", "park", "mountain_peak", "places", "pois", "place_label", "poi_label"]);
/** A state's or a country's name sits on no particular spot. */
const NAMES_AN_AREA: ReadonlySet<string> = new Set(["continent", "country", "state", "province", "region", "county", "ocean"]);

function isPlaceSymbolLayer(id: string): boolean {
  return id === MAP_LAYER_IDS.placePill || id === MAP_LAYER_IDS.placeSelected;
}

/** Selects a bold face declared by the active style, with a common glyph fallback. */
function placeFontStack(map: MapLibreMap): readonly string[] | null {
  const style = map.getStyle?.();
  if (typeof style?.glyphs !== "string" || style.glyphs.trim().length === 0) return null;
  const stacks = (style.layers ?? [])
    .filter((layer) => layer.type === "symbol")
    .map((layer) => layer.layout?.["text-font"])
    .filter((fonts): fonts is readonly string[] =>
      Array.isArray(fonts) && fonts.length > 0 && fonts.every((font) => typeof font === "string"),
    );
  const declaredBold = stacks.find((stack) =>
    stack.some((font) => /bold|semibold|semi-bold|medium/i.test(font)),
  );
  if (declaredBold !== undefined) return declaredBold;
  const derivedBold = stacks
    .map((stack) => stack.map((font) => font.replace(/\bRegular\b/i, "Bold")))
    .find((stack, index) => stack.some((font, fontIndex) => font !== stacks[index]?.[fontIndex]));
  return derivedBold ?? stacks[0] ?? ["Open Sans Bold"];
}

/**
 * Turns hit-test results into one intent (05 §5–§6).
 *
 * The candidate list is de-duplicated by *meaningful object*: several layers can
 * describe one route (its casing and its core), and reporting the same route
 * twice would look like an overlap the rider does not actually have. Only
 * multiple *routes* are an overlap — a point over a route is one object, and the
 * point wins because it is the smaller, on-top target.
 */
export function resolveIntent(
  hits: readonly {
    readonly layer: { readonly id: string };
    readonly properties?: Record<string, unknown> | null;
  }[],
  coordinate: { readonly lon: number; readonly lat: number },
): MapIntent {
  const points: MapObjectRef[] = [];
  const others: MapObjectRef[] = [];
  const routes: MapObjectRef[] = [];
  const seen = new Set<string>();
  let routeOverlap = false;

  for (const hit of hits) {
    const properties = hit.properties ?? {};
    const id = typeof properties["id"] === "string" ? properties["id"] : null;
    if (id === null) continue;
    const layerId = hit.layer.id;
    if (
      layerId === MAP_LAYER_IDS.placeDot ||
      layerId === MAP_LAYER_IDS.placePill ||
      layerId === MAP_LAYER_IDS.placeSelected
    ) continue;
    const ref: MapObjectRef | null =
      layerId === MAP_LAYER_IDS.pointStart || layerId === MAP_LAYER_IDS.pointShaping
        ? { kind: "point", pointId: id as never }
        : layerId === MAP_LAYER_IDS.pointStop
          ? { kind: "stop", stopId: id as never }
          : layerId === MAP_LAYER_IDS.pointFinish
            // 05 §5: the destination is a `point` object, exactly like the
            // start and the shaping anchors — the feature's `selected`
            // property is written from the same ref, so resolving it as a stop
            // made a finish selection that could never match its own feature.
            ? { kind: "point", pointId: id as never }
            : layerId === MAP_LAYER_IDS.pointSelected
              ? null
              : layerId === MAP_LAYER_IDS.avoidFill
                ? { kind: "avoid-area", avoidAreaId: id as never }
                : layerId === MAP_LAYER_IDS.roadSpanMust ||
                    layerId === MAP_LAYER_IDS.roadSpanAvoid ||
                    layerId === MAP_LAYER_IDS.roadSpanSelected
                  ? { kind: "road-span", roadSpanId: id as never }
                  : { kind: "route", routeId: id as never };
    if (ref === null) continue;
    const key = Object.values(ref).join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    if (ref.kind === "route") {
      if (routes.length >= 1) routeOverlap = true;
      routes.push(ref);
    } else if (ref.kind === "point" || ref.kind === "stop") {
      points.push(ref);
    } else {
      others.push(ref);
    }
  }

  const first = points[0] ?? others[0] ?? routes[0];
  if (first === undefined) return { type: "map-click", coordinate };
  if (routeOverlap && points.length === 0 && others.length === 0) {
    return { type: "overlap-click", candidates: routes, coordinate };
  }
  return { type: "object-click", ref: first, coordinate };
}

/** An empty collection: what an expired emphasis leaves in its source (05 §12). */
const EMPTY_FEATURES = { type: "FeatureCollection", features: [] } as const;

/**
 * The bookkeeping one renderer attempt owns.
 *
 * An *attempt* is one constructed MapLibre map in its own container child. The
 * facade below outlives it: the interaction machine, the newest scene, the camera
 * request and the published attributes all belong to the surface, which is what
 * lets a recovery replace a dead WebGL context without replacing the map the
 * rider and the browser gate are looking at.
 */
interface HostAttempt {
  readonly map: MapLibreMap;
  /** The fresh container child this attempt owns; removed with the attempt. */
  readonly mount: HTMLElement;
  /**
   * True once the style exists and our own sources and layers are in — from then
   * on a scene syncs directly instead of being held (see `applyScene`).
   */
  styleReady: boolean;
  /** True when the latest camera transition has emitted `moveend`. */
  viewportSettled: boolean;
  /** Per-attempt: a replacement renderer starts with no sources or layers. */
  fingerprints: SceneFingerprints | null;
  /** Whether this attempt opened on the camera the previous one was showing. */
  readonly openedWhereItWas: boolean;
  /** The bounded boot/starvation watchdog for this attempt, or `null`. */
  watchdog: ReturnType<typeof setTimeout> | null;
  /** Lifts the "Loading map…" veil once data has flowed for a while (OG-26). */
  paintFallback: ReturnType<typeof setTimeout> | null;
}

/**
 * Why a renderer that could not be constructed is a device problem or a load one.
 *
 * A missing WebGL2 context is a capability, and every retry would fail the same
 * way; anything else the constructor throws is treated as transient (driver
 * pressure, a lost GPU process), because that is recoverable with a fresh
 * context — which is exactly what the bounded retry does.
 */
function startupFailureReason(error: unknown): MapErrorKind {
  return error instanceof Error && /webgl2/i.test(error.message)
    ? "webgl-unavailable"
    : "renderer-unavailable";
}

/**
 * Creates the one MapLibre map for `container`, and keeps it drawing (4.0s).
 *
 * The `maplibre-gl` module is imported dynamically: it is a large, browser-only
 * dependency, and the planner's first paint must not wait for it.
 *
 * Two things here are about *staying* up rather than starting up:
 *
 * - **Health is published, not inferred.** The load is tracked as
 *   `data-map-load`, and the map is `ready` only when the style exists *and* the
 *   renderer has produced data for it. A map that draws nothing therefore has a
 *   state that says so — the silent blank the 4.0s evidence caught had a map
 *   element, a basemap attribute and no traffic at all.
 * - **Recovery is bounded and honest.** A failed load is rebuilt exactly once,
 *   into a fresh renderer and a fresh container child, and a second failure is
 *   reported as `failed` instead of being retried in a loop. The rider gets one
 *   more attempt on demand (`retry()`), which always spends exactly one.
 */
export async function createMapLibreHost(
  container: HTMLElement,
  options: MapHostOptions,
): Promise<MapHost> {
  const claimed = claimedContainers.get(container);
  if (claimed !== undefined) claimed.dispose();

  const listeners = new Set<(intent: MapIntent) => void>();
  /** Subscribers to the settled camera extent (OGV-D-274). */
  const viewportListeners = new Set<(extent: MapExtent) => void>();
  /** Subscribers to the camera's bearing and zoom (the compass and zoom buttons). */
  const cameraListeners = new Set<(camera: MapCameraState) => void>();
  /** Subscribers to renderer failures (the UI notice, and a test). */
  const errorListeners = new Set<(error: MapRenderError) => void>();
  /** Subscribers to load health (the workspace's honest failure surface). */
  const statusListeners = new Set<(status: MapLoadStatus) => void>();
  /**
   * Every failure kind reported for the attempt in flight.
   *
   * Kinds accumulate while an attempt is up (a style that failed and a source
   * that failed are two different facts, and a listener is told about each kind
   * once, because a renderer that retries a failing tile must not re-render the
   * notice on every frame). They are cleared when the map reaches `ready`: the
   * attribute describes the map as it *is*, so a map that recovered does not keep
   * claiming to be broken.
   */
  const errorKinds = new Set<MapErrorKind>();
  let interaction: InteractionState = initialInteractionState("pan", 0);
  /**
   * The newest scene, kept outside the attempts.
   *
   * A renderer that resolves later — and, more importantly, the replacement built
   * after a failure — is handed this, so a recovery comes back to the ride the
   * rider had instead of an empty map.
   */
  let latestScene: MapScene | null = null;
  /** The newest camera request, replayed on a replacement (05 §8–§9). */
  let latestFit: { readonly extent: MapExtent; readonly insets: MapInsets } | null = null;
  /** The newest heading-up ride camera; set, it wins over `latestFit` (DV-10). */
  let latestFollow: { readonly camera: RideCamera; readonly insets: MapInsets } | null = null;
  /** The insets as last measured, before they were clamped to the size the map had then. */
  let measuredInsets: MapInsets | null = null;
  /** The rider moved the map since the last fit: turning the phone keeps their view. */
  let riderHasCamera = false;
  /** The follow camera tilted and turned the map; the next overview lays it flat. */
  let followTilted = false;
  /** The camera the previous attempt was showing, so a recovery does not jump. */
  let restoredCamera: readonly [readonly [number, number], readonly [number, number]] | null =
    null;
  let attributionOffset = 0;
  let disposed = false;
  let cameraGeneration = 0;
  /**
   * The changed-span emphasis's own deadline (05 §12), or `null`.
   *
   * Host-scoped rather than per-attempt: the emphasis belongs to the scene, and a
   * replaced renderer is handed the newest scene (with a fresh fingerprint table),
   * so the interval is the surface's fact and not the renderer's.
   */
  let changedSpanExpiry: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every re-arm, so a superseded deadline cannot retract a newer one. */
  let changedSpanToken = 0;
  /**
   * True while the current gesture holds a tool the renderer scoped itself:
   * a press on a point with the neutral tool becomes a one-gesture `point-drag`
   * (see `onPointerDown`). It is always cleared on release or cancellation.
   */
  let gestureScoped = false;
  let pressedRef: MapObjectRef | null = null;
  let pendingPin: MapObjectRef | null = null;
  let multiPointer = false;
  let quietUntil = 0;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  function clearHold(): void {
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = null;
    pendingPin = null;
  }
  /** The published load health; `loading` until an attempt says otherwise. */
  let status: MapLoadStatus = { state: "loading", reason: null };
  /** Unattended recoveries per load (4.0s). */
  let automaticRetries = 0;
  /** When the attempt on screen first drew, for {@link RECOVERED_AFTER_MS}. */
  let painted: { readonly by: HostAttempt; readonly at: number } | null = null;
  /** The sources of the map underneath that have sent a tile to this renderer. */
  let baseSeen: { readonly by: HostAttempt; readonly ids: Set<string> } | null = null;
  let lostInBackground: HostAttempt | null = null;
  /** The veil is waiting for the first follow frame ({@link MapHostOptions.openOnFollow}). */
  let openingOnFollow = options.openOnFollow === true;
  const openingTimer = openingOnFollow ? setTimeout(() => showOpeningMap(), OPEN_ON_FOLLOW_MAX_MS) : null;
  /** The renderer attempt currently mounted, or `null` while booting or failed. */
  let attempt: HostAttempt | null = null;
  /** The imported renderer module; `null` until — or unless — it arrives. */
  let renderer: MapLibreModule | null = null;
  /** True while the renderer module is being fetched. */
  let booting = false;
  /** Screens' own layers (`attachOverlay`): each setup and the cleanup of its last run. */
  const overlays = new Map<(context: OverlayContext) => (() => void) | void, (() => void) | null>();
  function runOverlay(setup: (context: OverlayContext) => (() => void) | void, current: HostAttempt): void {
    try { overlays.get(setup)?.(); } catch { /* the old style is gone with its sources */ }
    let cleanup: (() => void) | null = null;
    try {
      const result = setup({
        map: current.map as unknown as OverlayContext["map"],
        colours: { route: palette.routePlum, routeStrong: palette.routePlumStrong, paper: palette.paper, ink: palette.ink },
      });
      cleanup = typeof result === "function" ? result : null;
    } catch {
      recordError({ kind: "source", detail: "overlay" });
    }
    overlays.set(setup, cleanup);
  }
  function runOverlays(current: HostAttempt): void {
    for (const setup of [...overlays.keys()]) runOverlay(setup, current);
  }

  let palette = readMapPalette(container);
  /**
   * The image set that carries theme colours (the place pills' paper fill, the
   * rider's arrow, the wind bands). It is rebuilt whenever the palette changes,
   * because a Day/Night switch repaints the *text* from the new palette while a
   * stale pill image would keep the old theme's fill — which is how a day map
   * showed black event boxes with dark text on them (QA-05).
   */
  let placePillImages = createPlacePillImages(palette);
  let puckImage = createPuckImage(palette);
  const markerImages = [...createMarkerImages(), ...createSearchPinImages()];
  /** One arrow image per wind strength band (map-experience wave 3, item 13). */
  let windArrowImages = createWindArrowImages(palette);
  const searchLabelImages = new WeakMap<MapLibreMap, Set<string>>();
  /**
   * Which tone the route arrow image in the current renderer was drawn in.
   *
   * A style reset drops every image, and Night contrast is a different style, so
   * the arrow is re-drawn per style load — in the tone the basemap behind it
   * needs. Tracking the tone is what keeps a switch to Night from leaving a dark
   * arrow on a dark map.
   */
  let arrowToneDrawn: RouteArrowTone | null = null;
  /**
   * The basemap in use. It starts as the requested one and drops from `mapbox` to
   * `openfreemap` for good if Mapbox refuses us (free-tier quota spent, token
   * revoked): a deployment without a payment method on Mapbox goes dark at its
   * cap, and the rider should keep a map.
   */
  /** `NEXT_PUBLIC_OGV_ROAD_TILES` names our road build; unset, every road tile is the supplier's. */
  const roadBuild = process.env.NEXT_PUBLIC_OGV_ROAD_TILES?.trim() ?? "";
  const ownRoadTiles = isRoadTileVersion(roadBuild)
    ? `${window.location.origin}${assetUrl(options.assetBasePath, `/api/map-tiles/roads/${roadBuild}`)}`
    : null;
  let activeBasemap = options.basemap;
  const spec = describeBasemap(options.basemap);
  /**
   * The style the renderer loads.
   *
   * `openfreemap` hands MapLibre the hosted Liberty style *URL*, so the basemap is
   * real cartography with its own attribution on the sources. `osm` builds a small
   * raster style locally. `empty` is our own background plus our layers, which is
   * what makes a test deterministic — and, being the explicit fallback, what a
   * deployment that asks for nothing never silently gets.
   */
  // Mapbox needs its public token; without one the mode falls back to the
  // token-free style rather than a canvas that never loads (OGV-D-265).
  let mapboxToken =
    options.basemap === "mapbox" && isPublicMapboxToken(options.mapboxToken) && !mapboxRecentlyRefused()
      ? options.mapboxToken.trim()
      : null;
  // The photo is chosen apart from the road map. Choosing another road map must
  // not keep a Mapbox bill running unseen, so there Mapbox photos need naming.
  const photoToken = options.mapboxToken ?? (process.env.NEXT_PUBLIC_OGV_PHOTO?.trim().toLowerCase() === "mapbox" ? process.env.NEXT_PUBLIC_MAPBOX_TOKEN : undefined);
  let photo = resolvePhotoSupplier(process.env.NEXT_PUBLIC_OGV_PHOTO, mapboxRecentlyRefused() ? null : photoToken, process.env.NEXT_PUBLIC_OGV_PHOTO_TILES);
  /** Only over a real hosted map: the test and picture-tile maps ask nobody for anything. */
  const photoSupplier = () => (activeBasemap === "mapbox" || activeBasemap === "openfreemap" ? photo : null);
  let satelliteVisible = false;
  let satelliteSeason: MapSeason | null = null;
  let seasonDrawn: MapSeason | null = null;
  let terrainOn = false;
  /** `NEXT_PUBLIC_OGV_ROAD_DETAIL` names our road detail build; unset, the ride paints no lanes. */
  const detailBuild = process.env.NEXT_PUBLIC_OGV_ROAD_DETAIL?.trim() ?? "";
  let detailImagesOn: MapLibreMap | null = null;
  /**
   * The detail layers' pictures are drawn when the map first asks for one. It
   * must be the map's resolver, which it waits for: a picture added from the
   * "image missing" event comes too late for the square that asked.
   */
  function drawDetailImages(map: MapLibreMap): void {
    if (detailImagesOn === map) return;
    detailImagesOn = map;
    map.setMissingStyleImageResolver?.((id) => {
      if (map.hasImage(id)) return;
      const image = roadDetailImage(id);
      if (image !== null) map.addImage(id, image as unknown as PlacePillImage["data"], { pixelRatio: image.pixelRatio } as PlacePillImage["options"]);
    });
  }
  /** What the ride's land was last drawn as (`applyRideScenery`). */
  let sceneryApplied: { readonly map: MapLibreMap; readonly key: string } | null = null;
  /** Stops a flyover in progress (a new one, or the map going away). */
  let stopFlyover: (() => void) | null = null;
  let terrainPitchBefore: number | null = null;
  const terrainApplied = new WeakMap<MapLibreMap, boolean>();
  const layerStatusListeners = new Set<(status: MapLayerDrawStatus) => void>();
  const layerStates = new Map<MapLayerDrawStatus["layerId"], MapLayerDrawStatus["state"]>();
  /**
   * The sun the current renderer was last lit by, so a scene sync that changes
   * nothing about the light does not touch the style again.
   */
  let sunApplied: { readonly map: MapLibreMap; readonly key: string } | null = null;
  /** The chained clock that re-reads the sun, or `null`. */
  let sunClock: ReturnType<typeof setTimeout> | null = null;
  /** The centre the light was computed for, for the pan trigger. */
  let sunCentre: { readonly lat: number; readonly lon: number } | null = null;
  let terrainFailed = false;
  let terrainHasContent = false;
  let terrainRequested = false;
  let terrainTimer: ReturnType<typeof setTimeout> | null = null;
  function reportLayer(layerId: MapLayerDrawStatus["layerId"], state: MapLayerDrawStatus["state"]): void {
    if (layerStates.get(layerId) === state) return;
    layerStates.set(layerId, state);
    for (const listener of layerStatusListeners) listener({ layerId, state });
  }
  function reportTerrain(state: MapLayerDrawStatus["state"]): void {
    if (state === "unavailable") terrainFailed = true;
    if (terrainFailed) state = "unavailable";
    if (terrainOn) reportLayer("terrain-3d", state);
    if (latestScene?.infoLayers?.visible.includes("hillshade")) reportLayer("hillshade", state);
    if (state !== "loading" && terrainTimer !== null) { clearTimeout(terrainTimer); terrainTimer = null; }
    if (state === "loading" && terrainTimer === null) terrainTimer = setTimeout(() => {
      terrainTimer = null;
      // Slow is not failed: a DEM that finished loading is ready.
      const map = attempt?.map;
      reportTerrain(map?.getSource(TERRAIN_SOURCE_ID) !== undefined && map?.isSourceLoaded?.(TERRAIN_SOURCE_ID) === true ? "ready" : "unavailable");
    }, 15_000);
  }
  const emptyStyle = emptyBasemapStyle(palette, options.assetBasePath);
  let style: string | MapStyleSpec =
    options.basemap === "mapbox"
      ? mapboxToken !== null && spec.styleUrl !== null
        ? spec.styleUrl
        : OPENFREEMAP_STYLE_URL
      : options.basemap === "openfreemap" && spec.styleUrl !== null
      ? spec.styleUrl
      : options.basemap === "osm" && spec.rasterTiles !== null && spec.attribution !== null
        ? osmBasemapStyle(palette, spec.rasterTiles, spec.attribution)
        : emptyStyle;

  if (options.basemap === "mapbox" && mapboxToken === null) activeBasemap = "openfreemap";
  container.setAttribute(MAP_BASEMAP_ATTRIBUTE, activeBasemap);
  /** The configured basemap, kept so Night contrast can switch back to it. */
  let configuredStyle = style;
  /**
   * A whole dark style exists for Night: Night terrain repainted from Outdoors
   * with the public token, otherwise OpenFreeMap's own dark style
   * (DESIGN.md §3).
   */
  const nightAvailable = (): boolean => mapboxToken !== null || activeBasemap === "openfreemap";
  let basemapLook: "map" | "night" = options.basemapLook === "night" ? "night" : "map";
  /** The repainted Night terrain style, fetched once per host. */
  let nightStyle: Promise<MapStyleSpec | null> | null = null;
  /** The style document Night terrain resolved to, so "is it drawn?" is a fact. */
  let nightStyleSpec: MapStyleSpec | null = null;
  function loadNightStyle(): Promise<MapStyleSpec | null> {
    if (!nightAvailable()) return Promise.resolve(null);
    const token = mapboxToken;
    if (nightStyle !== null) return nightStyle;
    const asked = (token !== null
      ? fetch(mapboxRequestUrl(NIGHT_CONTRAST_BASE_STYLE_URL, token)).then(async (response) =>
          response.ok ? (toNightContrast(await response.json()) as MapStyleSpec) : null)
      : fetch(OPENFREEMAP_DARK_STYLE_URL).then(async (response) =>
          response.ok ? (toNightLegible(await response.json()) as MapStyleSpec) : null))
      .then((spec) => {
        nightStyleSpec = spec;
        return spec;
      })
      .catch(() => null)
      .then((spec) => {
        // It may only have been no signal: a later look asks again.
        if (spec === null && nightStyle === asked) nightStyle = null;
        return spec;
      });
    nightStyle = asked;
    return asked;
  }
  /** The repainted Day terrain style, fetched once per supplier; `null` leaves the supplier's own day map. */
  let dayStyle: { readonly from: string; readonly spec: Promise<MapStyleSpec | null> } | null = null;
  function loadDayStyle(): Promise<MapStyleSpec | null> {
    if (options.dayTerrain !== true || typeof configuredStyle !== "string") return Promise.resolve(null);
    const from = configuredStyle;
    if (dayStyle?.from !== from) {
      const asked = {
        from,
        spec: fetchStyle(from).then((spec) => {
          if (spec === null && dayStyle === asked) dayStyle = null;
          return spec === null ? null : (toDayTerrain(spec as never) as unknown as MapStyleSpec);
        }),
      };
      dayStyle = asked;
    }
    return dayStyle.spec;
  }
  /** A style (or a source's own description) as its supplier sends it, or `null`. */
  function fetchStyle(url: string, how: { readonly cache?: RequestCache } = {}): Promise<MapStyleSpec | null> {
    return fetch(mapboxToken === null ? url : mapboxRequestUrl(url, mapboxToken), { ...how, signal: AbortSignal.timeout(STYLE_ANSWER_MS) })
      .then(async (response) => (response.ok ? ((await response.json()) as MapStyleSpec) : null))
      .catch(() => null);
  }
  /**
   * How long the map waits for Night contrast before opening without it.
   *
   * A dark style is fetched over the network, and it is asked for exactly when
   * a rider opens a ride in the dark — often on a weak signal. Rather than hold
   * the map closed behind a fetch that may take a minute, the wait is bounded
   * and the scrim is the fallback: a dark map now beats a dark style later.
   */
  const NIGHT_STYLE_TIMEOUT_MS = 4_000;
  /** One of our own styles, bounded, for the one path that holds the map open. */
  function bounded(load: () => Promise<MapStyleSpec | null>): Promise<MapStyleSpec | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), NIGHT_STYLE_TIMEOUT_MS);
      void load().then((own) => {
        clearTimeout(timer);
        resolve(own);
      });
    });
  }
  /** True when the map draws the rider's downloaded basemap (Lane A2). */
  let drawingOfflineBasemap = false;
  /** Which colours that downloaded basemap was drawn in. */
  let offlineLook: "map" | "night" = "map";
  /** The switch already in flight, so a second trigger cannot start another. */
  let switchingToOfflineBasemap: Promise<void> | null = null;

  // --- The published state ------------------------------------------------

  function emit(intent: MapIntent): void {
    for (const listener of [...listeners]) listener(intent);
  }

  /** Publishes the load health on the container and to the workspace (4.0s). */
  function publishStatus(next: MapLoadStatus): void {
    const changed = status.state !== next.state || status.reason !== next.reason;
    status = next;
    container.setAttribute(MAP_LOAD_ATTRIBUTE, next.state);
    if (next.reason === null) container.removeAttribute(MAP_LOAD_REASON_ATTRIBUTE);
    else container.setAttribute(MAP_LOAD_REASON_ATTRIBUTE, next.reason);
    if (!changed) return;
    for (const listener of [...statusListeners]) listener(next);
  }

  /**
   * Records one renderer failure: the attribute for the gate, the listeners for
   * the bounded notice (05 §22).
   */
  function recordError(error: MapRenderError): void {
    const repeated = errorKinds.has(error.kind);
    errorKinds.add(error.kind);
    container.setAttribute(MAP_ERROR_ATTRIBUTE, [...errorKinds].sort().join(","));
    if (repeated) return;
    for (const listener of [...errorListeners]) listener(error);
  }

  /** Empties the S1 failure channel, because the map is drawing again. */
  function clearErrors(): void {
    if (errorKinds.size === 0) return;
    errorKinds.clear();
    container.removeAttribute(MAP_ERROR_ATTRIBUTE);
  }

  // --- Geometry, for the interaction machine ------------------------------

  /** The canvas-relative pixel of a pointer event, in CSS pixels. */
  function pixelAt(
    map: MapLibreMap,
    event: { clientX: number; clientY: number },
  ): readonly [number, number] {
    const rect = map.getCanvas().getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  /**
   * The pointer's position in CSS pixels, as the interaction machine measures it.
   *
   * Client pixels, not canvas pixels: the tap/drag threshold (05 §4) is a
   * physical distance the finger travelled, so a canvas that is offset or scaled
   * on the page must not change what counts as a drag.
   */
  function pixelOf(event: { clientX: number; clientY: number }): PointerPixel {
    return { x: event.clientX, y: event.clientY };
  }

  /** `{lon, lat}` for a pointer event. */
  function coordinateAt(
    map: MapLibreMap,
    event: { clientX: number; clientY: number },
  ): { lon: number; lat: number } {
    const [x, y] = pixelAt(map, event);
    const { lng, lat } = map.unproject([x, y]);
    return { lon: lng, lat };
  }

  function publishCamera(map: MapLibreMap): void {
    const bounds = map.getBounds().toArray();
    const [southWest, northEast] = bounds;
    if (southWest === undefined || northEast === undefined) return;
    container.setAttribute(
      MAP_EXTENT_ATTRIBUTE,
      [
        southWest[0].toFixed(7),
        southWest[1].toFixed(7),
        northEast[0].toFixed(7),
        northEast[1].toFixed(7),
      ].join(","),
    );
    cameraGeneration += 1;
    container.setAttribute(MAP_CAMERA_ATTRIBUTE, String(cameraGeneration));
    // The ride camera's shape, for the browser gate and QA (DV-10).
    const zoom = map.getZoom?.();
    const pitch = map.getPitch?.();
    const bearing = map.getBearing?.();
    if (zoom !== undefined) container.setAttribute("data-map-zoom", zoom.toFixed(2));
    if (pitch !== undefined) container.setAttribute("data-map-pitch", pitch.toFixed(1));
    if (bearing !== undefined) container.setAttribute("data-map-bearing", bearing.toFixed(1));
    publishCameraState(map);
  }

  /** The bearing last published as `data-bearing`, so a move only writes a change. */
  let publishedBearing: number | null = null;

  /**
   * The camera's bearing, zoom and scale as one reading, or `null` when the
   * renderer cannot answer (before the map exists, or a test double without a
   * camera).
   */
  function readCamera(map: MapLibreMap): MapCameraState | null {
    const zoom = map.getZoom?.();
    const bearing = map.getBearing?.();
    const center = map.getCenter?.();
    if (zoom === undefined || bearing === undefined || center === undefined) return null;
    return {
      center: { lon: center.lng, lat: center.lat },
      bearing,
      zoom,
      minZoom: map.getMinZoom?.() ?? 0,
      maxZoom: map.getMaxZoom?.() ?? 22,
      metersPerPixel: metersPerPixelAt(zoom, center.lat),
    };
  }

  /**
   * Publishes the camera the instruments read, while the camera moves.
   *
   * Called from `move`, which MapLibre raises on every animation frame of an
   * eased zoom or a rotate as well as during a drag — the compass follows the
   * map instead of catching up after it stops. The attribute is only rewritten
   * when the whole degree changes, so a smooth rotation does not thrash it.
   */
  function publishCameraState(map: MapLibreMap): void {
    const camera = readCamera(map);
    if (camera === null) return;
    const bearing = Math.round(camera.bearing);
    if (bearing !== publishedBearing) {
      publishedBearing = bearing;
      container.setAttribute(MAP_BEARING_ATTRIBUTE, String(bearing));
    }
    for (const listener of [...cameraListeners]) listener(camera);
  }

  function visibleExtent(map: MapLibreMap): MapExtent | null {
    const [southWest, northEast] = map.getBounds().toArray();
    if (southWest === undefined || northEast === undefined) return null;
    return {
      minLon: southWest[0],
      minLat: southWest[1],
      maxLon: northEast[0],
      maxLat: northEast[1],
    };
  }

  let viewportPublishedAt = Number.NEGATIVE_INFINITY;
  function publishViewport(map: MapLibreMap): void {
    // The follow camera moves once a second; what loads "for the screen"
    // (places, fuel, traffic) only needs to hear about it now and then.
    const at = Date.now();
    if (latestFollow !== null && at - viewportPublishedAt < FOLLOW_VIEWPORT_MS) return;
    const extent = visibleExtent(map);
    if (extent === null) return;
    viewportPublishedAt = at;
    for (const listener of [...viewportListeners]) listener(extent);
  }

  /**
   * A compact description of the drawn scene, for the browser gate.
   *
   * Held as a value rather than re-derived from the last scene so the emphasis's
   * own deadline can retract exactly one entry when it passes: the attribute the
   * gate reads must never claim an emphasis the renderer has stopped drawing
   * (05 §12).
   */
  let sceneReport = {
    routes: 0,
    uniqueRoutes: 0,
    points: 0,
    selected: "none",
    previous: 0,
    areas: 0,
    spans: 0,
    sketch: 0,
    sketchDraft: 0,
    preview: 0,
    changedSpan: 0,
    position: "none",
    surface: 0,
    line: "none",
  };

  function writeSceneAttribute(): void {
    container.setAttribute(
      MAP_SCENE_ATTRIBUTE,
      [
        `routes:${sceneReport.routes}`,
        `uniqueRoutes:${sceneReport.uniqueRoutes}`,
        `points:${sceneReport.points}`,
        `selected:${sceneReport.selected}`,
        `previous:${sceneReport.previous}`,
        `areas:${sceneReport.areas}`,
        `spans:${sceneReport.spans}`,
        `sketch:${sceneReport.sketch}`,
        `sketchDraft:${sceneReport.sketchDraft}`,
        `preview:${sceneReport.preview}`,
        `changedSpan:${sceneReport.changedSpan}`,
        `position:${sceneReport.position}`,
        `surface:${sceneReport.surface}`,
        `line:${sceneReport.line}`,
      ].join(","),
    );
  }

  function lineFingerprint(geometry: readonly { readonly lon: number; readonly lat: number }[]): string {
    let hash = 0;
    for (const point of geometry) {
      hash = (hash * 31 + Math.round(point.lon * 1e5)) | 0;
      hash = (hash * 31 + Math.round(point.lat * 1e5)) | 0;
    }
    return `${geometry.length}-${(hash >>> 0).toString(36)}`;
  }

  function publishScene(scene: MapScene): void {
    // The same drawable predicates the layers and the camera use, so the number
    // this attribute publishes is the number of lines actually on screen.
    const routes = scene.routes.filter(isDrawableRoute);
    const selected = routes.find((route) => route.state === "selected");
    const draft = scene.sketchDraft ?? null;
    const draftStrokes = draft === null ? 0 : draft.strokes.length + (draft.active === null ? 0 : 1);
    const span = scene.changedSpan ?? null;
    sceneReport = {
      routes: routes.length,
      // One followed route can draw as selected/ahead and travelled/behind.
      // Keep the segment count above, and report identities independently.
      uniqueRoutes: new Set(routes.map((route) => route.id)).size,
      points: scene.points.length,
      selected: selected?.id ?? "none",
      // 05 §11: how much of what is drawn is the *stale* answer. A browser gate can
      // assert the previous treatment without reading pixels (04 §9, §21).
      previous: routes.filter((route) => route.state === "previous").length,
      areas: scene.avoidAreas.filter(isDrawableArea).length,
      spans: scene.roadSpans.filter(isDrawableRoadSpan).length,
      sketch: isDrawableSketch(scene.sketch) ? 1 : 0,
      sketchDraft: draftStrokes,
      preview: scene.preview === null ? 0 : 1,
      changedSpan: span !== null && isDrawableLine(span.coordinates) ? 1 : 0,
      // 05 §11: how many surface stretches the selected line names, so a browser
      // gate can assert the band without reading pixels. An `unknown` run draws
      // nothing, so it is not counted as drawn.
      surface: selected?.surface?.filter((run) => run.kind !== "unknown").length ?? 0,
      // OG-03: a fingerprint of the selected line's own coordinates, so a gate can
      // prove panning and zooming redraw the same route rather than a new one.
      line: selected === undefined ? "none" : lineFingerprint(selected.geometry),
      // 08 §2/§4: whether a present position is drawn, and how much of it the
      // renderer is willing to call current. A browser gate asserts the ride
      // surface's own mark without reading pixels.
      position:
        scene.riderPosition === undefined || scene.riderPosition === null
          ? "none"
          : scene.riderPosition.confidence,
    };
    writeSceneAttribute();
  }

  /** Keeps the attribution legible above the sheet (05 §23). */
  function placeAttribution(): void {
    const control = container.querySelector<HTMLElement>(".maplibregl-ctrl-bottom-right");
    if (control === null) return;
    control.style.bottom = `${attributionOffset}px`;
  }

  /**
   * A compact attribution starts expanded and only collapses on the first
   * drag. Collapse it to its (i) button whenever a style arrives, so the credit
   * never hangs open over the map on a phone — including after Night's style
   * swap, which builds a new attribution control.
   */
  function collapseAttribution(map: MapLibreMap): void {
    map
      .getContainer()
      .querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show")
      ?.classList.remove("maplibregl-compact-show");
  }

  /**
   * Adds the overlay sources, tolerating one that is already present and
   * reporting one that cannot be added.
   *
   * Sources come first, always: a MapLibre layer whose source does not exist yet
   * is rejected outright, and a rejected layer is simply missing for the rest of
   * the session. That is why each addition is guarded *individually* — one bad
   * source must not take the other four with it — and why a failure is recorded
   * as a `source` error instead of being swallowed: without it the map would
   * simply draw less than the scene asked for and look merely empty (05 §22).
   */
  function addSources(map: MapLibreMap): void {
    const failed: string[] = [];
    for (const sourceId of Object.values(MAP_SOURCE_IDS)) {
      if (map.getSource(sourceId) !== undefined) continue;
      try {
        map.addSource(sourceId, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
      } catch {
        failed.push(sourceId);
      }
    }
    if (failed.length === 0) return;
    recordError({ kind: "source", detail: failed.join(",") });
  }

  /**
   * Where the night scrim goes: under the ride's own line, and under the
   * basemap's labels so road names stay legible, but over everything the
   * basemap draws as ground. On a style that has no route layers yet the answer
   * is the first label, which is exactly where the line layers land afterwards.
   */
  function scrimBeforeId(map: MapLibreMap): string | undefined {
    for (const id of ROUTE_LINE_LAYER_IDS) {
      if (map.getLayer(id) !== undefined) return id;
    }
    return firstBasemapLabelId(map);
  }

  /**
   * The night look over the rider's own basemap, for a deployment that has no
   * dark style of its own (see `nightScrimLayer`). Idempotent and cheap: it runs
   * when a style loads and when the look changes, never per frame.
   */
  function syncNightScrim(map: MapLibreMap): void {
    // Night contrast *is* the dark map; the scrim is only for the styles that
    // are not. A downloaded basemap draws its own dark version.
    const wanted = basemapLook === "night" && style !== nightStyleSpec && !(drawingOfflineBasemap && offlineLook === "night");
    try {
      if (map.getLayer(MAP_LAYER_IDS.nightScrim) !== undefined) map.removeLayer(MAP_LAYER_IDS.nightScrim);
      if (!wanted) return;
      map.addLayer(nightScrimLayer() as unknown as MapLibreLayerSpec, scrimBeforeId(map));
    } catch {
      // Cosmetic: a dimmer that cannot be added leaves the map as it was. The
      // chrome is dark either way, so nothing claims a night map that is not.
    }
  }

  /**
   * Re-draws the theme-coloured images and the two labels whose colours pair
   * with them (QA-05).
   *
   * A Day/Night switch changes the palette and repaints the label *text* from it,
   * but MapLibre keeps the image it already has under an id — so the place pills
   * went on wearing the old theme's paper: at dawn that is a dark box with dark
   * text on it. The set is rebuilt here and written onto the live map; a style
   * reset drops the images anyway and `addOverlayLayers` re-adds this rebuilt set.
   */
  function refreshThemeColours(map: MapLibreMap): void {
    palette = readMapPalette(container);
    placePillImages = createPlacePillImages(palette);
    puckImage = createPuckImage(palette);
    marker?.paint(palette);
    windArrowImages = createWindArrowImages(palette);
    const themed: readonly { readonly id: string; readonly data: PlacePillImage["data"]; readonly options: unknown }[] = [
      ...placePillImages,
      puckImage,
      ...windArrowImages,
      // The picked place's name tag is drawn in the theme's colours too.
      ...[...(searchLabelImages.get(map) ?? [])].flatMap((id) => createSelectedPlaceLabel(searchLabelName(id), basemapLook === "night") ?? []),
    ];
    for (const image of themed) {
      if (!map.hasImage(image.id)) continue;
      try {
        if (map.updateImage !== undefined) {
          map.updateImage(image.id, image.data);
        } else if (map.removeImage !== undefined) {
          map.removeImage(image.id);
          map.addImage(image.id, image.data, image.options as PlacePillImage["options"]);
        }
      } catch {
        recordError({ kind: "renderer", detail: `image:${image.id}` });
      }
    }
    // The pill's text sits on that image, so the two must come from one palette
    // even when the style itself is not reloaded (a downloaded basemap's look).
    for (const layer of placeLayers(palette)) {
      if (layer.id !== MAP_LAYER_IDS.placePill && layer.id !== MAP_LAYER_IDS.placeSelected) continue;
      if (map.getLayer(layer.id) === undefined) continue;
      for (const [name, value] of Object.entries(layer.paint ?? {})) {
        try {
          map.setPaintProperty?.(layer.id, name, value);
        } catch {
          recordError({ kind: "renderer", detail: layer.id });
        }
      }
    }
  }

  /**
   * Adds the overlay layers above the basemap.
   *
   * One failing layer must not take the others with it (05 §22: "custom layer
   * failure: mark only layer unavailable"), so each addition is guarded and the
   * failures are reported on the surface as machine-readable tokens instead of
   * being swallowed. The map keeps drawing whatever did load.
   */
  function addOverlayLayers(map: MapLibreMap): void {
    // First, so the scrim sits under the line layers added below it.
    syncNightScrim(map);
    const failed: string[] = [];
    const localPlaceFonts = map.getStyle?.()?.glyphs === emptyStyle.glyphs;
    const fonts = localPlaceFonts ? ["Noto Sans Medium"] : placeFontStack(map);
    // The fixture adds fonts for event and place labels. The tile-free mode
    // retains its existing route and stop decoration for screenshot baselines.
    const otherLabelFonts = localPlaceFonts ? null : fonts;
    let placeImagesReady = false;
    if (fonts !== null) {
      placeImagesReady = true;
      for (const image of placePillImages) {
        if (map.hasImage(image.id)) continue;
        try {
          map.addImage(image.id, image.data, image.options);
        } catch {
          for (const layerId of PLACE_SYMBOL_LAYERS) {
            if (!failed.includes(layerId)) failed.push(layerId);
          }
          placeImagesReady = false;
          recordError({ kind: "renderer", detail: `image:${image.id}` });
        }
      }
    }
    if (!map.hasImage(TURN_HEAD_IMAGE_ID)) {
      try {
        const head = createTurnHeadImage();
        map.addImage(head.id, head.data, head.options as PlacePillImage["options"]);
      } catch {
        recordError({ kind: "renderer", detail: `image:${TURN_HEAD_IMAGE_ID}` });
      }
    }
    // The heading arrow needs its image; without it the rider keeps the dot.
    let puckReady = map.hasImage(puckImage.id);
    if (!puckReady) {
      try {
        map.addImage(puckImage.id, puckImage.data, puckImage.options as PlacePillImage["options"]);
        puckReady = true;
      } catch {
        recordError({ kind: "renderer", detail: `image:${puckImage.id}` });
      }
    }
    // The ride's pins; without their images the plain circles still mark the points.
    let pinsReady = true;
    for (const image of markerImages) {
      if (map.hasImage(image.id)) continue;
      try {
        map.addImage(image.id, image.data, image.options as PlacePillImage["options"]);
      } catch {
        pinsReady = false;
        recordError({ kind: "renderer", detail: `image:${image.id}` });
      }
    }
    // The wind arrows: without their images the layer draws nothing, which reads
    // as "no wind" — so a band image that cannot be added drops the layer instead.
    let windArrowsReady = true;
    for (const image of windArrowImages) {
      if (map.hasImage(image.id)) continue;
      try {
        map.addImage(image.id, image.data, image.options as unknown as PlacePillImage["options"]);
      } catch {
        windArrowsReady = false;
        recordError({ kind: "renderer", detail: `image:${image.id}` });
      }
    }
    // Selected search names are raster images too: empty basemaps and failed
    // glyph servers must not erase the place a rider just picked.
    const previousLabels = searchLabelImages.get(map) ?? new Set<string>();
    const wantedLabels = new Set<string>();
    for (const place of latestScene?.places ?? []) {
      if (place.kind !== "search" || !place.selected) continue;
      const id = searchLabelImageId(place.pill);
      wantedLabels.add(id);
      if (map.hasImage(id)) continue;
      try {
        const image = createSelectedPlaceLabel(place.pill, basemapLook === "night");
        if (image !== null) map.addImage(image.id, image.data, image.options as PlacePillImage["options"]);
      } catch {
        recordError({ kind: "renderer", detail: `image:${id}` });
      }
    }
    for (const id of previousLabels) {
      if (!wantedLabels.has(id) && map.hasImage(id)) {
        try { map.removeImage?.(id); } catch { /* Cosmetic: stale image is no longer referenced. */ }
      }
    }
    searchLabelImages.set(map, wantedLabels);
    // The direction chevrons (05 §11): Paper on Ink by day, Ink on Paper at
    // night, so the arrow holds on the paper basemap, over satellite imagery and
    // on Night contrast. Without the image the route still draws, just without
    // arrows — the line itself is never withheld for a missing decoration.
    const arrowTone: RouteArrowTone = basemapLook === "night" ? "night" : "day";
    const arrowPresent = map.hasImage(ROUTE_ARROW_IMAGE_ID);
    let arrowReady = arrowPresent && arrowToneDrawn === arrowTone;
    // Drawn pixel by pixel, and this runs on every fix of a ride: only when the
    // map does not already hold the right one.
    const arrowImage = arrowReady ? null : createRouteArrowImage(palette, arrowTone);
    if (arrowPresent && arrowImage !== null) {
      try {
        // A style reset drops images, but a switch between the Day and Night
        // looks does not always: replace the one already there rather than
        // stacking a second image under the same id.
        if (map.updateImage !== undefined) {
          map.updateImage(arrowImage.id, arrowImage.data);
          arrowReady = true;
          arrowToneDrawn = arrowTone;
        } else if (map.removeImage !== undefined) {
          map.removeImage(arrowImage.id);
        }
      } catch {
        // A renderer that cannot replace an image falls through to a fresh add.
        arrowReady = false;
      }
    }
    if (!arrowReady && arrowImage !== null) {
      try {
        map.addImage(arrowImage.id, arrowImage.data, arrowImage.options as PlacePillImage["options"]);
        arrowReady = true;
        arrowToneDrawn = arrowTone;
      } catch {
        recordError({ kind: "renderer", detail: `image:${arrowImage.id}` });
      }
    }
    for (const layer of overlayLayers(getActivityMode() === "hike" ? hikeRoutePalette(palette) : palette)) {
      if (isPlaceSymbolLayer(layer.id) && !placeImagesReady) continue;
      if (layer.id === MAP_LAYER_IDS.pointPin && !pinsReady) continue;
      if (layer.id === MAP_LAYER_IDS.routeArrow && !arrowReady) continue;
      if (layer.id === INFO_LAYER_IDS.windArrow && !windArrowsReady) continue;
      if (layer.id === MAP_LAYER_IDS.riderHeading && !puckReady) continue;
      // Info labels need the basemap's glyphs; without them the dots still draw.
      if ((INFO_LABEL_LAYER_IDS.has(layer.id) || layer.id === MAP_LAYER_IDS.routeLabel) && otherLabelFonts === null) continue;
      if (map.getLayer(layer.id) !== undefined) continue;
      try {
        // Appending puts our cartography above every basemap layer: a hosted style
        // has its own layer stack, and the ride must never be drawn under it.
        const styledLayer = (isPlaceSymbolLayer(layer.id) || INFO_LABEL_LAYER_IDS.has(layer.id) || layer.id === MAP_LAYER_IDS.routeLabel) && fonts !== null
          ? { ...layer, layout: { ...layer.layout, "text-font": fonts } }
          : layer;
        // No arrow image: the dot stands in for the arrow, so it drops its filter.
        const added: Record<string, unknown> = { ...styledLayer };
        // Stop numbers are map text: with the basemap's fonts, or not at all.
        if (layer.id === MAP_LAYER_IDS.pointPin) {
          const layout = { ...(layer.layout ?? {}) } as Record<string, unknown>;
          if (otherLabelFonts === null) {
            for (const key of Object.keys(layout)) if (key.startsWith("text-")) delete layout[key];
          } else layout["text-font"] = otherLabelFonts;
          added["layout"] = layout;
        }
        if (layer.id === MAP_LAYER_IDS.riderPosition && !puckReady) delete added["filter"];
        // The twisty roads come first, so the ride's own lines land on top of them.
        if (ROUTE_LINE_LAYER_IDS.has(layer.id) || layer.id === INFO_LAYER_IDS.twisty || layer.id === INFO_LAYER_IDS.twistyCasing) {
          map.addLayer(added as unknown as MapLibreLayerSpec, routeLineAnchor(map));
        } else {
          map.addLayer(added as unknown as MapLibreLayerSpec);
        }
      } catch {
        failed.push(layer.id);
      }
    }
    // A kept style can hold route lines added under the old rule, below some of
    // the basemap's roads: lift them to the anchor in their current order, so a
    // casing stays under its core.
    try {
      const styleLayers = map.getStyle?.()?.layers ?? [];
      const low = styleLayers.filter((layer) => ROUTE_LINE_LAYER_IDS.has(layer.id) && routeLineBelowRoads(styleLayers, layer.id));
      if (low.length > 0) {
        const anchor = routeLineAnchorId(styleLayers);
        for (const layer of low) map.moveLayer(layer.id, anchor);
      }
    } catch {
      // Cosmetic: the line still draws, a little lower in the stack.
    }
    // On Night contrast a light casing makes an alternative read as a highway.
    if (basemapLook === "night" && map.getLayer(MAP_LAYER_IDS.routeAlternativeCasing) !== undefined) {
      try {
        map.setPaintProperty?.(MAP_LAYER_IDS.routeAlternativeCasing, "line-color", "#0a0f0d");
      } catch {
        // Cosmetic only; the alternative still draws.
      }
    }
    if (failed.length === 0) {
      container.removeAttribute(MAP_LAYER_ERROR_ATTRIBUTE);
    } else {
      container.setAttribute(MAP_LAYER_ERROR_ATTRIBUTE, failed.join(","));
    }
    // A new style starts every layer visible; a tool already in the rider's hand
    // says otherwise.
    syncRouteDetailVisibility(map);
  }

  /**
   * Satellite imagery under the ride (M3, OGV-D-265): a raster layer inserted
   * below the basemap's first label layer, so road names stay readable over
   * it, and hidden until the rider asks. Only on a Mapbox host with a token.
   */
  /**
   * On satellite, the basemap's street lines step back (owner, 2026-11-12:
   * "everything is a white line"): the imagery already shows the roads, and the
   * ride and its choices must be the brightest lines on screen. Same road-layer
   * test as Hike's quiet roads; originals come back when satellite is off.
   */
  /**
   * Phone first PF-5: while a ride is shown the streets step back on every look
   * (to 0.6 on Day and Night, 0.25 over satellite; not while riding), so the ride is the one
   * bright line. The plan re-reads what the style holds on every call, so a
   * reloaded style is dimmed again and Close route gives every street its own
   * opacity back.
   */
  const basemapRoadEntries = new Map<string, RoadOpacityEntry>();
  let basemapRoadsRideShown = false;
  let basemapRoadsRiding = false;
  function applySatelliteRoads(map: MapLibreMap): void {
    if (map.setPaintProperty === undefined) return;
    try {
      const factor = basemapRoadOpacityFactor({ satellite: satelliteVisible && !drawingOfflineBasemap, rideShown: basemapRoadsRideShown, riding: basemapRoadsRiding });
      for (const change of basemapRoadChanges(map.getStyle?.()?.layers ?? [], factor, basemapRoadEntries)) {
        if (map.getLayer(change.id) !== undefined) map.setPaintProperty(change.id, change.property, change.value);
      }
    } catch {
      // Cosmetic only: the streets stay at full strength.
    }
  }

  function addSatellite(map: MapLibreMap): void {
    const from = photoSupplier();
    // The phone's own map is for no signal: nothing from the air is asked for over it.
    if (from === null || drawingOfflineBasemap) return;
    try {
      if (map.getSource(SATELLITE_ID) === undefined) {
        map.addSource(SATELLITE_ID, {
          type: "raster",
          tiles: [from.tiles],
          tileSize: from.satellite.tileSize,
          maxzoom: from.satellite.maxzoom,
          attribution: from.credit,
        });
      }
      if (map.getLayer(SATELLITE_ID) === undefined) {
        const firstLabel = map.getStyle?.()?.layers?.find((layer) => layer.type === "symbol")?.id;
        map.addLayer(
          {
            id: SATELLITE_ID,
            type: "raster",
            source: SATELLITE_ID,
            layout: { visibility: satelliteVisible ? "visible" : "none" },
          },
          belowOverlay(map, firstLabel),
        );
        // A fresh style: its streets are at full strength again.
        applySatelliteRoads(map);
      }
    } catch {
      recordError({ kind: "source", detail: SATELLITE_ID });
    }
  }

  /** Draws the chosen season, or takes it off; a changed season is a new source, never a mix of two. */
  function syncSeason(map: MapLibreMap): void {
    try {
      const wanted = satelliteVisible && !drawingOfflineBasemap && painted?.by === attempt ? satelliteSeason : null;
      const drawn = map.getLayer(SEASON_ID) === undefined ? null : seasonDrawn;
      if (drawn === wanted) return;
      if (map.getLayer(SEASON_ID) !== undefined) map.removeLayer(SEASON_ID);
      if (map.getSource(SEASON_ID) !== undefined) map.removeSource(SEASON_ID);
      seasonDrawn = wanted;
      if (wanted === null) return;
      map.addSource(SEASON_ID, {
        type: "raster", tileSize: 512, minzoom: SEASON_MIN_ZOOM, maxzoom: SEASON_MAX_ZOOM, attribution: SEASON_CREDIT,
        tiles: [`${window.location.origin}${assetUrl(options.assetBasePath, `/api/map-tiles/season/${wanted}`)}/{z}/{x}/{y}`],
      });
      const firstLabel = map.getStyle?.()?.layers?.find((layer) => layer.type === "symbol")?.id;
      map.addLayer({ id: SEASON_ID, type: "raster", source: SEASON_ID, paint: { "raster-fade-duration": options.reducedMotion === true ? 0 : 600 } }, belowOverlay(map, firstLabel));
    } catch {
      recordError({ kind: "source", detail: SEASON_ID });
    }
  }

  /**
   * TomTom's live traffic-flow raster (phase 8), inserted under the basemap's
   * first label like satellite imagery, added the first time the scene asks for
   * it and hidden, not removed, when the rider switches it off.
   */
  function syncTrafficFlow(map: MapLibreMap, tiles: string | null): void {
    try {
      if (tiles === null) {
        if (map.getLayer(TRAFFIC_FLOW_SOURCE_ID) !== undefined) {
          map.setLayoutProperty?.(TRAFFIC_FLOW_SOURCE_ID, "visibility", "none");
        }
        return;
      }
      if (map.getSource(TRAFFIC_FLOW_SOURCE_ID) === undefined) {
        map.addSource(TRAFFIC_FLOW_SOURCE_ID, {
          type: "raster",
          tiles: [tiles],
          tileSize: 512,
          minzoom: 5,
          maxzoom: 18,
          attribution: "Traffic © TomTom",
        });
      }
      if (map.getLayer(TRAFFIC_FLOW_SOURCE_ID) === undefined) {
        const firstLabel = map.getStyle?.()?.layers?.find((layer) => layer.type === "symbol")?.id;
        map.addLayer(
          { id: TRAFFIC_FLOW_SOURCE_ID, type: "raster", source: TRAFFIC_FLOW_SOURCE_ID, paint: { "raster-opacity": 0.85 } },
          belowOverlay(map, firstLabel),
        );
      }
      map.setLayoutProperty?.(TRAFFIC_FLOW_SOURCE_ID, "visibility", "visible");
    } catch {
      recordError({ kind: "source", detail: TRAFFIC_FLOW_SOURCE_ID });
    }
  }

  /** The picture layers, under the ride and the labels, each over the one before it; hidden, not removed, when off. */
  const overlayDrawn = new WeakMap<MapLibreMap, Map<string, string>>();
  function syncRasterOverlays(map: MapLibreMap, overlays: readonly RasterOverlay[]): void {
    const drawn = overlayDrawn.get(map) ?? new Map<string, string>();
    overlayDrawn.set(map, drawn);
    for (const layerId of [...RASTER_OVERLAY_IDS].reverse()) {
      const id = rasterOverlayId(layerId);
      const overlay = overlays.find((entry) => entry.layerId === layerId);
      try {
        if (overlay === undefined) {
          if (map.getLayer(id) !== undefined) map.setLayoutProperty?.(id, "visibility", "none");
          continue;
        }
        const source = map.getSource(id);
        if (source === undefined) {
          map.addSource(id, { type: "raster", tiles: [overlay.tiles], tileSize: overlay.tileSize, minzoom: 4, maxzoom: overlay.maxZoom, attribution: overlay.attribution });
        } else if (drawn.get(id) !== overlay.tiles) (source as { setTiles?: (tiles: string[]) => void }).setTiles?.([overlay.tiles]);
        drawn.set(id, overlay.tiles);
        if (map.getLayer(id) === undefined) {
          const layers = map.getStyle?.()?.layers ?? [];
          // Those drawn over this one are already in: it goes beneath the lowest of them, which is last in the list walked backwards.
          const above = RASTER_OVERLAY_IDS.slice(RASTER_OVERLAY_IDS.indexOf(layerId) + 1).map(rasterOverlayId).find((other) => map.getLayer(other) !== undefined);
          const below = RASTER_OVERLAY_IDS.slice(0, RASTER_OVERLAY_IDS.indexOf(layerId)).map(rasterOverlayId);
          const under = Math.max(...below.map((other) => layers.findIndex((layer) => layer.id === other)), -1);
          map.addLayer({ id, type: "raster", source: id, paint: { "raster-opacity": overlay.opacity } },
            above ?? (under >= 0 ? layers[under + 1]?.id : belowOverlay(map, layers.find((layer) => layer.type === "symbol")?.id)));
        }
        map.setLayoutProperty?.(id, "visibility", "visible");
      } catch {
        recordError({ kind: "source", detail: id });
      }
    }
  }

  /** The picture layer a renderer event is about, or `null`. */
  function overlayOf(payload: unknown): MapLayerId | null {
    const event = payload as { sourceId?: string; tile?: unknown } | null | undefined;
    return event?.tile === undefined ? null : RASTER_OVERLAY_IDS.find((layerId) => rasterOverlayId(layerId) === event.sourceId) ?? null;
  }

  /**
   * One RainViewer radar frame as a raster under the labels (map-experience wave
   * 3). The timeline swaps the frame, so the tiles are replaced in place when the
   * renderer can do that; a renderer without `setTiles` (or a frame requested
   * after a style rebuild) is redrawn from scratch. Attribution rides on the
   * source, which is what the renderer's own attribution control reads.
   */
  const radarFrameDrawn = new WeakMap<MapLibreMap, string>();
  function syncRadarTiles(map: MapLibreMap, tiles: string | null): void {
    const id = RADAR_TILE_SOURCE_ID;
    try {
      if (tiles === null) {
        if (map.getLayer(id) !== undefined) map.removeLayer(id);
        if (map.getSource(id) !== undefined) map.removeSource(id);
        radarFrameDrawn.delete(map);
        return;
      }
      const source = map.getSource(id);
      if (map.getLayer(id) !== undefined && radarFrameDrawn.get(map) === tiles && source !== undefined) {
        map.setLayoutProperty?.(id, "visibility", "visible");
        return;
      }
      if (source !== undefined && source.setTiles !== undefined && map.getLayer(id) !== undefined) {
        source.setTiles([tiles]);
        radarFrameDrawn.set(map, tiles);
        map.setLayoutProperty?.(id, "visibility", "visible");
        return;
      }
      if (map.getLayer(id) !== undefined) map.removeLayer(id);
      if (source !== undefined) map.removeSource(id);
      map.addSource(id, {
        type: "raster",
        tiles: [tiles],
        tileSize: 256,
        // RainViewer's free tiles stop at zoom 7: from zoom 8 it serves a
        // "Zoom Level Not Supported" placeholder image. Past 7 the renderer
        // overzooms the last real tile instead.
        maxzoom: 7,
        attribution: RADAR_ATTRIBUTION,
      });
      const firstLabel = map.getStyle?.()?.layers?.find((layer) => layer.type === "symbol")?.id;
      map.addLayer({ id, type: "raster", source: id, paint: { "raster-opacity": 0.6, "raster-fade-duration": 0 } }, belowOverlay(map, firstLabel));
      radarFrameDrawn.set(map, tiles);
    } catch {
      recordError({ kind: "source", detail: id });
    }
  }

  const radarScenes = new WeakMap<MapLibreMap, string>();
  function syncLayerRasters(map: MapLibreMap, scene: MapScene): void {
    const id = "ogv-radar";
    try {
      const raster = scene.infoLayers?.rasters?.find((entry) => entry.layerId === "weather-radar");
      const signature = raster === undefined ? "off" : `${raster.url}|${JSON.stringify(raster.bounds)}`;
      if (radarScenes.get(map) === signature && (raster === undefined || map.getLayer(id) !== undefined)) return;
      if (map.getLayer(id) !== undefined) map.removeLayer(id);
      if (map.getSource(id) !== undefined) map.removeSource(id);
      if (raster === undefined) { radarScenes.set(map, signature); return; }
      const b = raster.bounds;
      map.addSource(id, { type: "image", url: raster.url, coordinates: [[b.west, b.north], [b.east, b.north], [b.east, b.south], [b.west, b.south]] });
      const firstLabel = map.getStyle?.()?.layers?.find((layer) => layer.type === "symbol")?.id;
      map.addLayer({ id, type: "raster", source: id, paint: { "raster-opacity": 0.55, "raster-fade-duration": 0 } }, belowOverlay(map, firstLabel));
      radarScenes.set(map, signature);
    } catch { recordError({ kind: "source", detail: id }); }
  }

  /**
   * The sun over the middle of what the rider is looking at.
   *
   * The map's centre, not the rider's fix: the light falls on the ground in
   * front of them, and a rider panning to the next valley sees that valley's
   * hour. `null` when the renderer cannot report a camera, which is an unknown
   * hour rather than noon.
   */
  function sunOverMap(map: MapLibreMap): { readonly sun: SolarPosition | null; readonly centre: { readonly lat: number; readonly lon: number } | null } {
    const centre = map.getCenter?.();
    if (centre === undefined) return { sun: null, centre: null };
    const coordinate = { lat: centre.lat, lon: centre.lng };
    return { sun: solarPositionAt(coordinate, Date.now()), centre: coordinate };
  }

  /**
   * Re-reads the sun after a couple of minutes, so a map the rider is holding
   * still still turns gold when the sun does. One chained timeout rather than an
   * interval: a disposed host leaves nothing running, and an undrawn light does
   * not keep a timer alive.
   */
  function scheduleSunRefresh(): void {
    if (disposed || sunClock !== null) return;
    sunClock = setTimeout(() => {
      sunClock = null;
      const current = attempt;
      if (disposed || current === null || !current.styleReady) return;
      applySunLighting(current.map);
    }, SUN_REFRESH_MS);
  }

  /**
   * Lights the map from the real sun (MAP-EXPERIENCE-NEXT Wave 3, item 10).
   *
   * Hillshade takes the sun's bearing whenever the relief layer is drawn; the
   * sky and the 3D light take its whole position while terrain is up. Both are
   * renderer detail and never touch the camera, the scene or the ride. A light
   * that cannot be set is ignored rather than reported: the map still draws and
   * a rider cannot act on a warm sun that failed to apply.
   */
  function applySunLighting(map: MapLibreMap): void {
    const hillshade = map.getLayer(HILLSHADE_LAYER_ID) !== undefined;
    if (!terrainOn && !hillshade) {
      // Nothing of ours is lit, so the attribute stops describing the map.
      container.removeAttribute(MAP_SUN_ATTRIBUTE);
      return;
    }
    const { sun, centre } = sunOverMap(map);
    sunCentre = centre;
    const lighting = sunLighting(sun, basemapLook === "night");
    // A 0.1° step is below anything the eye reads on a screen, so a 1 Hz ride
    // scene sync only re-lights the map when the sun has actually moved.
    const key = [
      terrainOn ? "3d" : "flat",
      sceneryOn(map) ? (wetSky() ? "ride-wet" : "ride") : "plan",
      basemapLook,
      hillshade ? "shade" : "noshade",
      lighting.tone,
      sun === null ? "unknown" : `${sun.azimuth.toFixed(1)}/${sun.altitude.toFixed(1)}`,
    ].join("|");
    if (sunApplied !== null && sunApplied.map === map && sunApplied.key === key) return;
    sunApplied = { map, key };
    try {
      if (hillshade) {
        // The bearing is the sun's own azimuth, anchored to the ground: a relief
        // that turned with the viewport would flip when the rider rotated.
        map.setPaintProperty?.(HILLSHADE_LAYER_ID, "hillshade-illumination-direction", lighting.hillshade.direction);
        map.setPaintProperty?.(HILLSHADE_LAYER_ID, "hillshade-illumination-anchor", lighting.hillshade.anchor);
      }
      if (terrainOn) {
        map.setLight?.(sceneryOn(map) ? rideLight(lighting.light, wetSky()) : lighting.light);
        map.setSky?.(sceneryOn(map) ? rideSky(lighting.sky, basemapLook, lighting.tone, wetSky()) : lighting.sky);
      }
      container.setAttribute(
        MAP_SUN_ATTRIBUTE,
        sun === null ? "unknown" : `${sun.azimuth.toFixed(1)},${sun.altitude.toFixed(1)},${lighting.tone}`,
      );
    } catch {
      // Decoration, not a fact the rider plans on: the map keeps drawing.
    }
    scheduleSunRefresh();
  }

  /**
   * A gentle drift on the wind arrows (map-experience wave 3, item 13).
   *
   * The arrows already point downwind and are sized by speed; the drift is the
   * one thing a still map cannot say — that the air is moving. It is a layer-wide
   * translation along the view's mean downwind direction, which keeps it honest
   * for a coherent wind field without pretending to animate each reading: a
   * couple of pixels, once per few seconds, and never at all under
   * `prefers-reduced-motion`.
   */
  const WIND_DRIFT_AMPLITUDE_PX = 2.4;
  const WIND_DRIFT_PERIOD_MS = 3_600;
  let windDriftFrame: number | null = null;
  let windDriftDirection: number | null = null;
  // Read live, not once: the OS setting can change while the map is open, and a
  // loop the rider asked us not to run must stop when it does.
  const windMotionQuery = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  const windMotionAllowed = (): boolean => options.reducedMotion !== true && windMotionQuery?.matches !== true;

  function stopWindDrift(map: MapLibreMap | null): void {
    if (windDriftFrame !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(windDriftFrame);
      windDriftFrame = null;
    }
    windDriftDirection = null;
    if (map === null || map.getLayer(INFO_LAYER_IDS.windArrow) === undefined) return;
    try {
      map.setPaintProperty?.(INFO_LAYER_IDS.windArrow, "icon-translate", [0, 0]);
    } catch {
      // Cosmetic: an arrow that cannot be reset is still an arrow.
    }
  }

  function syncWindDrift(map: MapLibreMap, scene: MapScene): void {
    const readings = (scene.infoLayers?.features ?? [])
      .filter((feature) => feature.layerId === "wind" && feature.wind !== undefined && feature.wind !== null)
      .map((feature) => feature.wind!);
    const direction = !windMotionAllowed() || map.getLayer(INFO_LAYER_IDS.windArrow) === undefined
      ? null
      : meanWindArrowDirectionDeg(readings);
    if (direction === null) {
      if (windDriftFrame !== null || windDriftDirection !== null) stopWindDrift(map);
      return;
    }
    // A running loop at the same mean direction is already right; a new view with
    // a different wind restarts from zero rather than jumping.
    if (windDriftFrame !== null && windDriftDirection === direction) return;
    stopWindDrift(map);
    windDriftDirection = direction;
    if (typeof requestAnimationFrame !== "function") return;
    let startedAt: number | null = null;
    const step = (timestamp: number): void => {
      if (!windMotionAllowed()) {
        stopWindDrift(map);
        return;
      }
      startedAt ??= timestamp;
      const phase = Math.sin(((timestamp - startedAt) / WIND_DRIFT_PERIOD_MS) * Math.PI * 2);
      const bearing = map.getBearing?.() ?? 0;
      const radians = ((direction - bearing) * Math.PI) / 180;
      try {
        map.setPaintProperty?.(INFO_LAYER_IDS.windArrow, "icon-translate", [
          Math.sin(radians) * WIND_DRIFT_AMPLITUDE_PX * phase,
          -Math.cos(radians) * WIND_DRIFT_AMPLITUDE_PX * phase,
        ]);
        windDriftFrame = requestAnimationFrame(step);
      } catch {
        stopWindDrift(null);
      }
    };
    windDriftFrame = requestAnimationFrame(step);
  }

  /**
   * Terrain detail is one bounded renderer feature: raised ground, subtle
   * hillshade and high-zoom building extrusion. It never moves the camera.
   *
   * The current DEM remains the proven fallback while the PA/NJ build benchmarks
   * Mapterhorn and our own 3DEP artifacts. Swapping that source later changes one
   * visual-detail helper, not Ride Focus or planner code.
   */
  function applyTerrain(map: MapLibreMap): void {
    // The DEM is a network source; a downloaded basemap draws flat rather than
    // reporting a terrain failure the rider cannot fix without signal.
    if (terrainOn && terrainPitchBefore === null) {
      terrainPitchBefore = map.getPitch?.() ?? 0;
      map.easeTo?.({ pitch: Math.max(40, terrainPitchBefore), duration: options.reducedMotion === true ? 0 : 300 });
    } else if (!terrainOn && terrainPitchBefore !== null) {
      map.easeTo?.({ pitch: terrainPitchBefore, duration: options.reducedMotion === true ? 0 : 300 });
      terrainPitchBefore = null;
    }
    if (drawingOfflineBasemap) { terrainFailed = false; reportTerrain("flat-offline"); return; }
    if (map.setTerrain === undefined) { reportTerrain("unavailable"); return; }
    try {
      const requested = terrainOn || latestScene?.infoLayers?.visible.includes("hillshade") === true;
      if (requested && !terrainRequested) terrainFailed = false;
      terrainRequested = requested;
      const newDem = requested && map.getSource(TERRAIN_SOURCE_ID) === undefined;
      if (newDem) {
        terrainHasContent = false;
        terrainFailed = false;
        map.addSource(TERRAIN_SOURCE_ID, terrainSourceSpec());
      }

      const styleLayers = map.getStyle?.()?.layers ?? [];
      if ((terrainOn || latestScene?.infoLayers?.visible.includes("hillshade")) && map.getLayer(HILLSHADE_LAYER_ID) === undefined) {
        map.addLayer(hillshadeLayerSpec(palette), belowOverlay(map, hillshadeBeforeId(styleLayers)));
      }

      if (terrainOn && map.getLayer(BUILDING_EXTRUSION_LAYER_ID) === undefined) {
        const insertion = buildingInsertion(styleLayers);
        if (insertion !== null) {
          map.addLayer(buildingExtrusionLayerSpec(insertion.source, basemapLook === "night"), belowOverlay(map, insertion.beforeId));
        }
      }

      // setTerrain destroys/rebuilds the mesh even for identical options.
      // A provider result, selection or status update must not restart DEM work.
      if (terrainApplied.get(map) !== terrainOn || newDem) {
        terrainApplied.set(map, terrainOn);
        // The block below resets the light to a default; the sun replaces it.
        sunApplied = null;
        map.setTerrain(terrainOn ? { source: TERRAIN_SOURCE_ID, exaggeration: TERRAIN_EXAGGERATION } : null);
        thinGround(map);
        // A tilted map gets a sky and horizon haze, and a low sun that models
        // the extruded towns; flat again, the style's own sky and light return.
        map.setSky?.(terrainOn ? skySpec(basemapLook === "night") : undefined);
        map.setLight?.(terrainOn ? SUN_LIGHT : DEFAULT_LIGHT);
      }
      // The sun's own position replaces the two defaults above as soon as it can
      // be computed, and is refreshed again whenever the clock or a pan moves it.
      applySunLighting(map);
      if (requested) reportTerrain(!newDem && terrainHasContent && map.isSourceLoaded?.(TERRAIN_SOURCE_ID) === true ? "ready" : "loading");
      else if (terrainTimer !== null) { clearTimeout(terrainTimer); terrainTimer = null; }

      const scenery = sceneryOn(map);
      const visibility = terrainOn || scenery ? "visible" : "none";
      if (map.getLayer(HILLSHADE_LAYER_ID) !== undefined) {
        map.setLayoutProperty?.(HILLSHADE_LAYER_ID, "visibility", !scenery && (terrainOn || latestScene?.infoLayers?.visible.includes("hillshade")) ? "visible" : "none");
      }
      if (map.getLayer(BUILDING_EXTRUSION_LAYER_ID) !== undefined) {
        map.setLayoutProperty?.(BUILDING_EXTRUSION_LAYER_ID, "visibility", visibility);
      }
    } catch {
      reportTerrain("unavailable");
      recordError({ kind: "source", detail: TERRAIN_SOURCE_ID });
    }
  }

  /**
   * The ride map's land: shaded hills, standing buildings and the hour's light
   * (`ride-scenery.ts`), on a hosted map only. The planner keeps its flat, quiet
   * map. With 3D terrain the same shading lies on the raised ground.
   */
  function sceneryOn(map: MapLibreMap): boolean {
    return sceneryApplied !== null && sceneryApplied.map === map && sceneryApplied.key !== "off";
  }

  let rideTrees: RideTreesLayer | null = null;
  let rideTreesRoute = "";
  let rideRoofs: RideRoofs | null = null;
  let rideRoofSource: string | null = null;
  let ridePitched: RideRoofsLayer | null = null;
  let rideShade: RideShadowsLayer | null = null;
  let rideWalls: RideWallsLayer | null = null;
  let rideRoad: readonly Coordinate[] = [];
  const SHOP_WINDOWS = new Set(["food_and_drink", "store_like", "commercial_services"]);
  /** The shops named around the rider: a building with one inside has a shop window on the road. */
  function shopsAround(map: MapLibreMap): readonly Coordinate[] {
    if (map.getSource(OWN_PLACES_SOURCE_ID) === undefined) return [];
    const found = (map as unknown as { querySourceFeatures?(source: string, options: object): readonly { readonly properties?: Readonly<Record<string, unknown>> | null; readonly geometry: { readonly type: string; readonly coordinates?: unknown } }[] }).querySourceFeatures?.(OWN_PLACES_SOURCE_ID, { sourceLayer: "poi_label" }) ?? [];
    return found.flatMap(({ properties, geometry }) => {
      if (geometry.type !== "Point" || !SHOP_WINDOWS.has(String(properties?.["class"]))) return [];
      const [lon, lat] = geometry.coordinates as [number, number];
      return [{ lon, lat }];
    });
  }
  /** The basemap's layers put away for this ride. */
  let rideQuiet: readonly string[] = [];
  /** The flat layers this ride moved under the names, and where each lay. */
  let rideMoved: readonly GroundMove[] = [];
  /** The basemap's own ground and road colours, given back when the ride ends. */
  let rideLayout: LandPaint[] = [];
  let rideRepainted = new Map<string, { readonly id: string; readonly property: string; readonly value: unknown }>();
  /** The ride is cut in new places at every fix; the trees are planted again only for another road. */
  function clearTreesFromRoad(scene: MapScene): void {
    if (rideTrees === null || scene.mode !== "ride") return;
    const parts = scene.routes.filter(({ geometry }) => geometry.length > 1);
    const [first, last] = [parts[0]?.geometry[0], parts.at(-1)?.geometry.at(-1)];
    const key = first === undefined || last === undefined ? "none" : [scene.selectedRouteId, first.lon, first.lat, last.lon, last.lat].join();
    if (key === rideTreesRoute) return;
    rideTreesRoute = key;
    rideTrees.setRoutes(parts.map(({ geometry }) => geometry));
    rideRoad = parts.flatMap(({ geometry }) => geometry);
  }

  function wetSky(): boolean {
    return latestScene?.wetSky === true;
  }

  /** Where our own list of businesses reaches; asked for once a page, and without an answer the hosted map's names stay. */
  let ownPlaces: OwnPlacesArea | null = null;
  let ownPlacesAsked = false;
  const ownPlacesUrl = (): string => `${window.location.origin}${assetUrl(options.assetBasePath, "/api/places/names")}`;
  function askOwnPlaces(): void {
    if (ownPlacesAsked) return;
    ownPlacesAsked = true;
    void (async () => {
      try {
        const answer = await fetch(ownPlacesUrl());
        ownPlaces = answer.ok ? ownPlacesArea(await answer.json()) : null;
        if (ownPlaces !== null && attempt?.styleReady) syncNamedPlaces(attempt.map, latestScene?.mode === "ride");
      } catch {
        // No signal: the next map that is made asks again.
        ownPlacesAsked = false;
      }
    })();
  }
  /** Which way the places are on this map now: beside a ride they stay under every road name. */
  let placesShown: { readonly map: MapLibreMap; readonly key: string } | null = null;
  /** Businesses and sights by name, in place of the basemap's own sparse grey ones. A hike has its own points. */
  function syncNamedPlaces(map: MapLibreMap, riding: boolean): void {
    const wanted = getActivityMode() !== "hike" && !drawingOfflineBasemap;
    if (wanted) askOwnPlaces();
    const key = `${wanted}|${riding}|${basemapLook}|${ownPlaces?.join() ?? ""}`;
    if (placesShown?.map === map && placesShown.key === key && (map.getLayer(NAMED_PLACES_LAYER_ID) !== undefined) === wanted) return;
    try {
      const layers = map.getStyle?.()?.layers ?? [];
      const places = placeSourceOf(layers);
      const fonts = placeFontStack(map);
      if (places === null || fonts === null) return;
      for (const id of [...NAMED_LAYER_IDS, ROUTE_NAME_GAP_LAYER_ID]) if (map.getLayer(id) !== undefined) map.removeLayer(id);
      if (wanted) {
        for (const image of namedPlaceImages()) if (!map.hasImage(image.id)) map.addImage(image.id, image.data, image.options as PlacePillImage["options"]);
        const under = riding ? belowOverlay(map, standingAnchor(layers)) : places.basemapLayers[0];
        if (ownPlaces !== null && map.getSource(OWN_PLACES_SOURCE_ID) === undefined) {
          map.addSource(OWN_PLACES_SOURCE_ID, ownPlacesSourceSpec(`${ownPlacesUrl()}/{z}/{x}/{y}`, ownPlaces) as never);
        }
        for (const spec of namedPlacesLayerSpecs(places.source, fonts, basemapLook, riding, ownPlaces)) map.addLayer(spec as unknown as MapLibreLayerSpec, under);
        // Close up a name is whole beside the planned line too; farther out the towns and shields along it matter more.
        if (!riding && map.getLayer(MAP_LAYER_IDS.routeArrow) !== undefined) {
          map.addLayer({ ...rideNameGapLayerSpec(MAP_SOURCE_IDS.routes, ROUTE_ARROW_IMAGE_ID), id: ROUTE_NAME_GAP_LAYER_ID, minzoom: 13 } as unknown as MapLibreLayerSpec, MAP_LAYER_IDS.routeArrow);
        }
      }
      for (const id of places.basemapLayers) map.setLayoutProperty?.(id, "visibility", wanted ? "none" : "visible");
      placesQuiet = false;
      placesShown = { map, key };
    } catch {
      // The basemap's own names stay as they were.
    }
  }

  /**
   * Close to a turn the small shops fade and the road is what is left to read. Only
   * their ink changes, so the phone has no names to lay out again.
   */
  let placesQuiet = false;
  function syncPlacesAtTurn(map: MapLibreMap, close: boolean): void {
    if (placesQuiet === close || map.getLayer(NAMED_PLACES_LAYER_ID) === undefined) return;
    for (const id of NAMED_QUIET_IDS) if (map.getLayer(id) !== undefined) {
      for (const property of ["text-opacity", "icon-opacity"]) map.setPaintProperty?.(id, property, close ? 0 : 1);
    }
    placesQuiet = close;
  }

  function applyRideScenery(map: MapLibreMap, riding: boolean): void {
    if (process.env.NODE_ENV === "development") (window as unknown as Record<string, unknown>)["__ogmap"] = map;
    const wanted = riding && !drawingOfflineBasemap && !satelliteVisible
      && (activeBasemap === "mapbox" || activeBasemap === "openfreemap");
    const { sun } = wanted ? sunOverMap(map) : { sun: null };
    const lighting = sunLighting(sun, basemapLook === "night");
    const hour = rideHour(basemapLook, lighting.tone);
    const today = dayOfYear(new Date());
    const over = wanted ? map.getCenter?.() : undefined;
    const leaves = over === undefined ? IN_FULL_LEAF : leafSeason(today, { lat: over.lat, lon: over.lng });
    const key = wanted ? `${terrainOn}|${wetSky()}|${today}|${basemapLook}|${lighting.tone}|${sun === null ? "" : Math.round(sun.altitude)}` : "off";
    if (sceneryApplied === null ? !wanted : sceneryApplied.map === map && sceneryApplied.key === key && (!wanted || map.getLayer(RIDE_RELIEF_LAYER_ID) !== undefined)) return;
    if (sceneryApplied?.map !== map) { rideRepainted = new Map(); rideMoved = []; rideLayout = []; }
    sceneryApplied = { map, key };
    try {
      for (const id of [...ROAD_DETAIL_LAYER_IDS, RIDE_RELIEF_LAYER_ID, RIDE_PHOTO_ID, ...RIDE_WATER_LAYER_IDS, RIDE_NAME_GAP_LAYER_ID, RIDE_SHADOW_LAYER_ID, ...(wanted && terrainOn ? [] : [RIDE_TREES_LAYER_ID, RIDE_ROOFS_LAYER_ID, RIDE_WALLS_LAYER_ID, RIDE_SHADOWS_LAYER_ID])]) if (map.getLayer(id) !== undefined) map.removeLayer(id);
      if (!(wanted && terrainOn) && rideRoofs !== null) {
        if (rideRoofSource !== null) rideRoofs.clear(map as unknown as RoofMap, rideRoofSource);
        rideRoofs = null;
      }
      if (!(wanted && terrainOn)) {
        for (const { id, before } of [...rideMoved].reverse()) if (map.getLayer(id) !== undefined && (before === undefined || map.getLayer(before) !== undefined)) map.moveLayer(id, before);
        rideMoved = [];
      }
      if (!wanted) {
        container.removeAttribute("data-ride-scenery");
        container.style.removeProperty("--og-ride-fade");
        for (const id of [RIDE_RELIEF_SOURCE_ID, RIDE_PHOTO_ID, ROAD_DETAIL_SOURCE_ID]) if (map.getSource(id) !== undefined) map.removeSource(id);
        if (!terrainOn) {
          if (map.getLayer(BUILDING_EXTRUSION_LAYER_ID) !== undefined) map.setLayoutProperty?.(BUILDING_EXTRUSION_LAYER_ID, "visibility", "none");
          map.setLight?.(DEFAULT_LIGHT);
        }
        for (const id of rideQuiet) if (map.getLayer(id) !== undefined) map.setLayoutProperty?.(id, "visibility", "visible");
        rideQuiet = [];
        for (const { id, property, value } of rideLayout) if (map.getLayer(id) !== undefined) map.setLayoutProperty?.(id, property, value);
        rideLayout = [];
        for (const { id, property, value } of rideRepainted.values()) if (map.getLayer(id) !== undefined) map.setPaintProperty?.(id, property, value);
        rideRepainted = new Map();
        // The planner's own route colours and sky come back.
        applyHikeRouteColors(map);
        applySunLighting(map);
        return;
      }
      if (map.getSource(RIDE_RELIEF_SOURCE_ID) === undefined) map.addSource(RIDE_RELIEF_SOURCE_ID, rideReliefSourceSpec());
      const styleLayers = map.getStyle?.()?.layers ?? [];
      const from = photoSupplier();
      if (from?.underRide === true) {
        if (map.getSource(RIDE_PHOTO_ID) === undefined) map.addSource(RIDE_PHOTO_ID, ridePhotoSourceSpec(from));
        map.addLayer(ridePhotoLayerSpec(basemapLook, lighting.tone, wetSky(), from.leafOff ? IN_FULL_LEAF : leaves), belowOverlay(map, hillshadeBeforeId(styleLayers)));
        for (const spec of rideWaterLayerSpecs(styleLayers, basemapLook)) map.addLayer(spec as unknown as MapLibreLayerSpec, belowOverlay(map, hillshadeBeforeId(styleLayers)));
      }
      map.addLayer(rideReliefLayerSpec(basemapLook, hour, terrainOn ? lighting.hillshade.direction : null), belowOverlay(map, hillshadeBeforeId(styleLayers)));
      if (isRoadTileVersion(detailBuild)) {
        if (map.getSource(ROAD_DETAIL_SOURCE_ID) === undefined) map.addSource(ROAD_DETAIL_SOURCE_ID, roadDetailSourceSpec(`${window.location.origin}/api/map-tiles/roads/${detailBuild}/{z}/{x}/{y}`));
        drawDetailImages(map);
        // Over the map's own roads, under its names and everything that stands.
        // Lights and stop signs go over the trees, the ride line and the arrows along it: placed
        // below the arrows' name gaps, the lights on the rider's own road are the ones dropped.
        const layerIds = (map.getStyle?.()?.layers ?? []).map((layer) => layer.id);
        const overArrows = layerIds.includes(MAP_LAYER_IDS.routeArrow) ? layerIds[layerIds.indexOf(MAP_LAYER_IDS.routeArrow) + 1] : undefined;
        for (const spec of roadDetailLayerSpecs(basemapLook, hour)) map.addLayer(spec as unknown as MapLibreLayerSpec, spec["type"] === "symbol" && spec["source-layer"] === "control" ? overArrows : belowOverlay(map, standingAnchor(styleLayers)));
      }
      if (map.getLayer(BUILDING_EXTRUSION_LAYER_ID) === undefined) {
        const insertion = buildingInsertion(styleLayers);
        if (insertion !== null) map.addLayer(buildingExtrusionLayerSpec(insertion.source, basemapLook === "night"), belowOverlay(map, insertion.beforeId));
      }
      if (map.getLayer(BUILDING_EXTRUSION_LAYER_ID) !== undefined) {
        map.setLayoutProperty?.(BUILDING_EXTRUSION_LAYER_ID, "visibility", "visible");
        for (const [property, value] of Object.entries(rideBuildingPaint(basemapLook, wetSky() && hour === "golden" ? "day" : hour))) {
          const key = `${BUILDING_EXTRUSION_LAYER_ID}|${property}`;
          if (!rideRepainted.has(key)) rideRepainted.set(key, { id: BUILDING_EXTRUSION_LAYER_ID, property, value: map.getPaintProperty?.(BUILDING_EXTRUSION_LAYER_ID, property) });
          map.setPaintProperty?.(BUILDING_EXTRUSION_LAYER_ID, property, value);
        }
      }
      if (terrainOn) {
        const look = treeLook(basemapLook, hour, wetSky(), sun?.azimuth ?? null, today, leaves[0]);
        if (map.getLayer(RIDE_TREES_LAYER_ID) === undefined) {
          rideTrees = createRideTrees(look);
          rideTreesRoute = "";
          rideRoofs = createRideRoofs();
          rideRoofSource = buildingInsertion(styleLayers)?.source ?? null;
          const anchor = belowOverlay(map, standingAnchor(styleLayers));
          if (map.getLayer(BUILDING_EXTRUSION_LAYER_ID) !== undefined) map.moveLayer(BUILDING_EXTRUSION_LAYER_ID, anchor);
          ridePitched = createRideRoofsLayer(look, rideRoofLight(basemapLook, hour));
          rideShade = createRideShadows(look, rideTrees, ridePitched);
          rideWalls = createRideWalls(look, rideRoofLight(basemapLook, hour), basemapLook === "night", ridePitched, { shops: () => shopsAround(map), road: () => rideRoad });
          for (const id of [RIDE_ROOFS_LAYER_ID, RIDE_WALLS_LAYER_ID, RIDE_SHADOWS_LAYER_ID]) if (map.getLayer(id) !== undefined) map.removeLayer(id);
          map.addLayer(rideShade, map.getLayer(BUILDING_EXTRUSION_LAYER_ID) !== undefined ? BUILDING_EXTRUSION_LAYER_ID : anchor);
          map.addLayer(rideWalls, anchor);
          map.addLayer(ridePitched, anchor);
          map.addLayer(rideTrees, anchor);
        } else {
          rideTrees?.setLook(look);
          rideShade?.setLook(look);
          rideWalls?.setLook(look, rideRoofLight(basemapLook, hour), basemapLook === "night");
          ridePitched?.setLook(look, rideRoofLight(basemapLook, hour));
        }
      }
      const ink = rideLinePaint(basemapLook);
      const core = { "line-color": ink.line, "line-width": RIDE_LINE_WIDTHS.line };
      const edge = { "line-color": ink.edge, "line-width": RIDE_LINE_WIDTHS.edge, "line-opacity": 0.9 };
      // One full-width route while riding, because a thin grey far part read as the route ending.
      // What comes after the next stretch is a deeper shade, so at a crossing the way on now stands out.
      // Each property is remembered first, so leaving the ride gives the planner its own line back.
      for (const [id, paint] of [
        [MAP_LAYER_IDS.routeLater, { ...core, "line-color": ink.later }],
        [MAP_LAYER_IDS.routeLaterCasing, edge],
        [MAP_LAYER_IDS.routeSelected, core],
        [MAP_LAYER_IDS.routeCasing, edge],
      ] as const) {
        if (map.getLayer(id) === undefined) continue;
        for (const [property, value] of Object.entries(paint)) {
          const key = `${id}|${property}`;
          if (!rideRepainted.has(key)) rideRepainted.set(key, { id, property, value: map.getPaintProperty?.(id, property) });
          map.setPaintProperty?.(id, property, value);
        }
      }
      if (map.getLayer(MAP_LAYER_IDS.routeCasing) !== undefined) {
        map.addLayer(rideShadowLayerSpec(MAP_SOURCE_IDS.routes) as unknown as MapLibreLayerSpec, MAP_LAYER_IDS.routeCasing);
      }
      if (map.getLayer(MAP_LAYER_IDS.routeArrow) !== undefined) {
        map.addLayer(rideNameGapLayerSpec(MAP_SOURCE_IDS.routes, ROUTE_ARROW_IMAGE_ID) as unknown as MapLibreLayerSpec, MAP_LAYER_IDS.routeArrow);
      }
      map.setLight?.(rideLight(lighting.light, wetSky()));
      if (rideLayout.length === 0) {
        for (const { id, property, value } of rideRoadLayout(styleLayers)) {
          rideLayout.push({ id, property, value: styleLayers.find(layer => layer.id === id)?.layout?.[property] });
          map.setLayoutProperty?.(id, property, value);
        }
      }
      for (const { id, property, value } of rideLandPaint(map.getStyle?.()?.layers ?? [], basemapLook, hour, leaves)) {
        const key = `${id}|${property}`;
        if (!rideRepainted.has(key)) rideRepainted.set(key, { id, property, value: map.getPaintProperty?.(id, property) });
        map.setPaintProperty?.(id, property, value);
      }
      for (const id of rideQuiet) if (map.getLayer(id) !== undefined) map.setLayoutProperty?.(id, "visibility", "visible");
      rideQuiet = quietOnRide(styleLayers, terrainOn).filter((id) => map.getLayer(id) !== undefined);
      for (const id of rideQuiet) map.setLayoutProperty?.(id, "visibility", "none");
      if (map.getLayer(HILLSHADE_LAYER_ID) !== undefined) map.setLayoutProperty?.(HILLSHADE_LAYER_ID, "visibility", "none");
      // The style does not list our own trees and roofs; the buildings beside them it does.
      const run = terrainOn ? groundInOneRun(map.getStyle?.()?.layers ?? [], BUILDING_EXTRUSION_LAYER_ID) : null;
      if (run !== null) {
        for (const { id } of run.moves) map.moveLayer(id, run.under);
        if (rideMoved.length === 0) rideMoved = run.moves;
      }
      // The far end of the map dissolves into this hour's air (map.css).
      container.style.setProperty("--og-ride-air", String((wetSky() ? rideSky(lighting.sky, basemapLook, lighting.tone, true) : lighting.sky)["horizon-color"]));
      // With the hills up the sky is real, and the map runs all the way to it.
      if (terrainOn) container.style.setProperty("--og-ride-fade", "none");
      else container.style.removeProperty("--og-ride-fade");
      applySunLighting(map);
      container.setAttribute("data-ride-scenery", lighting.tone);
    } catch {
      // Scenery, not a fact the rider steers by: the map keeps drawing without it.
    }
  }

  /**
   * While riding, the basemap's own POI labels are hidden except gas stations;
   * leaving the ride (or a style reset) puts the style's filters back. Applied
   * only when the answer changes, so the 1 Hz ride scene does not walk the style.
   */
  let rideDeclutterApplied: boolean | null = null;
  const rideDeclutterOriginals = new Map<string, unknown>();
  function syncRideDeclutter(current: HostAttempt, ride: boolean): void {
    if (rideDeclutterApplied === ride) return;
    const { map } = current;
    if (map.setFilter === undefined) return;
    try {
      if (ride) {
        for (const target of declutterTargets(map.getStyle?.()?.layers ?? [])) {
          if (!rideDeclutterOriginals.has(target.id)) rideDeclutterOriginals.set(target.id, target.original);
          map.setFilter(target.id, gasOnlyFilter(rideDeclutterOriginals.get(target.id)));
        }
      } else {
        for (const [id, original] of rideDeclutterOriginals) {
          if (map.getLayer(id) !== undefined) map.setFilter(id, original);
        }
        rideDeclutterOriginals.clear();
      }
      rideDeclutterApplied = ride;
    } catch {
      // A basemap whose labels cannot be filtered keeps them: clutter, not a failure.
    }
  }

  /**
   * Map first (owner, 2026-11-12): while a ride is on the map, the discovery
   * layers (twisty roads, gravel, road history) step back to a third of their
   * strength, and rider-picked ride lines leave, so the ride and its choices are
   * what the eye finds — on the planner and on the handlebar screen alike.
   * They come back in full as soon as the ride is cleared. A reloaded style
   * re-adds the layers at full strength, so the dim is re-checked per sync
   * against what the style actually holds.
   */
  const rideFocusOriginals = new Map<string, unknown>();
  /** A ride is on the map, planning or on the handlebar screen (2026-12-03: both). */
  function rideFocused(scene: MapScene): boolean {
    return scene.routes.some((route) => route.state === "selected" && isDrawableRoute(route));
  }
  function syncRideFocusDim(current: HostAttempt, scene: MapScene): void {
    const { map } = current;
    if (map.setPaintProperty === undefined) return;
    const focused = rideFocused(scene);
    try {
      for (const change of rideFocusChanges(map.getStyle?.()?.layers ?? [], focused, rideFocusOriginals)) {
        map.setPaintProperty(change.id, change.property, change.value);
      }
    } catch {
      // Cosmetic only: the layers stay at full strength.
    }
    basemapRoadsRideShown = focused;
    basemapRoadsRiding = scene.mode === "ride";
    applySatelliteRoads(map);
  }

  /** The step from one fix to the next that the arrow and the camera are both in. */
  let glide: { readonly to: Coordinate; readonly startedAt: number; readonly ms: number } | null = null;

  /** How long to take to `to`. The first of the two to ask starts the clock, the other joins it. */
  function glideFor(to: Coordinate): number {
    const at = performance.now();
    if (glide !== null && glide.to.lat === to.lat && glide.to.lon === to.lon) {
      return Math.max(GLIDE_LEAST_MS, glide.startedAt + glide.ms - at);
    }
    const wait = glide === null ? null : at - glide.startedAt;
    // A long wait is a stop, not a slow phone: the next glide is an ordinary one.
    const ms = wait === null || wait > GLIDE_MOST_MS ? GLIDE_FIRST_MS : Math.max(GLIDE_LEAST_MS, wait * GLIDE_STRETCH);
    glide = { to, startedAt: at, ms };
    return ms;
  }

  type PuckSpot = NonNullable<MapScene["riderPosition"]>;
  /** The arrow over the map, and the step it is in: from one fix to the next, on the camera's clock. */
  let marker: PuckMarker | null = null;
  let puckStep: { readonly from: PuckSpot; readonly to: PuckSpot; readonly turn: number; readonly startedAt: number; readonly ms: number } | null = null;
  /** Where the arrow last stood: what the next step starts from, as the camera starts from its last frame. */
  let puckDrawn: PuckSpot | null = null;
  let puckFrame: number | null = null;
  /** Where on the screen the last follow frame meant the rider to be, where they were last drawn, and what was added to make up for it. */
  let puckAim: { readonly y: number; readonly drift: number; readonly at: number; drawn: number | null } | null = null;

  function stopPuck(): void {
    if (puckFrame !== null) cancelAnimationFrame(puckFrame);
    puckFrame = null;
  }

  /**
   * Starts a step from the last thing drawn, not from where the clock says the
   * arrow should be by now: a new fix keeps the phone busy for some frames, and
   * the camera loses that time too.
   */
  function stepPuck(to: PuckSpot, ms: number): void {
    const from = puckDrawn ?? to;
    puckStep = { from, to, turn: (((to.heading ?? 0) - (from.heading ?? 0) + 540) % 360) - 180, startedAt: performance.now(), ms };
  }

  function puckNow(): PuckSpot | null {
    if (puckStep === null) return null;
    const { from, to, turn, startedAt, ms } = puckStep;
    const part = ms === 0 ? 1 : Math.min(1, (performance.now() - startedAt) / ms);
    if (part === 1) return to;
    return {
      ...to,
      coordinate: {
        lat: from.coordinate.lat + (to.coordinate.lat - from.coordinate.lat) * part,
        lon: from.coordinate.lon + (to.coordinate.lon - from.coordinate.lon) * part,
      },
      heading: ((from.heading ?? 0) + turn * part + 360) % 360,
    };
  }

  /** Puts the arrow where the rider is on the map as it stands this very frame. */
  function placePuck(): void {
    const spot = puckNow();
    const map = attempt?.map;
    if (marker === null || spot === null || map === undefined) return;
    puckDrawn = spot;
    const { lon, lat } = spot.coordinate;
    const [southWest, northEast] = map.getBounds().toArray();
    // A tilted map also has an answer for what is behind it.
    if (southWest === undefined || northEast === undefined || lon < southWest[0] || lon > northEast[0] || lat < southWest[1] || lat > northEast[1]) {
      marker.hide();
      return;
    }
    const at = map.project([lon, lat]);
    if (puckAim !== null) puckAim.drawn = at.y;
    marker.place({ ...at, turn: (spot.heading ?? 0) - (map.getBearing?.() ?? 0), pitch: map.getPitch?.() ?? 0, strong: spot.confidence === "good" });
  }

  /** Riding, with a direction: the arrow lies over the map. Anything else is the map's own dot. */
  function arrowOverMap({ mode, riderPosition }: MapScene): boolean {
    return mode === "ride" && riderPosition != null && riderPosition.heading != null && riderPosition.confidence !== "stale";
  }

  function syncPuck(current: HostAttempt, scene: MapScene): void {
    stopPuck();
    const target = scene.riderPosition ?? null;
    const pinned = arrowOverMap(scene);
    current.map.getSource(MAP_SOURCE_IDS.riderPosition)?.setData(riderPositionFeatureCollection(scene, pinned));
    if (target === null || !pinned) {
      puckStep = null;
      puckDrawn = null;
      marker?.hide();
      return;
    }
    if (marker === null) {
      marker = createPuckMarker(current.map.getCanvasContainer());
      marker.paint(palette);
    }
    const glides = puckDrawn !== null && latestFollow !== null && !openingOnFollow && options.reducedMotion !== true
      && typeof requestAnimationFrame === "function" && document.visibilityState !== "hidden"
      && haversine(puckDrawn.coordinate, target.coordinate) <= GLIDE_FAR_METERS;
    stepPuck(target, glides ? glideFor(target.coordinate) : 0);
    placePuck();
    if (!glides) return;
    const step = (): void => {
      puckFrame = null;
      if (disposed || attempt !== current || puckStep === null) return;
      placePuck();
      if (performance.now() - puckStep.startedAt < puckStep.ms) puckFrame = requestAnimationFrame(step);
    };
    puckFrame = requestAnimationFrame(step);
  }

  function openingData(map: MapLibreMap, scene: MapScene) {
    const { clientWidth: width, clientHeight: height } = container;
    const padding = measuredInsets && clampInsetsToViewport(measuredInsets, { width, height });
    const frame = {
      left: padding?.left ?? 0, top: padding?.top ?? 0,
      right: width - (padding?.right ?? 0), bottom: height - (padding?.bottom ?? 0),
    };
    return routeFeatureCollection({
      ...scene, routes: layoutOpening(scene.routes, point => map.project(point), frame, map.getZoom?.() ?? 7),
    });
  }

  function syncScene(current: HostAttempt, scene: MapScene): void {
    syncRideDeclutter(current, scene.mode === "ride");
    const plan = planSceneSync(current.fingerprints, scene);
    current.fingerprints = plan.fingerprints;
    // Guarded exactly like the layer table: a renderer failure here is reported
    // on the surface instead of leaving the scene half-applied and silent.
    try {
      addSources(current.map);
    } catch {
      recordError({ kind: "source", detail: "sources" });
    }
    addOverlayLayers(current.map);
    syncRideFocusDim(current, scene);
    const parts: readonly [string, boolean][] = [
      [MAP_SOURCE_IDS.routes, plan.routes],
      [MAP_SOURCE_IDS.points, plan.points],
      [MAP_SOURCE_IDS.avoidAreas, plan.avoidAreas],
      [MAP_SOURCE_IDS.avoidPreview, plan.avoidPreview],
      [MAP_SOURCE_IDS.roadSpans, plan.roadSpans],
      [MAP_SOURCE_IDS.roadSpanPreview, plan.roadSpanPreview],
      [MAP_SOURCE_IDS.sketch, plan.sketch],
      [MAP_SOURCE_IDS.sketchDraft, plan.sketchDraft],
      [MAP_SOURCE_IDS.changedSpan, plan.changedSpan],
      [MAP_SOURCE_IDS.places, plan.places],
      [MAP_SOURCE_IDS.infoLayers, plan.infoLayers],
      [MAP_SOURCE_IDS.scrubMarker, plan.scrubMarker],
      [MAP_SOURCE_IDS.turn, plan.turn],
    ];
    for (const [sourceId, changed] of parts) {
      if (!changed) continue;
      const data = scene.showcase && sourceId === MAP_SOURCE_IDS.routes
        ? openingData(current.map, scene) : sourceData(sourceId, scene);
      current.map.getSource(sourceId)?.setData(data);
      if (PLANNING_SOURCES.has(sourceId)) hideWhenEmpty(current.map, overlayLayers(palette), sourceId, data);
    }
    // A ride that starts or ends changes the mark without a new fix.
    if (plan.riderPosition || arrowOverMap(scene) !== (puckStep !== null)) syncPuck(current, scene);
    syncTrafficFlow(current.map, scene.infoLayers?.trafficFlowTiles ?? null);
    syncRasterOverlays(current.map, scene.infoLayers?.overlays ?? []);
    syncRadarTiles(current.map, scene.infoLayers?.radarTiles ?? null);
    syncLayerRasters(current.map, scene);
    syncWindDrift(current.map, scene);
    applyTerrain(current.map);
    applyRideScenery(current.map, scene.mode === "ride");
    syncNamedPlaces(current.map, scene.mode === "ride");
    syncPlacesAtTurn(current.map, scene.mode === "ride" && scene.turnClose === true);
    clearTreesFromRoad(scene);
    armChangedSpanExpiry(current, scene.changedSpan ?? null);
    publishScene(scene);
  }

  /**
   * Honours the changed-span deadline the scene itself carries (05 §12).
   *
   * The emphasis is bounded, and the bound belongs here as well as in the surface:
   * a surface that is late (a backgrounded tab, a busy main thread) must not be
   * able to leave a highlight on the map that claims a change the rider already
   * scrolled past. When the deadline passes the source is emptied, the attribute is
   * retracted and the attempt's fingerprints are dropped — so a scene that still
   * carries the span is drawn again rather than mistaken for `already drawn`.
   */
  function armChangedSpanExpiry(current: HostAttempt, span: ChangedSpanScene | null): void {
    if (changedSpanExpiry !== null) {
      clearTimeout(changedSpanExpiry);
      changedSpanExpiry = null;
    }
    if (span === null || span.untilIso === undefined) return;
    const deadline = Date.parse(span.untilIso);
    if (Number.isNaN(deadline)) return;
    changedSpanToken += 1;
    const token = changedSpanToken;
    changedSpanExpiry = setTimeout(() => {
      changedSpanExpiry = null;
      // A newer scene (with or without an emphasis) owns the drawing now.
      if (token !== changedSpanToken || disposed) return;
      current.fingerprints = null;
      try {
        current.map.getSource(MAP_SOURCE_IDS.changedSpan)?.setData(EMPTY_FEATURES);
      } catch {
        // The emphasis is the renderer's, not the data's: a renderer that cannot
        // take the update reports its own failure through `data-map-error`.
      }
      sceneReport = { ...sceneReport, changedSpan: 0 };
      writeSceneAttribute();
    }, Math.max(0, deadline - Date.now()));
  }

  function applyGestures(map: MapLibreMap, tool: PointerTool): void {
    const native = needsNativeGestures(tool);
    const canvas = map.getCanvas();
    canvas.style.cursor = native ? "" : "crosshair";
    map.getCanvasContainer().setAttribute("data-og-drawing", native ? "false" : "true");
    syncRouteDetailVisibility(map);
    if (native) {
      map.dragPan?.enable();
      map.boxZoom?.enable();
      map.doubleClickZoom?.enable();
    } else {
      map.dragPan?.disable();
      map.boxZoom?.disable();
      map.doubleClickZoom?.disable();
    }
    setTwoFingerTouchPan(map.dragPan?._touchPan, tool === "sketch");
  }

  /**
   * Shows or hides the route's surface band and direction arrows for the tool in
   * the rider's hand (see {@link routeDetailVisible}).
   *
   * Cosmetic and independent of the scene: a renderer that refuses the property
   * change leaves the annotation drawn, which is better than the map failing, so
   * the failure is not reported as a layer error.
   */
  function syncRouteDetailVisibility(map: MapLibreMap): void {
    const visible = routeDetailVisible(interaction.activeTool);
    for (const layerId of ROUTE_DETAIL_LAYER_IDS) {
      if (map.getLayer(layerId) === undefined) continue;
      try {
        map.setLayoutProperty?.(layerId, "visibility", visible ? "visible" : "none");
      } catch {
        // Cosmetic only; the rider still has the route line.
      }
    }
  }

  function handleInteraction(event: InteractionEvent): readonly InteractionEffect[] {
    const before = interaction;
    if (event.type === "pointer-down" && before.activePointers?.some((id) => id !== event.pointerId)) multiPointer = true;
    const result = reduceInteraction(interaction, event);
    interaction = result.state;
    if (multiPointer && interaction.activePointers?.length === 0) {
      quietUntil = performance.now() + GESTURE_QUIET_MS;
      multiPointer = false;
    }
    if (interaction.ownership === null || interaction.ownership.moved ||
        interaction.ownership.longPressed || (interaction.longPressEnabled === false && pendingPin === null)) clearHold();
    if (event.type === "pointer-down" && before.ownership === null &&
        interaction.ownership !== null &&
        (interaction.ownership.tool === "pan" || interaction.ownership.routePress) &&
        (interaction.longPressEnabled !== false || pendingPin !== null)) {
      const pin = pendingPin;
      clearHold();
      pendingPin = pin;
      const holdMs = pin === null || pin.kind === "route" ? LONG_PRESS_MS : PIN_HOLD_MS;
      const started = performance.now();
      const timeout = (): void => {
        const elapsedMs = performance.now() - started;
        // Browser timers can wake a fraction early. Keep the hold boundary
        // exact rather than silently losing that rider's hold.
        if (elapsedMs < holdMs) {
          holdTimer = setTimeout(timeout, holdMs - elapsedMs);
          return;
        }
        holdTimer = null;
        if (pin !== null) {
          const owner = interaction.ownership;
          if (owner === null || owner.pointerId !== event.pointerId || owner.moved) return;
          pendingPin = null;
          gestureScoped = true;
          interaction = { ...interaction, activeTool: "point-drag", ownership: { ...owner, tool: "point-drag" } };
          if (attempt !== null) applyGestures(attempt.map, "point-drag");
          emit({ type: "pointer-down", pointerId: owner.pointerId, coordinate: owner.origin, ref: pin });
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            try { navigator.vibrate(8); } catch { /* Haptics are optional. */ }
          }
          return;
        }
        handleInteraction({ type: "hold-timeout", pointerId: event.pointerId, elapsedMs });
      };
      holdTimer = setTimeout(timeout, holdMs);
    }
    for (const effect of result.effects) {
      if (effect.type !== "long-press" || attempt === null || disposed) continue;
      const map = attempt.map;
      const [x, y] = pixelAt(map, { clientX: effect.pixel.x, clientY: effect.pixel.y });
      const pixel = { x, y };
      const ref = grabAt(map, pixel);
      if (before.ownership?.routePress) emit({ type: "gesture-cancel" });
      if (ref?.kind === "route" && ref.routeId === latestScene?.selectedRouteId) {
        emit({ type: "object-click", coordinate: effect.coordinate, ref, source: "long-press", pixel });
      } else {
        const layers = INFO_HIT_LAYERS.filter((id) => map.getLayer(id) !== undefined);
        const box: [[number, number], [number, number]] = [[pixel.x - 8, pixel.y - 8], [pixel.x + 8, pixel.y + 8]];
        const hits = layers.length === 0 ? [] : map.queryRenderedFeatures(box, { layers });
        const authority = latestScene?.infoLayers?.features.find((feature) =>
          feature.id.startsWith("authority:") &&
          (feature.layerId === "mvum" || feature.layerId === "work-zones") &&
          hits.some((hit) => hit.properties?.["id"] === feature.id));
        emit({ type: "map-long-press", coordinate: effect.coordinate,
          pixel: { x: pixel.x, y: pixel.y }, authorityFeatureId: authority?.id ?? null });
      }
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try { navigator.vibrate(8); } catch { /* Haptics are optional. */ }
      }
    }
    if (interaction.activeTool !== before.activeTool) {
      const current = attempt;
      if (current !== null) applyGestures(current.map, interaction.activeTool);
    }
    // A cancellation is reported, never guessed at: the workspace drops what it
    // was previewing and commits nothing (05 §4).
    if (interaction.lastCancel !== null && interaction.lastCancel !== before.lastCancel) {
      const reason = interaction.lastCancel;
      emit({ type: "gesture-cancel" });
      // A gesture-scoped tool (a press that grabbed a point, see `onPointerDown`)
      // only ever existed for the gesture that just died, so it goes back to the
      // neutral tool — except when the cancellation *was* a tool change, in which
      // case the rider's tool is the one that must survive.
      if (gestureScoped) {
        gestureScoped = false;
        if (reason !== "tool-change") {
          handleInteraction({ type: "tool-change", tool: "pan" });
        }
      }
    }
    return result.effects;
  }

  /** Every hit-test layer the renderer currently draws, in priority order. */
  function hitLayers(map: MapLibreMap): readonly string[] {
    return HIT_LAYER_IDS.filter((layerId) => map.getLayer(layerId) !== undefined);
  }

  /**
   * What a press picks up with a finger-sized box: the nearest authored pin
   * within {@link GRAB_RADIUS_PX}, else the selected route line within
   * {@link ROUTE_GRAB_RADIUS_PX}, else `null`.
   */
  function grabAt(map: MapLibreMap, pixel: { readonly x: number; readonly y: number }): MapObjectRef | null {
    const pointLayers = GRAB_POINT_LAYER_IDS.filter((layerId) => map.getLayer(layerId) !== undefined);
    if (pointLayers.length > 0) {
      const box: [[number, number], [number, number]] = [
        [pixel.x - GRAB_RADIUS_PX, pixel.y - GRAB_RADIUS_PX],
        [pixel.x + GRAB_RADIUS_PX, pixel.y + GRAB_RADIUS_PX],
      ];
      const hits = map.queryRenderedFeatures(box, { layers: pointLayers });
      if (hits.length > 0) {
        const coordinate = map.unproject([pixel.x, pixel.y]);
        const intent = resolveIntent(hits, { lon: coordinate.lng, lat: coordinate.lat });
        if (intent.type === "object-click") return intent.ref;
        if (intent.type === "overlap-click") return intent.candidates[0] ?? null;
      }
    }
    const selected = latestScene?.selectedRouteId ?? null;
    const routeLayers = [MAP_LAYER_IDS.routeSelected, MAP_LAYER_IDS.routeCasing].filter((layerId) => map.getLayer(layerId) !== undefined);
    if (selected === null || routeLayers.length === 0) return null;
    const box: [[number, number], [number, number]] = [
      [pixel.x - ROUTE_GRAB_RADIUS_PX, pixel.y - ROUTE_GRAB_RADIUS_PX],
      [pixel.x + ROUTE_GRAB_RADIUS_PX, pixel.y + ROUTE_GRAB_RADIUS_PX],
    ];
    const onLine = map
      .queryRenderedFeatures(box, { layers: routeLayers })
      .some((hit) => hit.properties?.["id"] === selected);
    return onLine ? { kind: "route", routeId: selected as never } : null;
  }

  /** The one selectable object under a coordinate, or `null` for the surface. */
  function objectAt(
    map: MapLibreMap,
    coordinate: { readonly lon: number; readonly lat: number },
  ): MapObjectRef | null {
    const pixel = map.project([coordinate.lon, coordinate.lat]);
    const intent = resolveIntent(
      map.queryRenderedFeatures([pixel.x, pixel.y], { layers: hitLayers(map) }),
      coordinate,
    );
    return intent.type === "object-click" ? intent.ref : null;
  }

  /** Places stay outside object resolution and cannot steal a drawing pointer. */
  function placeAt(
    map: MapLibreMap,
    coordinate: { readonly lon: number; readonly lat: number },
  ): PlaceId | null {
    const pixel = map.project([coordinate.lon, coordinate.lat]);
    const layers = PLACE_HIT_LAYERS.filter((layerId) => map.getLayer(layerId) !== undefined);
    const hits = map.queryRenderedFeatures([pixel.x, pixel.y], { layers });
    const id = hits.find((hit) => typeof hit.properties?.["id"] === "string")?.properties?.["id"];
    return typeof id === "string" ? (id as PlaceId) : null;
  }

  /** The base map's own name under a tap: a town, a park, a summit or a business. */
  function labelAt(map: MapLibreMap, pixel: { readonly x: number; readonly y: number }): Extract<MapIntent, { type: "map-click" }>["label"] | null {
    const hits = map.queryRenderedFeatures([[pixel.x - 6, pixel.y - 6], [pixel.x + 6, pixel.y + 6]]);
    for (const { layer, sourceLayer, geometry, properties } of hits) {
      if (layer.type !== "symbol" || geometry?.type !== "Point" || !NAMED_SOURCE_LAYERS.has(sourceLayer ?? "")) continue;
      if (NAMES_AN_AREA.has(String(properties?.["class"] ?? properties?.["kind"]))) continue;
      const name = properties?.["name:en"] ?? properties?.["name_en"] ?? properties?.["name"];
      const [lon, lat] = Array.isArray(geometry.coordinates) ? geometry.coordinates as readonly unknown[] : [];
      if (typeof name !== "string" || name === "" || typeof lon !== "number" || typeof lat !== "number") continue;
      const { x, y } = map.project([lon, lat]);
      return { name, at: { lon, lat }, pixel: { x, y } };
    }
    return null;
  }

  /** The map-layer feature under a tap, with a finger-sized box around it. */
  function infoFeatureAt(
    map: MapLibreMap,
    coordinate: { readonly lon: number; readonly lat: number },
  ): string | null {
    const layers = INFO_HIT_LAYERS.filter((layerId) => map.getLayer(layerId) !== undefined);
    if (layers.length === 0) return null;
    const pixel = map.project([coordinate.lon, coordinate.lat]);
    const box: [[number, number], [number, number]] = [[pixel.x - 8, pixel.y - 8], [pixel.x + 8, pixel.y + 8]];
    const hits = map.queryRenderedFeatures(box, { layers });
    // Rider-picked lines are off the map while a ride is shown (ride-focus-dim):
    // a line the rider cannot see must not answer their tap.
    const hidden = latestScene !== null && rideFocused(latestScene) ? "rider-picked" : null;
    const id = hits.find((hit) => typeof hit.properties?.["id"] === "string" && hit.properties?.["layerId"] !== hidden)?.properties?.["id"];
    return typeof id === "string" ? id : null;
  }

  function onMouseMove(payload: unknown): void {
    const current = attempt;
    if (current === null || !needsNativeGestures(interaction.activeTool)) return;
    const point = (payload as { readonly point?: { readonly x?: unknown; readonly y?: unknown } } | null)
      ?.point;
    if (typeof point?.x !== "number" || typeof point.y !== "number") return;
    const layers = PLACE_SYMBOL_LAYERS.filter((layerId) => current.map.getLayer(layerId) !== undefined);
    const hits = current.map.queryRenderedFeatures([point.x, point.y], { layers });
    const hasPlace = hits.some((hit) => typeof hit.properties?.["id"] === "string");
    // A pin or the selected line under the mouse says it can be dragged.
    const grabbable = !hasPlace && interaction.activeTool === "pan" && grabAt(current.map, { x: point.x, y: point.y }) !== null;
    current.map.getCanvas().style.cursor = hasPlace ? "pointer" : grabbable ? "grab" : "";
  }

  function onPointerDown(event: PointerEvent): void {
    const current = attempt;
    if (current === null) return;
    if (event.button !== 0 && event.button !== 2) return;
    if (event.button === 2 && interaction.activeTool !== "pan") return;
    const map = current.map;
    if (interaction.ownership !== null || interaction.activePointers?.some((id) => id !== event.pointerId)) {
      // A second finger also cancels a scoped pin drag before it can commit.
      if (gestureScoped && interaction.ownership?.pointerId !== event.pointerId) {
        handleInteraction({ type: "tool-change", tool: "pan" });
      }
      handleInteraction({ type: "pointer-down", pointerId: event.pointerId, button: event.button, pointerType: event.pointerType,
        coordinate: coordinateAt(map, event), pixel: pixelOf(event) });
      map.getCanvasContainer().setPointerCapture?.(event.pointerId);
      return;
    }
    const canvasContainer = map.getCanvasContainer();
    const coordinate = coordinateAt(map, event);
    const pixel = pixelOf(event);
    // What the press grabbed is decided here, at press time, by the renderer's
    // own hit test: a release cannot be asked which object it started on, and the
    // workspace may not query the renderer (05 §4).
    clearHold();
    // The box finds the pin a glove meant to grab. Touch still starts as pan;
    // only a stationary hold claims the marker and disables native panning.
    const stoppingCamera = map.isMoving?.() === true;
    if (stoppingCamera) map.stop?.();
    // The pen always draws: a map still gliding from the last pinch stops under it, and the line starts there.
    const consumed = interaction.activeTool !== "sketch" && (stoppingCamera || performance.now() < quietUntil);
    // Renderer queries are canvas-relative; gesture distances remain in client
    // pixels. Mixing them can miss the pin and grab the line beneath it instead.
    const [x, y] = pixelAt(map, event);
    const grabbed = !consumed && interaction.activeTool === "pan" ? grabAt(map, { x, y }) : null;
    const ref = consumed ? null : grabbed ?? objectAt(map, coordinate);
    pressedRef = ref;
    if (event.button === 0 && event.pointerType === "touch" && interaction.activeTool === "pan" && isDraggablePointRef(ref)) pendingPin = ref;
    // The selected line is grabbed only by a deliberate hold (LONG_PRESS_MS) of
    // any pointer; a press that moves first is a pan, never a reshape (QA-19).
    if (event.button === 0 && interaction.activeTool === "pan" && ref?.kind === "route" &&
        latestScene !== null && ref.routeId === latestScene.selectedRouteId) pendingPin = ref;
    // A mouse or pen press on an authored point immediately claims the marker.
    // The scope lasts one gesture; the rider still holds the neutral tool after it.
    // A mouse or pen press on the selected route line drags the line itself.
    if (event.button === 0 && interaction.activeTool === "pan" && isDraggablePointRef(ref) && event.pointerType !== "touch") {
      gestureScoped = true;
      handleInteraction({ type: "tool-change", tool: "point-drag" });
    }
    handleInteraction({
      type: "pointer-down",
      timeMs: performance.now(),
      button: event.button,
      pointerType: event.pointerType,
      pointerId: event.pointerId,
      coordinate,
      pixel,
    });
    if (consumed) {
      // Keep this pointer tracked for a later pinch, but give it no release outcome.
      clearHold();
      interaction = { ...interaction, ownership: null, contextMenuSuppressed: true };
    }
    // The pointer stream belongs to a drawing tool only (05 §4): a pan is a camera
    // gesture, so a `pan` press emits nothing at all — there is no owner to
    // forward it to, and a `pointer-down` for pan would announce a stream the
    // contract never promised.
    //
    // Capture is a different question from the stream, and every owned gesture
    // asks for it: it is how the release is *received*, so a pan that wanders off
    // the canvas still ends. Without it the machine would keep ownership forever
    // and ignore the next press.
    if (interaction.ownership !== null && typeof canvasContainer.setPointerCapture === "function") {
      // Pointer capture is not universally implemented (jsdom, an old DOM shim);
      // an environment without it still streams while the pointer is over the
      // canvas.
      canvasContainer.setPointerCapture(event.pointerId);
    }
    if (gestureControlsPointer(interaction)) {
      const slackMeters = interaction.activeTool !== "sketch" ? Number.NaN
        : metersPerPixelAt(map.getZoom?.() ?? Number.NaN, coordinate.lat) * (event.pointerType === "touch" ? SKETCH_FINGER_PIXELS : SKETCH_POINTER_PIXELS);
      emit({ type: "pointer-down", pointerId: event.pointerId, coordinate, ref, ...(Number.isFinite(slackMeters) ? { slackMeters } : {}) });
    }
  }

  function onPointerMove(event: PointerEvent): void {
    const current = attempt;
    if (current === null) return;
    const drawing = gestureControlsPointer(interaction);
    if (interaction.ownership === null || interaction.ownership.pointerId !== event.pointerId) {
      return;
    }
    const coordinate = coordinateAt(current.map, event);
    handleInteraction({
      type: "pointer-move",
      pointerId: event.pointerId,
      coordinate,
      pixel: pixelOf(event),
    });
    if (drawing && !interaction.ownership?.longPressed) emit({ type: "pointer-move", pointerId: event.pointerId, coordinate });
  }

  function onPointerUp(event: PointerEvent): void {
    const current = attempt;
    const ownership = interaction.ownership;
    if (current === null) return;
    if (ownership === null || ownership.pointerId !== event.pointerId) {
      handleInteraction({ type: "pointer-up", pointerId: event.pointerId,
        coordinate: coordinateAt(current.map, event), pixel: pixelOf(event) });
      return;
    }
    const coordinate = coordinateAt(current.map, event);
    const pixel = pixelOf(event);
    const drawing = gestureControlsPointer(interaction);
    // Captured before the machine clears the gesture: an unmoved release of a
    // *gesture-scoped* tool is still the rider's tap (see below), and the
    // threshold is measured in CSS pixels (05 §4), never by geography.
    const moved = ownership.moved || exceedsTapThreshold(ownership.originPixel, pixel);
    const wasScoped = gestureScoped;
    const effects = handleInteraction({
      type: "pointer-up",
      timeMs: performance.now(),
      pointerId: event.pointerId,
      coordinate,
      pixel,
    });
    // A pen touch that never left its tap radius is not a stroke: nothing is drawn or replanned.
    // A held line released without moving drags nothing, so it must not replan.
    const idleHold = !moved && (ownership.tool === "sketch" || (ownership.tool === "point-drag" && pressedRef?.kind === "route"));
    if (drawing && !ownership.longPressed) emit(idleHold ? { type: "gesture-cancel" } : { type: "pointer-up", pointerId: event.pointerId, coordinate });
    for (const effect of effects) {
      if (effect.type === "tap" && performance.now() >= quietUntil) tapAt(current.map, coordinate, !drawing);
      else if (effect.type === "commit-gesture") {
        // The machine committed a drawing gesture: this is the one and only
        // commit point of a drag, and it can never also be a tap (05 §4).
        emit({ type: "gesture-commit", tool: effect.tool, geometry: effect.geometry });
      }
    }
    if (wasScoped) {
      gestureScoped = false;
      handleInteraction({ type: "tool-change", tool: "pan" });
      // The rider's tool was `pan` all along, and a release without movement is a
      // tap for that tool — the same release the machine would have turned into a
      // tap had the press not grabbed a marker. Without this, tapping a marker to
      // select it would author nothing at all.
      // The renderer temporarily armed `point-drag`, so this release belonged to
      // a drawing owner even though the rider's neutral tool is restored above.
      if (!moved && !ownership.longPressed && performance.now() >= quietUntil &&
          (ownership.pressedAt === undefined || performance.now() - ownership.pressedAt <= TAP_MAX_MS)) {
        if (pressedRef !== null) emit({ type: "object-click", coordinate, ref: pressedRef });
      } else if (!moved && pressedRef?.kind === "route") {
        // A held line released without moving is still the road menu.
        const { x, y } = attempt?.map.project([coordinate.lon, coordinate.lat]) ?? { x: 0, y: 0 };
        emit({ type: "object-click", coordinate, ref: pressedRef, source: "long-press", pixel: { x, y } });
      }
      pressedRef = null;
    }
  }

  /** One tap, resolved by hit-testing: surface, object, or the 05 §6 chooser. */
  function tapAt(
    map: MapLibreMap,
    coordinate: { lon: number; lat: number },
    allowPlace: boolean,
  ): void {
    if (allowPlace) {
      const placeId = placeAt(map, coordinate);
      if (placeId !== null) {
        emit({ type: "place-click", placeId, coordinate });
        return;
      }
      const featureId = infoFeatureAt(map, coordinate);
      if (featureId !== null) {
        emit({ type: "info-feature-click", featureId, coordinate });
        return;
      }
    }
    const pixel = map.project([coordinate.lon, coordinate.lat]);
    const hits = map.queryRenderedFeatures([pixel.x, pixel.y], {
      layers: hitLayers(map),
    });
    const intent = resolveIntent(hits, coordinate);
    if (intent.type === "map-click") {
      const near = choiceNear(map, pixel);
      if (near !== null) {
        emit({ type: "object-click", ref: near, coordinate });
        return;
      }
      const label = labelAt(map, pixel);
      if (label !== null) {
        emit({ ...intent, label });
        return;
      }
    }
    emit(intent);
  }

  /**
   * The one other ride whose line or tag is near a tap that hit nothing, so
   * picking a choice on the map does not need a pixel-perfect finger (PF-8).
   * The nearest ring that finds a choice decides; two choices there is too
   * close to call, and the tap stays a map tap.
   */
  function choiceNear(map: MapLibreMap, pixel: { readonly x: number; readonly y: number }): MapObjectRef | null {
    const selected = latestScene?.selectedRouteId ?? null;
    const layers = CHOICE_TAP_LAYER_IDS.filter((layerId) => map.getLayer(layerId) !== undefined);
    if (layers.length === 0) return null;
    for (const radius of CHOICE_TAP_RADII_PX) {
      const box: [[number, number], [number, number]] = [[pixel.x - radius, pixel.y - radius], [pixel.x + radius, pixel.y + radius]];
      const ids = new Set<string>();
      for (const hit of map.queryRenderedFeatures(box, { layers })) {
        const id = hit.properties?.["id"];
        if (typeof id === "string" && id !== selected) ids.add(id);
      }
      if (ids.size > 1) return null;
      const [id] = ids;
      if (id !== undefined) return { kind: "route", routeId: id as never };
    }
    return null;
  }

  /** Rider zoom/rotate/pitch releases need time to settle before placement (05 §4). */
  function onGestureEnd(payload: unknown): void {
    if ((payload as { readonly originalEvent?: unknown } | null)?.originalEvent != null) {
      quietUntil = performance.now() + GESTURE_QUIET_MS;
    }
  }

  function onContextMenu(event: MouseEvent): void {
    event.preventDefault();
    if (attempt === null) return;
    // Touch browsers synthesize this after a hold, sometimes after pointerup.
    // The timer owns touch; contextmenu is the mouse's alternate entry point.
    if ((event as PointerEvent).pointerType === "touch") return;
    handleInteraction({ type: "context-menu", coordinate: coordinateAt(attempt.map, event), pixel: pixelOf(event) });
  }

  function onPointerCancel(event: PointerEvent): void {
    // A cancelled pointer is not a release: it drops the gesture and emits
    // `gesture-cancel`, never a commit and never a tap (05 §4).
    handleInteraction({ type: "pointer-cancel", pointerId: event.pointerId });
  }

  function onLostCapture(event: PointerEvent): void {
    handleInteraction({ type: "lost-capture", pointerId: event.pointerId });
  }

  function onMoveStart(event: { readonly originalEvent?: unknown }): void {
    terrainFailed = false;
    if (event.originalEvent === undefined) return;
    // 05 §8: a rider pan/zoom suspends automatic fit until they ask for it back.
    riderTookCamera();
  }

  /**
   * Wheel and double-tap zooms animate the camera through `easeTo`, whose
   * `movestart` carries no `originalEvent`, so they read as a programmatic move
   * and a following ride camera snapped straight back. The DOM gesture itself
   * is unambiguous rider intent.
   */
  function onRiderZoomGesture(): void {
    riderTookCamera();
  }

  /**
   * The rider moved the map: whatever followed stops here, and what loads for
   * the screen hears about every move again (no follow-rate throttle).
   */
  function riderTookCamera(): void {
    latestFollow = null;
    riderHasCamera = true;
    puckAim = null;
    emit({ type: "camera-changed" });
  }

  /**
   * While the follow camera glides, MapLibre reports a drag late (after the
   * glide it interrupted), and one more follow step can land first. The
   * pointer itself is the fast, certain signal: a press that moves is a pan.
   */
  let followPan: { readonly pointerId: number; readonly x: number; readonly y: number } | null = null;
  function onFollowPanDown(event: PointerEvent): void {
    followPan = latestFollow === null ? null : { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function onFollowPanMove(event: PointerEvent): void {
    if (followPan === null || followPan.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - followPan.x, event.clientY - followPan.y) < FOLLOW_PAN_PX) return;
    followPan = null;
    if (latestFollow !== null) riderTookCamera();
  }
  function onFollowPanEnd(): void {
    followPan = null;
  }

  /** Two fingers on the map are a pinch or a rotate: rider intent, mid-glide too. */
  function onRiderPinch(event: TouchEvent): void {
    if (event.touches.length >= 2) riderTookCamera();
  }

  function onMoveEnd(): void {
    const current = attempt;
    if (current === null) return;
    // A flyover moves the camera every frame; the screen's places, layers and
    // sun only hear about where it lands (published once when it ends).
    if (stopFlyover !== null) return;
    current.viewportSettled = true;
    publishCamera(current.map);
    publishViewport(current.map);
    if (current.styleReady && latestScene?.showcase) {
      current.map.getSource(MAP_SOURCE_IDS.routes)?.setData(openingData(current.map, latestScene));
    }
    // A long pan changes the sun's angle over the ground now on screen.
    const centre = current.map.getCenter?.();
    if (
      centre !== undefined
      && (sunCentre === null
        || Math.abs(centre.lat - sunCentre.lat) >= SUN_PAN_DEGREES
        || Math.abs(centre.lng - sunCentre.lon) >= SUN_PAN_DEGREES)
    ) applySunLighting(current.map);
  }

  /** Publishes the camera while it moves, for the rider's instruments (05 §9). */
  function onCameraMove(): void {
    const current = attempt;
    if (current === null || disposed || stopFlyover !== null) return;
    publishCameraState(current.map);
  }

  // --- Load health, the watchdog, and bounded recovery --------------------

  /** Disarms one attempt's watchdog. */
  function clearWatchdog(current: HostAttempt): void {
    if (current.watchdog === null) return;
    clearTimeout(current.watchdog);
    current.watchdog = null;
  }

  /**
   * Arms the bounded watchdog for one attempt (4.0s).
   *
   * Two phases, one timer: until the style exists the bound covers a boot that
   * never happens (an aborted style fetch reports nothing of its own), and from
   * `style.load` it covers the data that never arrives. The first data the
   * renderer produces clears it and it is never re-armed, so it counts *up to the
   * first tiles* and never past them: a slow-but-working load cannot fail on it.
   *
   * A hidden page paints nothing, so its silence is not evidence. Rather than
   * declare a working map dead, the bound waits until the page is visible again.
   */
  function armWatchdog(current: HostAttempt, reason: MapErrorKind, delay: number): void {
    clearWatchdog(current);
    current.watchdog = setTimeout(() => {
      current.watchdog = null;
      if (disposed || attempt !== current) return;
      if (document.visibilityState === "hidden") {
        armWatchdog(current, reason, delay);
        return;
      }
      failAttempt(reason);
    }, delay);
  }

  /**
   * The renderer is drawing: the style loaded and it produced data.
   *
   * Reaching `ready` is the end of the *load* question, not an erasure of what is
   * still wrong with the map: a source that could not be added, or an overlay
   * layer that failed, stays on the 05 §22 channels. What the recovery does erase
   * is the failure of the renderer it replaced — see `createAttempt`.
   */
  function markReady(current: HostAttempt): void {
    if (disposed || attempt !== current || status.state === "ready") return;
    clearWatchdog(current);
    publishStatus({ state: "ready", reason: null });
    // OG-26: `load` and `idle` wait for *every* tile, so one tile that never
    // answers (a slow phone link, a hung request) kept "Loading map…" over a
    // map that was already drawing — forever. Once data has flowed, the veil
    // lifts after a short grace whether or not the last tile ever lands.
    if (current.paintFallback === null) {
      current.paintFallback = setTimeout(() => {
        current.paintFallback = null;
        markPainted(current);
      }, PAINT_FALLBACK_MS);
    }
  }

  /**
   * One renderer attempt has failed. Rebuild once, or say so (4.0s).
   *
   * The bound is the point: a load gets exactly one unattended rebuild, so a
   * renderer that cannot come up costs two attempts and then stops — no loop, and
   * never a blank map that nothing explains. A device that cannot produce a WebGL
   * context at all is reported straight away, because a second identical context
   * would fail in exactly the same way.
   */
  function failAttempt(reason: MapErrorKind, detail: string | null = null): void {
    if (disposed) return;
    recordError({ kind: reason, detail });
    // One bar can hold the first load for ever without a tile being asked for.
    if ((reason === "tile" || (attempt?.styleReady !== true && (reason === "style" || reason === "source")))) switchWithoutSignal();
    const recoverable = reason !== "webgl-unavailable" && automaticRetries < MAX_AUTOMATIC_RETRIES;
    if (!recoverable) {
      publishStatus({ state: "failed", reason });
      return;
    }
    automaticRetries += 1;
    publishStatus({ state: "retrying", reason });
    startAttempt();
  }

  /** The camera one attempt is showing, or `null` if it cannot answer. */
  function readCameraBounds(
    current: HostAttempt,
  ): readonly [readonly [number, number], readonly [number, number]] | null {
    try {
      const [southWest, northEast] = current.map.getBounds().toArray();
      if (southWest === undefined || northEast === undefined) return null;
      return [southWest, northEast];
    } catch {
      // A renderer whose context is gone may not answer; the replacement then
      // opens on the extent the workspace asked for.
      return null;
    }
  }

  function clampToMap(insets: MapInsets): MapInsets {
    measuredInsets = insets;
    return clampInsetsToViewport(insets, { width: container.clientWidth, height: container.clientHeight });
  }

  /**
   * The map changed size: the phone was turned, or the window was dragged.
   * The renderer hears of it a frame after the page does, so a fit asked for in
   * between was worked out for the old shape, and put the ride behind the panel
   * or zoomed out to half the country. Frame the same ground again for the new one.
   */
  function onMapResize(): void {
    const current = attempt;
    if (disposed || current === null || !current.styleReady || measuredInsets === null || riderHasCamera || stopFlyover !== null) return;
    const clamped = clampToMap(measuredInsets);
    if (latestFollow !== null) {
      latestFollow = { camera: latestFollow.camera, insets: clamped };
      // The turn card grew or shrank: move over to the new spot, on the clock of the glide under way.
      runFollow(current, latestFollow.camera, clamped, !openingOnFollow && glide !== null);
    } else if (latestFit !== null) {
      latestFit = { extent: latestFit.extent, insets: clamped };
      attributionOffset = clamped.bottom;
      placeAttribution();
      runFit(current, latestFit.extent, clamped);
    }
  }

  function runFit(current: HostAttempt, extent: MapExtent, fitInsets: MapInsets): void {
    if (disposed || attempt !== current) return;
    current.viewportSettled = false;
    current.map.fitBounds(
      [
        [extent.minLon, extent.minLat],
        [extent.maxLon, extent.maxLat],
      ],
      {
        padding: {
          top: fitInsets.top,
          right: fitInsets.right,
          bottom: fitInsets.bottom,
          left: fitInsets.left,
        },
        maxZoom: MAX_FIT_ZOOM,
        duration: options.reducedMotion === true ? 0 : FIT_DURATION_MS,
        // An overview after heading-up riding is flat and north-up, like a map.
        ...(followTilted ? { pitch: 0, bearing: 0 } : {}),
      },
    );
  }

  /**
   * The heading-up ride camera (DV-10). The rider is placed low in the part of
   * the map the chrome leaves open, so more of the road ahead shows. `offset`
   * rather than `padding`, because MapLibre keeps an eased padding and every
   * later fit would inherit it.
   */
  function runFollow(current: HostAttempt, camera: RideCamera, followInsets: MapInsets, animate: boolean): void {
    if (disposed || attempt !== current || current.map.easeTo === undefined) return;
    followTilted = true;
    const width = container.clientWidth;
    const height = container.clientHeight;
    const column = (inset: number): number => (inset > width * SIDE_COLUMN_SHARE ? inset : 0);
    const left = column(followInsets.left);
    const openWidth = Math.max(1, width - left - column(followInsets.right));
    const openHeight = Math.max(1, height - followInsets.top - followInsets.bottom);
    const room = Math.max(0, openWidth / 2 - 88);
    const x = left + openWidth / 2 + Math.min(room, Math.max(-room, camera.shift ?? 0)) - width / 2;
    const floor = height - followInsets.bottom;
    // A card that fills the screen still leaves the rider in the lower half of what is open.
    const aim = Math.max(floor - floor * (FOLLOW_RIDER_RISE + TURN_RIDER_RISE * (camera.approach ?? 0)), followInsets.top + openHeight / 2);
    // On a slope the ground under the rider is not at the height the camera was aimed at, and they drift up or
    // down the screen, once behind the strip. What the last glide missed by comes off the next one.
    const ran = puckAim !== null && terrainOn && animate && puckStep !== null && performance.now() - puckAim.at < DRIFT_STALE_MS;
    const missed = ran && puckAim?.drawn != null ? puckAim.drawn - puckAim.y : 0;
    const drift = !ran ? 0 : Math.min(MOST_DRIFT, Math.max(-MOST_DRIFT, puckAim!.drift - (Math.abs(missed) < 12 ? 0 : Math.min(40, Math.max(-40, missed * 0.5)))));
    puckAim = { y: aim, drift, at: performance.now(), drawn: null };
    const y = aim + drift - height / 2;
    const duration = !animate || options.reducedMotion === true ? 0 : glideFor(camera.center);
    // The camera starts from its last frame at this moment, so the arrow does too.
    if (puckStep !== null && puckStep.ms > 0 && puckStep.to.coordinate.lat === camera.center.lat && puckStep.to.coordinate.lon === camera.center.lon) stepPuck(puckStep.to, duration);
    current.map.easeTo({
      center: [camera.center.lon, camera.center.lat],
      zoom: camera.zoom,
      pitch: terrainOn ? camera.hillPitch : camera.pitch,
      ...(camera.bearing === null ? {} : { bearing: camera.bearing }),
      offset: [Math.round(x), Math.round(y)],
      duration,
      easing: (t: number): number => { keepAboveGround(current.map as GroundedMap); return t; },
      essential: true,
    });
  }

  /**
   * Unmounts one attempt: its listeners, its watchdog, its canvas and its child.
   *
   * The camera is read first, because the replacement should open where the rider
   * was rather than at the baseline region. The renderer's own teardown is guarded:
   * a renderer whose context is gone must not be able to block its replacement by
   * throwing out of `remove()`.
   */
  function teardownAttempt(current: HostAttempt | null): void {
    if (current === null) return;
    stopPuck();
    puckStep = null;
    puckDrawn = null;
    puckAim = null;
    marker?.remove();
    marker = null;
    // The arrows' drift loop belongs to this renderer: stop it before the map goes.
    stopWindDrift(null);
    for (const [setup, cleanup] of overlays) {
      try { cleanup?.(); } catch { /* the renderer is being discarded */ }
      overlays.set(setup, null);
    }
    clearWatchdog(current);
    if (current.paintFallback !== null) clearTimeout(current.paintFallback);
    current.paintFallback = null;
    const camera = readCameraBounds(current);
    if (camera !== null) restoredCamera = camera;
    const canvasContainer = current.map.getCanvasContainer();
    clearHold();
    canvasContainer.removeEventListener("contextmenu", onContextMenu);
    canvasContainer.removeEventListener("pointerdown", onPointerDown);
    canvasContainer.removeEventListener("pointermove", onPointerMove);
    canvasContainer.removeEventListener("pointerup", onPointerUp);
    canvasContainer.removeEventListener("pointercancel", onPointerCancel);
    canvasContainer.removeEventListener("lostpointercapture", onLostCapture);
    canvasContainer.removeEventListener("wheel", onRiderZoomGesture);
    canvasContainer.removeEventListener("dblclick", onRiderZoomGesture);
    canvasContainer.removeEventListener("touchstart", onRiderPinch);
    canvasContainer.removeEventListener("pointerdown", onFollowPanDown);
    canvasContainer.removeEventListener("pointermove", onFollowPanMove);
    canvasContainer.removeEventListener("pointerup", onFollowPanEnd);
    canvasContainer.removeEventListener("pointercancel", onFollowPanEnd);
    current.map.off("dragstart", onMoveStart as (payload: unknown) => void);
    current.map.off("mousemove", onMouseMove);
    current.map.off("style.load", onStyleLoad);
    current.map.off("load", onLoad);
    current.map.off("movestart", onMoveStart as (payload: unknown) => void);
    current.map.off("zoomstart", onMoveStart as (payload: unknown) => void);
    current.map.off("rotatestart", onMoveStart as (payload: unknown) => void);
    current.map.off("pitchstart", onMoveStart as (payload: unknown) => void);
    current.map.off("moveend", onMoveEnd);
    for (const event of ["zoomend", "rotateend", "pitchend"]) current.map.off(event, onGestureEnd);
    current.map.off("move", onCameraMove);
    current.map.off("move", placePuck);
    current.map.off("resize", placePuck);
    current.map.off("resize", onMapResize);
    current.map.off("error", onMapError);
    current.map.off("sourcedata", onSourceData);
    current.map.off("sourcedataloading", onSourceLoading);
    current.map.off("idle", onIdle);
    current.map.off("webglcontextlost", onContextLost);
    try {
      current.map.remove();
    } catch {
      // Nothing to report and nothing to do: the renderer is being discarded, and
      // its replacement must not inherit its failure.
    }
    current.mount.remove();
    // The layers went with the renderer, so a claim about which of them failed no
    // longer describes anything on screen.
    container.removeAttribute(MAP_LAYER_ERROR_ATTRIBUTE);
  }

  /**
   * Makes the attempt draw OpenGravel's own layers, and publishes what it shows.
   *
   * Called at the first of `style.load` and `load`, and idempotent: a hosted
   * basemap's tile chain can be slow, and the rider's own route must not wait
   * behind it (the 4.0s evidence had a map element with no overlay traffic at
   * all). Every addition skips what already exists, so the second call is the
   * cheap one.
   */
  function prepare(current: HostAttempt): void {
    if (disposed || attempt !== current || current.styleReady) return;
    current.styleReady = true;
    // A fresh renderer has no light of ours yet.
    sunApplied = null;
    hikeOriginalRoadOpacity.clear();
    hikeAddedLayers.clear();
    const openedWhereItWas = current.openedWhereItWas;
    // The opening camera has been consumed by the constructor.
    restoredCamera = null;
    applyHikeStyle(current.map);
    addSources(current.map);
    addSatellite(current.map);
    syncSeason(current.map);
    addOverlayLayers(current.map);
    runOverlays(current);
    if (terrainOn || getActivityMode() === "hike") applyTerrain(current.map);
    if (latestScene !== null) syncScene(current, latestScene);
    if (latestFollow !== null) {
      runFollow(current, latestFollow.camera, latestFollow.insets, false);
      current.viewportSettled = true;
    } else if (!openedWhereItWas && latestFit !== null) {
      runFit(current, latestFit.extent, latestFit.insets);
    } else {
      current.viewportSettled = true;
    }
    placeAttribution();
    collapseAttribution(current.map);
    publishCamera(current.map);
    if (current.viewportSettled) publishViewport(current.map);
  }

  const hikeOriginalRoadOpacity = new Map<string, unknown>();
  const hikeAddedLayers = new Set<string>();
  function applyHikeStyle(map: MapLibreMap): void {
    for (const id of hikeAddedLayers) if (map.getLayer(id) !== undefined) map.removeLayer(id);
    hikeAddedLayers.clear();
    for (const [id, value] of hikeOriginalRoadOpacity) if (map.getLayer(id) !== undefined) map.setPaintProperty?.(id, "line-opacity", value ?? null);
    hikeOriginalRoadOpacity.clear();
    if (getActivityMode() !== "hike") return;
    const layers = map.getStyle?.()?.layers ?? [];
    const roadLayers = layers.filter((layer) => layer.type === "line" && ["transportation", "road", "roads"].includes(layer["source-layer"] ?? "") && layer.source !== undefined);
    for (const layer of roadLayers) {
      if (/path|trail|track|foot|pedestrian|rail/i.test(layer.id)) continue;
      const original = layer.paint?.["line-opacity"];
      hikeOriginalRoadOpacity.set(layer.id, original);
      map.setPaintProperty?.(layer.id, "line-opacity", scaleOpacity(original, 0.55));
    }
    const before = layers.find((layer) => layer.type === "symbol")?.id;
    const roads = [...new Map(roadLayers.map((layer) => [`${layer.source}:${layer["source-layer"]}`, layer])).values()];
    roads.forEach((road, index) => {
      const protomaps = road["source-layer"] === "roads";
      const filter = protomaps
        ? ["any", ["==", ["get", "kind"], "path"], ["in", ["get", "kind_detail"], ["literal", ["path", "footway", "track", "steps", "bridleway"]]]]
        : ["in", ["get", "class"], ["literal", ["path", "track", "pedestrian"]]];
      const common = { type: "line", source: road.source, "source-layer": road["source-layer"], filter, minzoom: 10, layout: { "line-cap": "round", "line-join": "round" } };
      const casing = `og-hike-trail-casing-${index}`, line = `og-hike-trails-${index}`;
      map.addLayer({ id: casing, ...common, paint: { "line-color": "#f4ead2", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 16, 6] } }, before);
      map.addLayer({ id: line, ...common, paint: { "line-color": ["match", ["coalesce", ["get", protomaps ? "kind_detail" : "class"], ""], "track", "#987343", "footway", "#477967", "#b24d37"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.2, 16, 3.5] } }, before);
      hikeAddedLayers.add(casing); hikeAddedLayers.add(line);
    });
    const poiLayers = layers.filter((layer) => layer.source !== undefined && ["poi", "poi_label", "pois", "mountain_peak", "natural_label"].includes(layer["source-layer"] ?? ""));
    const pois = [...new Map(poiLayers.map((layer) => [`${layer.source}:${layer["source-layer"]}`, layer])).values()];
    const fonts = placeFontStack(map);
    pois.forEach((poi, index) => {
      const kind = ["coalesce", ["get", "maki"], ["get", "subclass"], ["get", "kind"], ["get", "type"], ["get", "class"], ""];
      const values = ["trailhead", "shelter", "alpine_hut", "camp_site", "campsite", "spring", "drinking_water", "drinking-water", "water", "peak", "mountain", "summit", "viewpoint"];
      const filter = ["any", ...["maki", "subclass", "kind", "type", "class"].map((property) => ["in", ["get", property], ["literal", values]])];
      const common = { source: poi.source, "source-layer": poi["source-layer"], filter, minzoom: 11 };
      const circle = `og-hike-poi-${index}`;
      map.addLayer({ id: circle, type: "circle", ...common, paint: { "circle-color": ["match", kind, "spring", "#397c96", "drinking_water", "#397c96", "drinking-water", "#397c96", "water", "#397c96", "peak", "#7b4fa0", "mountain", "#7b4fa0", "summit", "#7b4fa0", "viewpoint", "#7b4fa0", "#47785b"], "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3, 15, 5], "circle-stroke-color": "#f4ead2", "circle-stroke-width": 1.5 } });
      hikeAddedLayers.add(circle);
      if (fonts !== null) {
        const label = `og-hike-poi-label-${index}`;
        map.addLayer({ id: label, type: "symbol", ...common, minzoom: 12, layout: { "text-field": ["coalesce", ["get", "name"], ""], "text-font": fonts, "text-size": 11, "text-offset": [0, 0.8], "text-anchor": "top", "text-optional": true }, paint: { "text-color": basemapLook === "night" ? "#f4ead2" : "#263e32", "text-halo-color": basemapLook === "night" ? "#15251e" : "#f4ead2", "text-halo-width": 1.5 } });
        hikeAddedLayers.add(label);
      }
    });
  }
  /** The chosen line is trail brown on a hike and plum on a ride, switched live. */
  function applyHikeRouteColors(map: MapLibreMap): void {
    const active = getActivityMode() === "hike" ? hikeRoutePalette(palette) : palette;
    for (const layer of styleRouteLayers(active)) {
      if (layer.id !== MAP_LAYER_IDS.routeSelected && layer.id !== MAP_LAYER_IDS.routeCasing && layer.id !== MAP_LAYER_IDS.routeAfterSunset) continue;
      const color = (layer.paint as Record<string, unknown> | undefined)?.["line-color"];
      if (color !== undefined && map.getLayer(layer.id) !== undefined) map.setPaintProperty?.(layer.id, "line-color", color);
    }
  }
  const unsubscribeActivity = subscribeActivityMode(() => {
    if (attempt?.styleReady) { applyHikeStyle(attempt.map); applyHikeRouteColors(attempt.map); applyTerrain(attempt.map); syncNamedPlaces(attempt.map, latestScene?.mode === "ride"); }
  });

  /** A style reset drops all renderer images, sources and layers; restore the same scene. */
  function restoreStyle(current: HostAttempt): void {
    if (disposed || attempt !== current) return;
    current.fingerprints = null;
    rideQuiet = [];
    rideLayout = [];
    rideRepainted = new Map();
    // The style carried the light: the next sync has to set it again.
    sunApplied = null;
    sceneryApplied = null;
    // A new style carries its own filters: forget what was hidden in the old one.
    rideDeclutterApplied = null;
    rideDeclutterOriginals.clear();
    hikeOriginalRoadOpacity.clear();
    hikeAddedLayers.clear();
    applyHikeStyle(current.map);
    addSources(current.map);
    addSatellite(current.map);
    syncSeason(current.map);
    addOverlayLayers(current.map);
    runOverlays(current);
    if (terrainOn || getActivityMode() === "hike") applyTerrain(current.map);
    if (latestScene !== null) syncScene(current, latestScene);
    placeAttribution();
    collapseAttribution(current.map);
    publishCamera(current.map);
  }

  /** The style exists: from here the watchdog is about data, not about fetching. */
  function onStyleLoad(): void {
    const current = attempt;
    if (disposed || current === null) return;
    if (current.styleReady) restoreStyle(current);
    else prepare(current);
    armWatchdog(current, "tile", TILE_STARVATION_MS);
  }

  /** The renderer's one-time `load`: the style and every source it asked for are in. */
  function onLoad(): void {
    const current = attempt;
    if (disposed || current === null) return;
    prepare(current);
    // A compact attribution starts expanded and only collapses on the first
    // drag; start it collapsed to its (i) button so it never covers the map.
    collapseAttribution(current.map);
    // `load` is the strongest evidence there is: MapLibre fires it only once its
    // style and sources are loaded, tiles included.
    markReady(current);
    markPainted(current);
  }

  function markPainted(current: HostAttempt): void {
    if (disposed || attempt !== current || current === lostInBackground || openingOnFollow) return;
    container.setAttribute(MAP_PAINTED_ATTRIBUTE, "true");
    if (painted?.by === current) return;
    painted = { by: current, at: Date.now() };
    // Held back until now: its slow pictures share the connection with the map itself.
    syncSeason(current.map);
  }

  function showOpeningMap(): void {
    if (!openingOnFollow) return;
    openingOnFollow = false;
    if (openingTimer !== null) clearTimeout(openingTimer);
    // A map with nothing drawn yet keeps the ordinary veil and its ordinary end.
    if (attempt !== null && status.state === "ready") markPainted(attempt);
  }

  /** The follow frame's own tiles and the ride's line are in: the ride can open on it. */
  function onRender(): void {
    const current = attempt;
    if (rideRoofs !== null && rideRoofSource !== null && rideTrees !== null && current !== null && sceneryOn(current.map)) rideRoofs.paint(current.map as unknown as RoofMap, rideRoofSource, rideTrees, performance.now(), ridePitched ?? undefined);
    if (current === null || !current.styleReady) return;
    // `load` waits for every overlay too (satellite, terrain, traffic). The map underneath is enough to look at.
    if (!openingOnFollow && painted?.by !== current && baseSeen?.by === current && [...baseSeen.ids].every((id) => current.map.isSourceLoaded?.(id) === true)) markPainted(current);
    if (!openingOnFollow || latestFollow === null) return;
    if (current.map.loaded?.() === true) showOpeningMap();
  }

  /** Renderer data arrived: a tile, a source update, or a settled map. */
  function onSourceData(payload?: unknown): void {
    const current = attempt;
    if (disposed || current === null || !current.styleReady) return;
    const event = payload as { sourceId?: string; sourceDataType?: string } | undefined;
    // DEM tile loads arrive as plain `sourcedata` (no `content` type), so any
    // terrain-source event counts once the source reports itself loaded.
    if (event?.sourceId === TERRAIN_SOURCE_ID) {
      terrainHasContent = true;
      if (current.map.isSourceLoaded?.(TERRAIN_SOURCE_ID) === true) { reportTerrain("ready"); settleOnGround(current); }
    }
    // Whether it was a basemap tile or one of our own GeoJSON sources, the
    // renderer is parsing and drawing. The starvation bound has been satisfied and
    // is never re-armed, which is what keeps a slow-but-working load from being
    // declared failed.
    clearWatchdog(current);
    const pictured = overlayOf(payload);
    if (pictured !== null) reportLayer(pictured, "ready");
    // Tiles are arriving, so the link works after all. Our own layers prove
    // nothing: the rider's own dot updates every second with no signal at all.
    if (isHostedTile(payload)) {
      signalWatch.tileArrived(hostedTileOf(payload));
      if (baseSeen?.by !== current) baseSeen = { by: current, ids: new Set() };
      baseSeen.ids.add(event!.sourceId!);
    }
    markReady(current);
  }

  /** A camera set down before the heights came is set down again now that they are here; at most a few times, so a map that cannot say never loops. */
  let landings = 0;
  function settleOnGround(current: HostAttempt): void {
    if (!terrainOn || stopFlyover !== null) return;
    const map = current.map as unknown as RestingMap;
    const follow = riderHasCamera ? null : latestFollow;
    const tipped = follow !== null && current.map.isMoving?.() !== true && Math.abs((current.map.getPitch?.() ?? follow.camera.hillPitch) - follow.camera.hillPitch) > TIPPED_DEGREES;
    const ground = missedGround(map);
    if (ground === null && !tipped) { landings = 0; return; }
    if (landings >= MOST_LANDINGS) return;
    landings += 1;
    if (ground !== null) map.setCenterElevation?.(ground);
    if (follow === null) return;
    // From under the ground the angle and distance came out wrong too: the ride's own camera again, and its height.
    runFollow(current, follow.camera, follow.insets, false);
    const missed = missedGround(map);
    if (missed !== null) map.setCenterElevation?.(missed);
  }

  function onIdle(): void {
    const current = attempt;
    if (disposed || current === null || !current.styleReady) return;
    clearWatchdog(current);
    signalWatch.settled();
    markReady(current);
    markPainted(current);
    // A settled map with a loaded DEM has drawn the relief.
    if (terrainRequested && current.map.getSource(TERRAIN_SOURCE_ID) !== undefined && current.map.isSourceLoaded?.(TERRAIN_SOURCE_ID) === true) {
      terrainHasContent = true;
      reportTerrain("ready");
      settleOnGround(current);
    }
  }

  function onSourceLoading(payload: unknown): void {
    if ((payload as { sourceId?: string } | null)?.sourceId === TERRAIN_SOURCE_ID) reportTerrain("loading");
    if (isHostedTile(payload)) signalWatch.tileAsked();
  }

  /**
   * The WebGL context is gone (4.0s).
   *
   * MapLibre can attempt its own restoration *into the same canvas*, but the
   * evidence behind this handler is a context that was lost and never replaced:
   * the map element stayed, the tiles stopped, and nothing said so. A lost context
   * is therefore treated as a failed renderer — the attempt is discarded and a
   * fresh context is built in a fresh child, never a revived one.
   */
  function onContextLost(): void {
    if (disposed || attempt === null || lostInBackground === attempt) return;
    const drawn = container.getAttribute(MAP_PAINTED_ATTRIBUTE) === "true" && status.state === "ready";
    container.setAttribute(MAP_PAINTED_ATTRIBUTE, "false");
    if (document.visibilityState === "hidden") {
      // iOS can reclaim WebGL while the ride keeps recording. A new canvas
      // cannot draw in the background and may itself be reclaimed there.
      lostInBackground = attempt;
      clearWatchdog(attempt);
      // A separate suspension after a successful paint is a new loss.
      // A failed replacement still gets no further automatic attempts.
      if (drawn) automaticRetries = 0;
      return;
    }
    if (drawn && painted?.by === attempt && Date.now() - painted.at >= RECOVERED_AFTER_MS) automaticRetries = 0;
    failAttempt("context-lost");
  }

  function onVisibilityChange(): void {
    if (disposed || document.visibilityState !== "visible" || attempt === null) return;
    if (lostInBackground === attempt) {
      lostInBackground = null;
      failAttempt("context-lost");
      return;
    }
    // WebKit can discard the displayed frame without losing the context.
    // Keep the existing camera, tiles and ride when the canvas is intact.
    attempt.map.resize?.();
    attempt.map.triggerRepaint?.();
  }

  /** Puts the new supplier's photo where the old one lay, without rebuilding the map. */
  function redrawPhoto(): void {
    const current = attempt;
    // A map still loading asks for its photo only once it is ready.
    if (current === null || !current.styleReady) return;
    const { map } = current;
    try {
      // The season lies over the photo, so it comes off too and goes back on top.
      for (const id of [SEASON_ID, SATELLITE_ID, RIDE_PHOTO_ID]) {
        if (map.getLayer(id) !== undefined) map.removeLayer(id);
        if (map.getSource(id) !== undefined) map.removeSource(id);
      }
      seasonDrawn = null;
      addSatellite(map);
      syncSeason(map);
      // Draw the ride's ground again, keeping what it remembers of the plain map.
      if (sceneryApplied?.map === map) sceneryApplied = { map, key: "" };
      applyRideScenery(map, latestScene?.mode === "ride");
    } catch {
      recordError({ kind: "source", detail: SATELLITE_ID });
    }
  }

  /** Rebuilds the map on the token-free suppliers after Mapbox refused a request. */
  function fallBackFromMapbox(): void {
    rememberMapboxRefusal();
    photo = resolvePhotoSupplier(process.env.NEXT_PUBLIC_OGV_PHOTO, null, process.env.NEXT_PUBLIC_OGV_PHOTO_TILES);
    if (photo === null) satelliteVisible = false;
    // Only the photo was Mapbox's: the road map stays as it is.
    if (activeBasemap !== "mapbox") {
      redrawPhoto();
      return;
    }
    activeBasemap = "openfreemap";
    mapboxToken = null;
    style = OPENFREEMAP_STYLE_URL;
    configuredStyle = OPENFREEMAP_STYLE_URL;
    // The Mapbox night style is gone with the token; OpenFreeMap has its own.
    nightStyle = null;
    nightStyleSpec = null;
    // The rider's look is kept: the Night style was a Mapbox map and can no
    // longer be fetched, so the same choice becomes the scrim over this one.
    container.setAttribute(MAP_BASEMAP_ATTRIBUTE, "openfreemap");
    startAttempt();
  }

  /**
   * Rebuilds the running map on the rider's downloaded basemap (Lane A2).
   *
   * The archive is a file on the phone, so a map that loses coverage keeps
   * drawing without a byte of network. This only changes what is *drawn*: it
   * never claims the plan, the roads or the traffic are offline-ready — the
   * route engine's own fallback answers for those separately.
   *
   * Two triggers both mean "the hosted basemap is not drawing": the browser's
   * `offline` event, and basemap tiles that fail or never come on a connection
   * that still claims to be up (`signal-watch.ts`). Nothing downloaded for the
   * place on screen means nothing to switch to: half a hosted map is better
   * than blank ground, and the failure channel keeps saying what is wrong.
   */
  function switchToOfflineBasemap(): void {
    if (disposed || drawingOfflineBasemap || renderer === null || switchingToOfflineBasemap !== null) return;
    const offlineRenderer = renderer;
    const look = basemapLook;
    switchingToOfflineBasemap = import("@/infrastructure/map/offline-basemap")
      .then(({ prepareOfflineBasemap }) => prepareOfflineBasemap(offlineRenderer, look, viewOnScreen()))
      .catch(() => null)
      .then((prepared) => {
        switchingToOfflineBasemap = null;
        if (prepared === null || disposed || drawingOfflineBasemap) return;
        style = prepared as unknown as MapStyleSpec;
        drawingOfflineBasemap = true;
        offlineLook = look;
        container.setAttribute(MAP_BASEMAP_ATTRIBUTE, "offline");
        const current = attempt;
        // A map that is already drawing swaps its style in place, and the
        // `style.load` that follows redraws the ride on it. One that never got
        // that far is rebuilt on the downloaded style instead.
        if (current !== null && current.styleReady) current.map.setStyle?.(style, { diff: false });
        else startAttempt();
        // Day or Night changed while the style was being prepared.
        if (look !== basemapLook) redrawOfflineBasemap();
      });
  }

  /** Whether our own server answers from here: one bar that answers nothing does not count. */
  async function linkAnswers(): Promise<boolean> {
    const { lat, lon } = viewOnScreen() ?? { lat: 0, lon: 0 };
    const response = await fetch(linkCheckPath(lat, lon, options.assetBasePath), { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(LINK_ANSWER_MS) });
    return response.status < 500;
  }

  /**
   * A first load that is only slow, or one tile that failed, on a link that still
   * answers is not "no signal" (#513). Swapping then put the phone's own map in
   * place of the hosted one, and a phone with only a kept ride's tiles drew a few
   * squares of map and blank ground around them. The phone's own map stands in
   * only when the browser says it is offline or our own server does not answer.
   */
  function switchWithoutSignal(stillWanted: () => boolean = () => true): void {
    if (disposed || drawingOfflineBasemap || switchingToOfflineBasemap !== null) return;
    if (deviceOffline()) { switchToOfflineBasemap(); return; }
    void linkAnswers().catch(() => false).then((answers) => {
      if (!answers && stillWanted()) switchToOfflineBasemap();
    });
  }

  /** What the map is looking at or, before it has drawn, what it was asked to show. `null` when nothing was. */
  function viewOnScreen(): MapView | null {
    const map = attempt?.styleReady === true ? attempt.map : null;
    const centre = map?.getCenter?.();
    const zoom = map?.getZoom?.();
    if (centre !== undefined && zoom !== undefined) return { lon: centre.lng, lat: centre.lat, zoom };
    if (latestFollow !== null) return { ...latestFollow.camera.center, zoom: RIDE_PACK_MAX_ZOOM };
    if (latestFit === null) return null;
    const { minLon, minLat, maxLon, maxLat } = latestFit.extent;
    return { lon: (minLon + maxLon) / 2, lat: (minLat + maxLat) / 2, zoom: RIDE_PACK_MIN_ZOOM };
  }

  /**
   * Whether the hosted map would really draw. Our own server answering is not
   * enough: the supplier's style and what its tiles hang on are asked for afresh.
   */
  async function hostedMapAnswers(): Promise<boolean> {
    if (typeof configuredStyle !== "string") return true;
    const fresh = await fetchStyle(configuredStyle, { cache: "no-store" });
    const url = Object.values(fresh?.sources ?? {}).map((source) => (source as { readonly url?: unknown }).url).find((value) => typeof value === "string");
    return fresh !== null && (url === undefined || (await fetchStyle(url as string, { cache: "no-store" })) !== null);
  }

  /** A signal that is back brings the hosted map back: the downloaded one ends a little way off the ride. */
  async function returnToHostedBasemap(): Promise<boolean> {
    const look = basemapLook;
    // A map swapped for one that then fails to load would be no map at all.
    if (!(await hostedMapAnswers())) return false;
    const own = look === "night" ? await bounded(loadNightStyle) : await bounded(loadDayStyle);
    const next = own ?? (typeof configuredStyle === "string" ? await bounded(() => fetchStyle(configuredStyle as string)) : configuredStyle);
    if (next === null || disposed || !drawingOfflineBasemap || basemapLook !== look) return false;
    style = next;
    drawingOfflineBasemap = false;
    container.setAttribute(MAP_BASEMAP_ATTRIBUTE, activeBasemap);
    const current = attempt;
    if (current !== null && current.styleReady) current.map.setStyle?.(style, { diff: false });
    else startAttempt();
    return true;
  }

  const signalWatch = createSignalWatch({
    drawingOwnMap: () => drawingOfflineBasemap,
    drawOwnMap: switchToOfflineBasemap,
    drawHostedMap: returnToHostedBasemap,
    linkAnswers,
    // Tiles that failed are never asked for again on their own, and would stay holes.
    mendHostedMap: (tiles) => {
      const map = attempt?.map;
      for (const source of new Set(tiles.map((tile) => tile.source))) {
        if (map?.getSource(source) !== undefined) map.refreshTiles?.(source, tiles.filter((tile) => tile.source === source));
      }
    },
  });

  /** Day/Night while the downloaded basemap is drawing: the same map in the other colours. */
  function redrawOfflineBasemap(): void {
    if (renderer === null) return;
    const offlineRenderer = renderer;
    const look = basemapLook;
    void import("@/infrastructure/map/offline-basemap")
      .then(({ prepareOfflineBasemap }) => prepareOfflineBasemap(offlineRenderer, look))
      .catch(() => null)
      .then((prepared) => {
        // A later choice wins.
        if (prepared === null || disposed || !drawingOfflineBasemap || basemapLook !== look) return;
        style = prepared as unknown as MapStyleSpec;
        offlineLook = look;
        attempt?.map.setStyle?.(style, { diff: false });
      });
  }

  /** The browser says the link is gone. */
  function onDeviceOffline(): void {
    switchToOfflineBasemap();
  }

  /** The renderer's own `error` event, classified and never swallowed. */
  function onMapError(payload: unknown): void {
    if (disposed) return;
    if ((payload as { sourceId?: string } | null)?.sourceId === TERRAIN_SOURCE_ID) reportTerrain("unavailable");
    // A picture that didn't come is not an empty one: "no lightning" has to be told from "couldn't load".
    const pictured = overlayOf(payload);
    if (pictured !== null) reportLayer(pictured, "unavailable");
    const error = classifyMapError(payload);
    if (error === null) return;
    if ((activeBasemap === "mapbox" || photo?.provider === "mapbox") && isMapboxRefusal(payload)) {
      fallBackFromMapbox();
      return;
    }
    // A basemap tile that failed while the browser still claims a network is
    // the other shape of "no signal". An overlay's own tiles (weather radar,
    // traffic, terrain) can fail on a perfect signal and say nothing about it.
    if (isHostedSource(error.detail)) {
      if (error.kind === "tile") signalWatch.tileFailed(hostedTileOf(payload));
      else if (error.kind === "source") signalWatch.sourceFailed();
    }
    const current = attempt;
    // A failure *before* the map has drawn is a load failure: the load is not
    // going to finish on its own, so the bounded recovery starts here. Afterwards
    // a reported error belongs to the 05 §22 channel — a working map is not torn
    // down because one tile failed.
    if (current !== null && !current.styleReady) {
      failAttempt(error.kind, error.detail);
      return;
    }
    recordError(error);
  }

  /**
   * Builds one renderer attempt in a fresh container child.
   *
   * A lost WebGL context is never reused: each attempt owns its own child
   * element, so a dead context has no DOM left to come back into and a recovery
   * can never stack two canvases in the container the gates measure.
   */
  function createAttempt(module: MapLibreModule): void {
    // A new renderer has painted nothing yet.
    container.setAttribute(MAP_PAINTED_ATTRIBUTE, "false");
    if (disposed) return;
    lostInBackground = null;
    const replacing = attempt !== null;
    teardownAttempt(attempt);
    attempt = null;
    // The failure channel describes the renderer that is on screen. The attempt
    // being replaced is gone, so the tokens it recorded are about a map that no
    // longer exists — a recovered map must not keep claiming to be broken, and a
    // gate asking the *live* map for errors must not hear the dead one. Why the
    // load is still retrying is published on `data-map-load-reason` meanwhile.
    if (replacing) clearErrors();

    const mount = document.createElement("div");
    mount.className = MAP_ATTEMPT_CLASS;
    container.appendChild(mount);

    const openedWhereItWas = restoredCamera !== null;
    let map: MapLibreMap;
    try {
      map = new module.Map({
        container: mount,
        style,
        bounds: restoredCamera ?? [
          [options.initialExtent.minLon, options.initialExtent.minLat],
          [options.initialExtent.maxLon, options.initialExtent.maxLat],
        ],
        // 05 §23: no attribution exists for the empty basemap, and a false
        // attribution is worse than none. The OSM raster source carries its own.
        //
        // Where an attribution does exist it is created **compact** (the touch
        // dead-band fix, 2026-09-17): the expanded pill is a full sentence of
        // links along the map's lower edge, and it swallowed every tap in a ~40 px
        // band above it. Compact keeps an (i) button that expands only on demand,
        // so the band belongs to the map again.
        attributionControl: options.basemap !== "empty" || drawingOfflineBasemap ? { compact: true } : false,
        // A rider's first pan must not fight an animation.
        fadeDuration: 0,
        maxPitch: MAX_MAP_PITCH,
        // Left to itself the map keeps five screens of tiles already ridden past, for every
        // source: with photos and hills an iPhone page grew by 10 MB a second (2026-12-28).
        maxTileCacheSize: TILES_KEPT,
        // `mapbox://` URLs become HTTPS API URLs with the public token, and
        // OpenFreeMap's road tiles become ours where we have them; anything
        // else is left alone (OGV-D-265).
        ...(mapboxToken === null
          ? ownRoadTiles === null
            ? {}
            : { transformRequest: ((ours: string) => (url: string) => ({ url: ownRoadTileUrl(url, ours) }))(ownRoadTiles) }
          : {
              transformRequest: ((token: string) => (url: string) => ({ url: mapboxRequestUrl(url, token) }))(mapboxToken),
              // Mapbox styles carry `projection: {name: "globe"}`, a Mapbox-only
              // spelling MapLibre's validator rejects outright; unvalidated, it
              // is ignored and the map draws in Mercator (OGV-D-265).
              validateStyle: false,
            }),
      });
    } catch (error) {
      // The child goes with the constructor that could not fill it: there is
      // nothing to keep, and nothing to reuse.
      mount.remove();
      failAttempt(startupFailureReason(error));
      return;
    }

    const current: HostAttempt = {
      map,
      mount,
      styleReady: false,
      viewportSettled: false,
      fingerprints: null,
      openedWhereItWas,
      watchdog: null,
      paintFallback: null,
    };
    attempt = current;
    // MapLibre opens a compact attribution the first time credits arrive, which
    // can be well before "load": the full credit sentence then floated over the
    // middle of a phone's first paint. Close it as soon as it opens, once.
    const closeFirstCredit = (): void => {
      // Credits have arrived once the control is no longer empty; MapLibre opens
      // it (phones) in that same step. On a wide map there is nothing to close.
      const credit = map.getContainer().querySelector(".maplibregl-ctrl-attrib");
      if (credit === null || credit.classList.contains("maplibregl-attrib-empty")) return;
      collapseAttribution(map);
      map.off("styledata", closeFirstCredit);
      map.off("sourcedata", closeFirstCredit);
    };
    map.on("styledata", closeFirstCredit);
    map.on("sourcedata", closeFirstCredit);
    // The boot backstop, replaced by the tighter data bound once the style lands.
    armWatchdog(current, "style", BOOT_WATCHDOG_MS);
    setTimeout(() => {
      if (attempt === current && !current.styleReady && document.visibilityState !== "hidden") switchWithoutSignal(() => attempt === current && !current.styleReady);
    }, KEPT_MAP_PATIENCE_MS);

    const canvasContainer = map.getCanvasContainer();
    canvasContainer.addEventListener("contextmenu", onContextMenu);
    canvasContainer.addEventListener("pointerdown", onPointerDown);
    canvasContainer.addEventListener("pointermove", onPointerMove);
    canvasContainer.addEventListener("pointerup", onPointerUp);
    canvasContainer.addEventListener("pointercancel", onPointerCancel);
    canvasContainer.addEventListener("lostpointercapture", onLostCapture);
    canvasContainer.addEventListener("wheel", onRiderZoomGesture, { passive: true });
    canvasContainer.addEventListener("dblclick", onRiderZoomGesture);
    canvasContainer.addEventListener("touchstart", onRiderPinch, { passive: true });
    canvasContainer.addEventListener("pointerdown", onFollowPanDown);
    canvasContainer.addEventListener("pointermove", onFollowPanMove);
    canvasContainer.addEventListener("pointerup", onFollowPanEnd);
    canvasContainer.addEventListener("pointercancel", onFollowPanEnd);

    map.on("mousemove", onMouseMove);
    map.on("style.load", onStyleLoad);
    map.on("load", onLoad);
    map.on("movestart", onMoveStart as (payload: unknown) => void);
    // Pinch, rotate and pitch report their own start with the touch that began them.
    map.on("zoomstart", onMoveStart as (payload: unknown) => void);
    map.on("rotatestart", onMoveStart as (payload: unknown) => void);
    map.on("pitchstart", onMoveStart as (payload: unknown) => void);
    // The follow camera glides almost continuously, and a drag that starts
    // mid-glide raises no new `movestart`; the drag's own start is the signal.
    map.on("dragstart", onMoveStart as (payload: unknown) => void);
    map.on("moveend", onMoveEnd);
    for (const event of ["zoomend", "rotateend", "pitchend"]) map.on(event, onGestureEnd);
    // The instruments (compass, zoom buttons, scale rule) follow the camera while
    // it moves, not only when it settles: a rotation the rider is dragging must
    // be visible under the finger doing it (05 §9).
    map.on("move", onCameraMove);
    map.on("move", placePuck);
    map.on("resize", placePuck);
    map.on("resize", onMapResize);
    // The renderer's asynchronous failures (worker, style, source, tile) arrive
    // here and nowhere else. Without this listener a worker 404 leaves
    // `data-basemap` and `data-map-scene` present while nothing is drawn — the
    // silent failure the 4.0 review found.
    map.on("error", onMapError);
    // The evidence the load-health machine waits for, and the evidence that ends
    // the starvation bound.
    map.on("sourcedata", onSourceData);
    map.on("sourcedataloading", onSourceLoading);
    map.on("idle", onIdle);
    map.on("render", onRender);
    // A lost context is a failed renderer, not a working one (4.0s).
    map.on("webglcontextlost", onContextLost);
    releaseTilePhotos(map);
  }

  /**
   * Starts one attempt, fetching the renderer module first when it is not in yet.
   *
   * The module is imported once per host, so the ordinary path here is
   * synchronous. The fetch path exists because a chunk that never arrived is the
   * same class of load failure as a style that never arrived, and the bounded
   * recovery has to cover it: the retry is what turns "the renderer never showed
   * up" into a map rather than a dead canvas.
   */
  function startAttempt(): void {
    if (disposed || booting) return;
    if (renderer !== null) {
      createAttempt(renderer);
      return;
    }
    booting = true;
    void (async (): Promise<void> => {
      let loaded: MapLibreModule | null = null;
      try {
        loaded = (await import("maplibre-gl")) as unknown as MapLibreModule;
      } catch {
        loaded = null;
      }
      booting = false;
      if (loaded === null) {
        failAttempt("renderer-unavailable");
        return;
      }
      loaded.setWorkerUrl(assetUrl(options.assetBasePath, DEFAULT_WORKER_PATH));
      renderer = loaded;
      if (disposed) return;
      createAttempt(loaded);
    })();
  }

  const host: MapHost = {
    applyScene(scene: MapScene): void {
      if (disposed) return;
      // Kept outside the attempt: a renderer that has not resolved yet, and the
      // replacement built after a failure, both draw this scene rather than an
      // empty one.
      latestScene = scene;
      const current = attempt;
      if (current === null || !current.styleReady) {
        // The style is still loading: hold the newest scene and apply it once the
        // renderer is ready, rather than dropping it.
        return;
      }
      syncScene(current, scene);
    },

    fitBounds(extent: MapExtent, nextInsets: MapInsets): void {
      if (disposed) return;
      const clamped = clampToMap(nextInsets);
      riderHasCamera = false;
      attributionOffset = clamped.bottom;
      placeAttribution();
      // Kept, not just scheduled: a recovered renderer is handed the same request,
      // so the map comes back to what the workspace asked to frame.
      latestFit = { extent, insets: clamped };
      latestFollow = null;
      const current = attempt;
      if (current === null || !current.styleReady) return;
      runFit(current, extent, clamped);
    },

    followCamera(camera: RideCamera, nextInsets: MapInsets): void {
      if (disposed) return;
      const clamped = clampToMap(nextInsets);
      riderHasCamera = false;
      latestFollow = { camera, insets: clamped };
      const current = attempt;
      if (current === null || !current.styleReady) return;
      // Behind the veil there is nothing to glide across: go straight there.
      runFollow(current, camera, clamped, !openingOnFollow);
    },

    showOpeningMap,

    dispatch(event: InteractionEvent): void {
      if (disposed) return;
      handleInteraction(event);
    },

    onIntent(listener: (intent: MapIntent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    onLayerStatus(listener: (status: MapLayerDrawStatus) => void): () => void {
      layerStatusListeners.add(listener);
      for (const [layerId, state] of layerStates) listener({ layerId, state });
      return () => layerStatusListeners.delete(listener);
    },

    onError(listener: (error: MapRenderError) => void): () => void {
      errorListeners.add(listener);
      // The failure may already have happened — a renderer that could not start,
      // or a load that starved before this subscriber existed. The notice must
      // not wait for an event that will never come again.
      for (const kind of [...errorKinds].sort()) listener({ kind, detail: null });
      return () => errorListeners.delete(listener);
    },

    onStatus(listener: (next: MapLoadStatus) => void): () => void {
      statusListeners.add(listener);
      // Same rule as `onError`: a subscriber that attaches after the map settled
      // is told the state that holds, not left guessing at `loading`.
      listener(status);
      return () => statusListeners.delete(listener);
    },

    onViewport(listener: (extent: MapExtent) => void): () => void {
      viewportListeners.add(listener);
      const current = attempt;
      if (current?.viewportSettled === true) {
        const extent = visibleExtent(current.map);
        if (extent !== null) listener(extent);
      }
      return () => viewportListeners.delete(listener);
    },

    onCamera(listener: (camera: MapCameraState) => void): () => void {
      cameraListeners.add(listener);
      // Same rule as `onStatus`: a subscriber that attaches after the map exists
      // is told the camera that holds, so the compass opens pointing the right
      // way instead of waiting for the rider's first rotate.
      const current = attempt;
      const camera = current === null ? null : readCamera(current.map);
      if (camera !== null) listener(camera);
      return () => cameraListeners.delete(listener);
    },

    zoomBy(delta: number): void {
      if (disposed || !Number.isFinite(delta) || delta === 0) return;
      const current = attempt;
      if (current === null || !current.styleReady) return;
      const map = current.map;
      const zoom = map.getZoom?.();
      if (zoom === undefined) return;
      const min = map.getMinZoom?.() ?? 0;
      const max = map.getMaxZoom?.() ?? 22;
      const next = Math.min(max, Math.max(min, zoom + delta));
      if (next === zoom) return;
      // A press on the zoom button is rider intent, exactly like a wheel or a
      // double-tap: the automatic fit lets go (05 §8).
      riderTookCamera();
      map.easeTo?.({
        zoom: next,
        duration: options.reducedMotion === true ? 0 : CONTROL_CAMERA_DURATION_MS,
      });
    },

    faceNorth(): void {
      if (disposed) return;
      const current = attempt;
      if (current === null || !current.styleReady) return;
      const map = current.map;
      const bearing = map.getBearing?.();
      // Already north-up: nothing to animate, and nothing to take from the fit.
      if (bearing === undefined || Math.abs(bearing) < 0.5) return;
      riderTookCamera();
      map.easeTo?.({
        bearing: 0,
        duration: options.reducedMotion === true ? 0 : CONTROL_CAMERA_DURATION_MS,
      });
    },

    get supportsSatellite(): boolean {
      return photoSupplier() !== null;
    },

    // Every basemap has a night look: Night contrast where the token allows a
    // dark style, the scrim below where it does not.
    get supportsNightLook(): boolean {
      return true;
    },

    setBasemapLook(look: "map" | "night"): void {
      if (disposed || look === basemapLook) return;
      basemapLook = look;
      container.setAttribute("data-basemap-look", look);
      // Night contrast is a whole dark style and the only thing `setStyle` is
      // worth for here; without the token, on a downloaded basemap, or when the
      // fetch fails, the same choice is the scrim over the map already drawn.
      // The route, pins and labels take the new theme's map colours, and the
      // images that carry the old theme's colours are redrawn (QA-05).
      const current = attempt?.map;
      if (current === undefined) palette = readMapPalette(container);
      else refreshThemeColours(current);
      if (!nightAvailable() || drawingOfflineBasemap) {
        const map = attempt?.map;
        if (map !== undefined) {
          syncNightScrim(map);
          // The scrim is the night look, so the light and sky follow the look
          // even though no dark style is being loaded.
          applySunLighting(map);
        }
        if (drawingOfflineBasemap && offlineLook !== look) redrawOfflineBasemap();
        return;
      }
      void (async () => {
        const next = look === "night" ? await loadNightStyle() : (await loadDayStyle()) ?? configuredStyle;
        // A later choice wins.
        if (disposed || basemapLook !== look) return;
        // The signal went while the style was on its way: the phone's own map stays.
        if (drawingOfflineBasemap) {
          if (offlineLook !== look) redrawOfflineBasemap();
          return;
        }
        const map = attempt?.map;
        if (next === null) {
          // No dark style after all: the scrim is the honest night look.
          if (map !== undefined) syncNightScrim(map);
          return;
        }
        style = next;
        // `style.load` follows, and restoreStyle redraws the ride on the new map.
        map?.setStyle?.(next, { diff: false });
      })();
    },

    setSatellite(visible: boolean): void {
      satelliteVisible = visible;
      const map = attempt?.map;
      if (map === undefined || map.getLayer(SATELLITE_ID) === undefined) return;
      try {
        map.setLayoutProperty?.(SATELLITE_ID, "visibility", visible ? "visible" : "none");
        applySatelliteRoads(map);
        syncSeason(map);
        // The satellite look has its own ground: the ride's comes off, or back, at once.
        if (latestScene !== null) applyRideScenery(map, latestScene.mode === "ride");
      } catch {
        recordError({ kind: "source", detail: SATELLITE_ID });
      }
    },

    setSatelliteSeason(season: MapSeason | null, reach = false): void {
      satelliteSeason = season;
      const map = attempt?.map;
      if (map === undefined || map.getLayer(SATELLITE_ID) === undefined) return;
      syncSeason(map);
      // Farther out the season is not drawn, and a tap that changes nothing reads as broken.
      if (reach && season !== null && satelliteVisible && (map.getZoom?.() ?? SEASON_MIN_ZOOM) < SEASON_MIN_ZOOM + 0.5) {
        map.easeTo?.({ zoom: SEASON_MIN_ZOOM + 1.5, duration: options.reducedMotion === true ? 0 : CONTROL_CAMERA_DURATION_MS });
      }
    },

    flyAlong(line: readonly Coordinate[], onEnd: () => void): () => void {
      stopFlyover?.();
      const current = attempt;
      const path = flyoverPath(line);
      if (disposed || current === null || !current.styleReady || path === null || current.map.easeTo === undefined || options.reducedMotion === true) {
        onEnd();
        return () => undefined;
      }
      const map = current.map;
      const terrainBefore = terrainOn;
      const pitchBefore = map.getPitch?.() ?? 0;
      const bearingBefore = map.getBearing?.() ?? 0;
      if (!terrainOn) { terrainOn = true; applyTerrain(map); }
      const duration = flyoverDurationMs(path);
      // Count only time the map actually drew: a slow first frame (terrain
      // loading, a busy phone) must not skip the flight. Each frame advances at
      // most 100 ms.
      let elapsed = 0;
      let last: number | null = null;
      let bearing = flyoverFrame(path, 0).bearing;
      let frame = 0;
      let ended = false;
      const finish = (): void => {
        if (ended) return;
        ended = true;
        cancelAnimationFrame(frame);
        container.removeEventListener("pointerdown", tapStop, true);
        container.removeEventListener("wheel", finish, true);
        stopFlyover = null;
        // Terrain belongs to the host, not the attempt: put it back even if the
        // renderer was rebuilt mid-flight (the new attempt reads terrainOn).
        if (!terrainBefore) terrainOn = false;
        if (attempt === current && !disposed) {
          if (!terrainBefore) applyTerrain(map);
          // Back to the rider's own tilt and heading before the overview fit.
          // (duration 0 also fires one moveend, which publishes where it landed).
          map.easeTo?.({ pitch: pitchBefore, bearing: bearingBefore, duration: 0 });
        }
        onEnd();
      };
      const step = (now: number): void => {
        if (ended) return;
        if (disposed || attempt !== current) { finish(); return; }
        elapsed += last === null ? 0 : Math.min(100, Math.max(0, now - last));
        last = now;
        const progress = Math.min(1, elapsed / duration);
        const view = flyoverFrame(path, progress);
        bearing = turnToward(bearing, view.bearing, 2.2);
        map.easeTo?.({ center: [view.center.lon, view.center.lat], bearing, pitch: FLYOVER_PITCH, zoom: FLYOVER_ZOOM, duration: 0, essential: true });
        if (progress >= 1) finish();
        else frame = requestAnimationFrame(step);
      };
      // The tap that stops the flight is only that: its click must not also
      // drop a pin or add a stop.
      const swallow = (event: Event): void => { event.stopPropagation(); event.preventDefault(); };
      const tapStop = (): void => {
        if (ended) return;
        container.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => container.removeEventListener("click", swallow, true), 600);
        finish();
      };
      container.addEventListener("pointerdown", tapStop, true);
      container.addEventListener("wheel", finish, true);
      stopFlyover = finish;
      frame = requestAnimationFrame(step);
      return finish;
    },

    setTerrain3d(on: boolean): void {
      if (terrainOn === on) return;
      terrainOn = on;
      const current = attempt;
      if (current === null || !current.styleReady) return;
      applyTerrain(current.map);
    },

    retry(): void {
      if (disposed) return;
      // One attempt in flight at a time: a second press during a recovery would
      // stack renderers rather than help the first one.
      if (status.state === "retrying") return;
      // A rider-initiated retry *is* the recovery for this load: it spends the
      // attempt itself, so a failure after it reports `failed` instead of hiding
      // behind one more automatic attempt (4.0s: one automatic retry per load,
      // one attempt per explicit action).
      automaticRetries = MAX_AUTOMATIC_RETRIES;
      publishStatus({ state: "retrying", reason: null });
      startAttempt();
    },

    attachOverlay(setup: (context: OverlayContext) => (() => void) | void): () => void {
      overlays.set(setup, null);
      const current = attempt;
      if (current !== null && current.styleReady) runOverlay(setup, current);
      return () => {
        try { overlays.get(setup)?.(); } catch { /* already gone */ }
        overlays.delete(setup);
      };
    },

    dispose(): void {
      if (disposed) return;
      unsubscribeActivity();
      stopWindDrift(null);
      if (terrainTimer !== null) clearTimeout(terrainTimer);
      if (sunClock !== null) {
        clearTimeout(sunClock);
        sunClock = null;
      }
      sunApplied = null;
      layerStatusListeners.clear();
      disposed = true;
      if (changedSpanExpiry !== null) {
        clearTimeout(changedSpanExpiry);
        changedSpanExpiry = null;
      }
      listeners.clear();
      viewportListeners.clear();
      cameraListeners.clear();
      errorListeners.clear();
      statusListeners.clear();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("offline", onDeviceOffline);
      if (openingTimer !== null) clearTimeout(openingTimer);
      signalWatch.dispose();
      const current = attempt;
      attempt = null;
      teardownAttempt(current);
      container.removeAttribute(MAP_EXTENT_ATTRIBUTE);
      container.removeAttribute(MAP_CAMERA_ATTRIBUTE);
      container.removeAttribute(MAP_BEARING_ATTRIBUTE);
      container.removeAttribute(MAP_SUN_ATTRIBUTE);
      container.removeAttribute(MAP_ERROR_ATTRIBUTE);
      container.removeAttribute(MAP_LOAD_ATTRIBUTE);
      container.removeAttribute(MAP_LOAD_REASON_ATTRIBUTE);
      if (claimedContainers.get(container) === host) claimedContainers.delete(container);
    },
  };

  // Import the renderer once, here, so the first attempt is synchronous: the
  // caller's `await` resolves with a host whose renderer already exists (React's
  // effect ordering and the browser gates both depend on that).
  try {
    const loadedModule = (await import("maplibre-gl")) as unknown as MapLibreModule;
    loadedModule.setWorkerUrl(assetUrl(options.assetBasePath, DEFAULT_WORKER_PATH));
    renderer = loadedModule;
  } catch {
    renderer = null;
  }
  // With no network, the configured basemap cannot draw; a downloaded one can.
  if (renderer !== null && deviceOffline()) {
    const offlineRenderer = renderer;
    const offlineStyle = await import("@/infrastructure/map/offline-basemap")
      .then(({ prepareOfflineBasemap }) => prepareOfflineBasemap(offlineRenderer, basemapLook))
      .catch(() => null);
    if (offlineStyle !== null) {
      style = offlineStyle as unknown as MapStyleSpec;
      drawingOfflineBasemap = true;
      offlineLook = basemapLook;
      container.setAttribute(MAP_BASEMAP_ATTRIBUTE, "offline");
    }
  }
  // Connectivity is a live fact, not a start-up one: the map is built once and
  // has to survive the signal disappearing underneath it.
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("offline", onDeviceOffline);
  // Two independent StrictMode creates can both be past the first claim sweep;
  // sweeping again after the await keeps "one host per container" true whichever
  // one resolves last.
  const claimedAfterLoad = claimedContainers.get(container);
  if (claimedAfterLoad !== undefined) claimedAfterLoad.dispose();

  // Night contrast opens dark from the first frame instead of flashing the day map.
  if (renderer !== null && basemapLook === "night" && !drawingOfflineBasemap) {
    const night = await bounded(loadNightStyle);
    // No dark style (no token, or the fetch failed): the map opens with the
    // scrim over the configured basemap instead of a bright map the rider did
    // not ask for.
    if (night !== null) style = night;
  }
  if (renderer !== null && basemapLook === "map" && !drawingOfflineBasemap) style = (await bounded(loadDayStyle)) ?? style;
  if (basemapLook === "night") container.setAttribute("data-basemap-look", "night");

  claimedContainers.set(container, host);
  publishStatus({ state: "loading", reason: null });
  if (renderer === null) failAttempt("renderer-unavailable");
  else createAttempt(renderer);

  return host;
}
