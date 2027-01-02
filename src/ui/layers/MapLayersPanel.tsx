"use client";

/**
 * The map-layers control (UX rework phase 8): one round button in the map's
 * control cluster that opens a panel of layers grouped by what a rider asks —
 * live conditions, roads, stops, land and access. Each row is a switch with
 * its colour, a one-line legend and a status; the source and its limits are
 * one tap away, because community-mapped data must never pass for authority.
 *
 * Every row — the four quick sets, the map style radios, the layers and the
 * Places overlay — has the same three parts: one icon tile, the words, and the
 * control on the right.
 */

import "./seasons.css";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  MAP_LAYER_CATEGORIES,
  MAP_LAYER_LENSES,
  RIDER_MAP_LAYERS,
  layerAbout,
  type LayerFreshness,
  type MapLayerDefinition,
  type MapLayerId,
} from "@/application/map-layers";

import { MAP_SEASONS, SEASON_CREDIT, type MapSeason } from "@/application/map/seasons";
import { Icon } from "@/ui/next/icons";
import { routePicturesOff } from "@/application/map/static-map";

import type { MapLayerStatus } from "./useMapLayers";
import { LayerIcon } from "./LayerIcon";
import { LayerSwitch } from "./LayerSwitch";
import { LOOK_LABEL, LOOK_NOTE, type BasemapLook } from "@/ui/map/basemap-look";
import { useActivityMode } from "@/ui/stores/activity-mode";
import { useFrontDoorOption } from "@/ui/stores/front-door-options";

/** The basemap style rows the sheet owns on a phone. */
export interface MapStyleChoice {
  readonly look: BasemapLook;
  readonly options: readonly BasemapLook[];
  readonly onChoose: (look: BasemapLook) => void;
  /** The satellite look's season; `null` is the plain aerial photo. */
  readonly season?: MapSeason | null;
  readonly onSeason?: (season: MapSeason | null) => void;
}

export interface MapLayersPanelProps {
  readonly freshness?: readonly LayerFreshness[];
  readonly enabled: readonly MapLayerId[];
  readonly status: Readonly<Record<MapLayerId, MapLayerStatus>>;
  readonly counts: Readonly<Record<MapLayerId, number>>;
  readonly cameraRouteOnly: boolean;
  readonly cameraRouteAvailable: boolean;
  readonly onToggleCameraRouteOnly: () => void;
  readonly onToggle: (id: MapLayerId) => void;
  /** Turns a lens's whole set of layers on or off together. */
  readonly onToggleLens?: (ids: readonly MapLayerId[]) => void;
  readonly onClearAll: () => void;
  /**
   * The open state, when the host also opens the sheet from somewhere else —
   * the map legend chip (first-minute wow, W1). Omit it and the button owns the
   * state itself, which is what every embedding that has no legend does.
   */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Present when the sheet, not the map's globe button, chooses the basemap. */
  readonly mapStyle?: MapStyleChoice;
  /** Rows owned by another surface (the Places overlay), rendered in the sheet. */
  readonly settings?: ReactNode;
}

/** Mapbox styles that picture each look, for the map type cards. */
const LOOK_PREVIEW_STYLE: Readonly<Record<BasemapLook, string>> = {
  map: "mapbox/outdoors-v12",
  // Night terrain is repainted from Outdoors at load time, so no hosted still
  // exists; the old night style is the closest picture the Static API has.
  night: "mapbox/navigation-night-v1",
  satellite: "mapbox/satellite-streets-v12",
};

/**
 * A small still of each look over the same ridges and river (the Lehigh Gorge
 * at Jim Thorpe), drawn by the Static Images API only when the sheet
 * opens; the browser keeps it after that. Without a public token the card
 * shows a drawn swatch instead.
 */
function lookPreviewUrl(look: BasemapLook): string | null {
  const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
  if (routePicturesOff() || token === undefined || !token.startsWith("pk.")) return null;
  return `https://api.mapbox.com/styles/v1/${LOOK_PREVIEW_STYLE[look]}/static/-75.74,40.87,11.3,0/112x112@2x?attribution=false&logo=false&access_token=${encodeURIComponent(token)}`;
}

/** Map type as picture cards, Google-style: one tap changes the basemap. */
function MapStyleRows({ style }: { readonly style: MapStyleChoice }) {
  return (
    <section className="og-layers__group og-layers__group--style" aria-label="Map type">
      <h3>Map type</h3>
      <ul role="radiogroup" aria-label="Map type" className="og-layers__looks">
        {style.options.map((option) => {
          const on = style.look === option;
          const preview = lookPreviewUrl(option);
          return (
            <li key={option}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                className="og-layers__look"
                data-look={option}
                data-on={on ? "true" : "false"}
                data-testid={`sheet-map-style-${option}`}
                title={LOOK_NOTE[option]}
                onClick={() => style.onChoose(option)}
              >
                <span className="og-layers__look-art" aria-hidden="true">
                  {preview === null ? null : (
                    // eslint-disable-next-line @next/next/no-img-element -- a remote static map, not an optimisable asset
                    <img src={preview} alt="" width={112} height={112} loading="lazy" decoding="async" onError={(event) => { event.currentTarget.hidden = true; }} />
                  )}
                </span>
                <span className="og-layers__name">{LOOK_LABEL[option]}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {style.look !== "satellite" || style.onSeason === undefined ? null : (
        <>
          <div className="og-layers__seasons" role="radiogroup" aria-label="Satellite season">
            {[{ id: null, label: "Sharpest" }, ...MAP_SEASONS].map(({ id, label }) => (
              <button key={label} type="button" role="radio" className="og-chip" aria-checked={(style.season ?? null) === id} data-armed={(style.season ?? null) === id}
                data-testid={`map-season-${id ?? "photo"}`} onClick={() => style.onSeason?.(id)}>{label}</button>
            ))}
          </div>
          {(style.season ?? null) === null ? null : <p className="og-layers__credit">{style.season === "latest" ? "The clearest pass of the last two months." : "How it looked in its last full season."} Zoomed far out you see the plain photo. {SEASON_CREDIT}.</p>}
        </>
      )}
      {lookPreviewUrl("map") === null ? null : <p className="og-layers__credit">Previews © Mapbox © OpenStreetMap</p>}
    </section>
  );
}

/** The colour each quick set wears on its tile. */
const LENS_TINT: Readonly<Record<string, string>> = {
  fun: "var(--og-route)",
  weather: "#397c96",
  traffic: "#d65a36",
  stops: "#b45309",
};

/**
 * Layers that belong to the hiking surface (frozen) and are listed only when
 * Planning activity is Hike: the trail stop layers, Trails and Wind. Nothing
 * is deleted or loses its data; Ride simply does not show it.
 */
const HIKE_ONLY_LAYER_IDS: ReadonlySet<MapLayerId> = new Set([
  "trails",
  "trailheads",
  "water-sources",
  "shelters",
  "summits",
  "wind",
]);

/** The catalog's own hex: several of its colour tokens did not survive the v3 token rename. */
function layerTint(layer: MapLayerDefinition): string {
  return layer.color;
}

/** A map view layer as a square tile: icon over its name, the state under. */
function LayerTile({
  layer,
  on,
  status,
  onToggle,
}: {
  readonly layer: MapLayerDefinition;
  readonly on: boolean;
  readonly status: MapLayerStatus;
  readonly onToggle: () => void;
}) {
  const busy = status === "loading" || status === "zoom-in" || status === "zoom-out" || status === "unavailable" || status === "stale" || status === "flat-offline";
  return (
    <li>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        className="og-layers__tile"
        data-on={on ? "true" : "false"}
        data-testid={`map-layer-${layer.id}`}
        title={layer.legend}
        onClick={onToggle}
      >
        <span className="og-layers__swatch"><LayerIcon id={layer.id} tint={layerTint(layer)} on={on} size={48} /></span>
        <span className="og-layers__name">{layer.name}</span>
        <span className="og-layers__status" data-status={status} role="status" aria-live="polite">
          {busy ? statusText(layer, status, 0) : null}
        </span>
      </button>
    </li>
  );
}

function statusText(layer: MapLayerDefinition, status: MapLayerStatus, count: number): string | null {
  switch (status) {
    case "off":
      return null;
    case "zoom-in":
      return "Zoom in";
    case "zoom-out":
      return "Zoom out";
    case "loading":
      return layer.id === "terrain-3d" ? "Loading terrain" : "Loading…";
    case "unavailable":
      return layer.id === "terrain-3d" ? "Terrain unavailable" : "Couldn’t load";
    case "flat-offline":
      return "Flat offline";
    case "stale":
      return "Out of date";
    case "ready":
      return (layer.kind !== "features" || layer.id === "weather-radar" || layer.id === "hillshade") ? "On" : count === 0 ? "None here" : String(count);
  }
}

function LayerRow({
  layer,
  on,
  status,
  count,
  onToggle,
  extra,
  freshness,
}: {
  readonly layer: MapLayerDefinition;
  readonly on: boolean;
  readonly status: MapLayerStatus;
  readonly count: number;
  readonly onToggle: () => void;
  readonly extra?: ReactNode;
  readonly freshness?: LayerFreshness | undefined;
}) {
  const [about, setAbout] = useState(false);
  const label = statusText(layer, status, count);
  return (
    <li className="og-layers__row" data-on={on ? "true" : "false"}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        className="og-layers__switch"
        data-testid={`map-layer-${layer.id}`}
        onClick={onToggle}
      >
        <span className="og-layers__swatch"><LayerIcon id={layer.id} tint={layerTint(layer)} on={on} /></span>
        <span className="og-layers__text">
          <span className="og-layers__name">{layer.name}</span>
          <span className="og-layers__legend">{layer.legend}</span>
        </span>
        <span className="og-layers__status" data-status={status} role="status" aria-live="polite">
          {label}
        </span>
        <LayerSwitch on={on} />
      </button>
      <button
        type="button"
        className="og-layers__about"
        aria-expanded={about}
        aria-label={`About ${layer.name}`}
        onClick={() => setAbout((open) => !open)}
      >
        i
      </button>
      {about ? (
        <div className="og-layers__caveat" data-testid={`layer-about-${layer.id}`}>
          <p className="og-layers__about-line">{layerAbout(layer.id)}</p>
          <details className="og-layers__data">
            <summary>About this data</summary>
            <p>
              <strong>{layer.source}.</strong> {layer.caveat}
              {freshness === undefined ? null : <> {freshness.source} · {freshness.observedAt === null ? "Retrieved" : "Observed"} {new Date(freshness.observedAt ?? freshness.fetchedAt).toLocaleString()}</>}
            </p>
          </details>
        </div>
      ) : null}
      {on && !about && layer.id === "traffic-cameras" ? <p className="og-layers__caveat og-layers__camera-source" data-testid="camera-provenance">
        {freshness?.source ?? layer.source} · {freshness?.observedAt == null ? "Observation time unknown" : `Observed ${new Date(freshness.observedAt).toLocaleString()}`}{freshness === undefined ? " · Retrieval time unknown" : ` · Retrieved ${new Date(freshness.fetchedAt).toLocaleString()}`}{freshness?.stale ? " · May be out of date" : ""}
      </p> : on && freshness !== undefined && !about ? <p className="og-layers__caveat">
        {freshness.stale ? "May be out of date · " : ""}Updated {new Date(freshness.observedAt ?? freshness.fetchedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
      </p> : null}
      {extra}
    </li>
  );
}

export function MapLayersPanel({
  enabled,
  freshness = [],
  status,
  counts,
  cameraRouteOnly,
  cameraRouteAvailable,
  onToggleCameraRouteOnly,
  onToggle,
  onToggleLens,
  onClearAll,
  open: openProp,
  onOpenChange,
  mapStyle,
  settings,
}: MapLayersPanelProps) {
  const [selfOpen, setOpenState] = useState(false);
  // Either the two-way button owns the state, or the host does and can also
  // open the sheet from the map legend.
  const open = openProp ?? selfOpen;
  const setOpen = useCallback((next: boolean): void => {
    if (openProp === undefined) setOpenState(next);
    onOpenChange?.(next);
  }, [openProp, onOpenChange]);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Traffic cameras are not offered here until Settings turns them on (front door).
  const camerasOffered = useFrontDoorOption("cameras");
  // Riding first: Layers lists what the rider's Planning activity can use. The
  // hiking rows and set (frozen) appear only while planning a hike, and Wind
  // is a hiking row here; every definition and its data stay in the catalog.
  const mode = useActivityMode();
  const lenses = mode === "hike" ? MAP_LAYER_LENSES : MAP_LAYER_LENSES.filter((lens) => lens.id !== "hiking");
  const layers = mode === "hike" ? RIDER_MAP_LAYERS : RIDER_MAP_LAYERS.filter((layer) => !HIKE_ONLY_LAYER_IDS.has(layer.id));
  const offered = (layer: MapLayerDefinition): boolean => layer.id !== "traffic-cameras" || camerasOffered;
  // Escape closes the panel and hands focus back to Layers (PD-03).
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, setOpen]);
  // The count is of what this panel shows, so it agrees with the rows below it.
  const active = layers.filter((layer) => offered(layer) && enabled.includes(layer.id)).length;
  return (
    <div className="og-layers" data-open={open ? "true" : "false"} data-testid="map-layers">
      <button
        type="button"
        className="og-layers__button"
        data-testid="map-layers-toggle"
        aria-label="Layers"
        ref={buttonRef}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <path d="m12 3 9 5-9 5-9-5z" />
          <path d="m3 12.5 9 5 9-5" />
          <path d="m3 17 9 5 9-5" />
        </svg>
        <span className="og-layers__button-label">Layers</span>
        {active === 0 ? null : <span className="og-layers__badge" aria-hidden="true" data-testid="map-layers-dot" />}
      </button>
      {open ? (
        <section className="og-layers__panel" id={panelId} aria-label="Map layers">
          <header className="og-layers__head">
            <h2>Layers</h2>
            <span className="og-layers__active" aria-live="polite">{active === 0 ? "" : `${active} active`}</span>
            {active === 0 ? null : (
              <button type="button" className="og-layers__clear" onClick={onClearAll}>
                Clear all
              </button>
            )}
            <button type="button" className="og-layers__close" aria-label="Close map layers" onClick={() => setOpen(false)}>
              <Icon name="remove" />
            </button>
          </header>
          <div className="og-layers__body">
            {mapStyle === undefined ? null : <MapStyleRows style={mapStyle} />}
            {onToggleLens === undefined ? null : (
              <section className="og-layers__group" aria-label="Quick sets">
              <h3>Quick sets</h3>
              <ul className="og-layers__lenses" aria-label="Quick layer sets">
                {lenses.map((lens) => {
                  const count = lens.layers.filter((id) => enabled.includes(id)).length;
                  const on = count === lens.layers.length;
                  const state = on ? "On" : count === 0 ? "Off" : `${count} of ${lens.layers.length} on`;
                  return (
                    <li key={lens.id}>
                      <button
                        type="button"
                        aria-pressed={on}
                        aria-label={`${lens.name}: ${state}. ${lens.hint}`}
                        className="og-layers__lens"
                        data-on={on ? "true" : "false"}
                        data-testid={`map-lens-${lens.id}`}
                        onClick={() => onToggleLens(lens.layers)}
                      >
                        <span className="og-layers__swatch"><LayerIcon id={lens.id} tint={LENS_TINT[lens.id] ?? "var(--og-primary)"} on={on} size={48} /></span>
                        <span className="og-layers__name">{lens.name}</span>
                        <span className="og-layers__lens-state" data-state={on ? "on" : count === 0 ? "off" : "partial"} aria-hidden="true">{on ? "✓" : count > 0 ? "◐" : "○"} {state}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              </section>
            )}
            {MAP_LAYER_CATEGORIES.map((category) => category.id === "view" ? (
              <section key={category.id} className="og-layers__group" aria-label={category.name}>
                <h3>{category.name}</h3>
                <ul className="og-layers__tiles">
                  {layers.filter((layer) => layer.category === category.id && offered(layer)).map((layer) => (
                    <LayerTile key={layer.id} layer={layer} on={enabled.includes(layer.id)} status={status[layer.id]} onToggle={() => onToggle(layer.id)} />
                  ))}
                </ul>
              </section>
            ) : (
              <section key={category.id} className="og-layers__group" aria-label={category.name}>
                <h3>{category.name}</h3>
                <ul>
                  {layers.filter((layer) => layer.category === category.id && offered(layer)).map((layer) => (
                    <LayerRow
                      key={layer.id}
                      layer={layer}
                      freshness={freshness.find((entry) => entry.layerId === layer.id)}
                      on={enabled.includes(layer.id)}
                      status={status[layer.id]}
                      count={counts[layer.id]}
                      onToggle={() => onToggle(layer.id)}
                      extra={
                        layer.id === "traffic-cameras" && enabled.includes("traffic-cameras") ? (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={cameraRouteOnly}
                            disabled={!cameraRouteAvailable}
                            className="og-layers__subswitch"
                            data-on={cameraRouteOnly ? "true" : "false"}
                            onClick={onToggleCameraRouteOnly}
                          >
                            <span>
                              <strong>Along route only</strong>
                              <small>
                                {cameraRouteAvailable ? "Within about 3 mi of the selected route" : "Select a route first"}
                              </small>
                            </span>
                            <LayerSwitch on={cameraRouteOnly} />
                          </button>
                        ) : null
                      }
                    />
                  ))}
                </ul>
              </section>
            ))}
            {settings}
          </div>
        </section>
      ) : null}
    </div>
  );
}
