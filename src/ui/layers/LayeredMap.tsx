"use client";

import dynamic from "next/dynamic";
import { onDemand } from "@/ui/on-demand";

/**
 * The planner map with the rider's map layers (UX rework phase 8): the layer
 * scene merged into the map scene, taps on layer features consumed into a
 * card, and the Layers control in the map's control cluster. Without a source
 * this renders the plain map.
 */

import { useCallback, useMemo, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";

import type { MapExtent } from "@/application/map/build-map-scene";
import type { MapLoadStatus } from "@/application/map/map-host";
import type { MapIntent } from "@/application/map/types";
import type { MapLayersSource } from "@/application/map-layers";
import type { Coordinate } from "@/domain/ride/types";
import {
  readLookChoice,
  readSeasonChoice,
  subscribeLookChoice,
  writeLookChoice,
  writeSeasonChoice,
  type BasemapLook,
} from "@/ui/map/basemap-look";
import { PlannerMap } from "@/ui/map/PlannerMap";

import { MapLayersPanel, type MapStyleChoice } from "./MapLayersPanel";
import { MapLegendChip } from "./MapLegendChip";
import { RadarTimeline } from "./RadarTimeline";
import { useMapLayers } from "./useMapLayers";

const InfoFeatureCard = dynamic(onDemand(() => import("./InfoFeatureCard").then((mod) => mod.InfoFeatureCard), "Details need a signal."), { loading: () => <p className="og-composer__reason" role="status">Loading map details…</p> });

type PlannerMapProps = ComponentProps<typeof PlannerMap>;

export interface MapLayersProps {
  readonly source: MapLayersSource;
  readonly onAddStop?: (coordinate: Coordinate, name: string) => void;
  readonly onAvoidRoad?: (geometry: readonly Coordinate[], name: string) => void;
  /** Where the rider is coming from, so a tapped road is entered at the near end. */
  readonly rideRoadReference?: Coordinate | null;
  /** Present when the host can add a road's two via points as stops. */
  readonly onRideRoad?: (entry: Coordinate, exit: Coordinate, name: string) => void;
  /**
   * Present when the host can open a curated catalog ride in the planner
   * (first-minute wow, W5): the same handoff Explore's "Ride this" uses.
   */
  readonly onRideThisRoute?: (routeId: string) => Promise<void> | void;
  /**
   * Map taps are armed for placing points (Breadcrumb, start, destination): a
   * tap on a trail or contour line is a tap on the map there, so it places the
   * point instead of opening the line's card.
   */
  readonly inert?: boolean;
}

export function LayeredMap({
  layers,
  panelSettings,
  mapStyleInSheet = false,
  ...map
}: PlannerMapProps & {
  readonly layers?: MapLayersProps | undefined;
  /** Rows another surface owns, rendered inside the layers sheet (Places). */
  readonly panelSettings?: ReactNode;
  /** Let the sheet own the basemap style choice instead of the map's button. */
  readonly mapStyleInSheet?: boolean;
}) {
  if (layers === undefined) return <PlannerMap {...map} />;
  return (
    <LayeredMapWith
      map={map}
      layers={layers}
      panelSettings={panelSettings}
      mapStyleInSheet={mapStyleInSheet}
    />
  );
}

function LayeredMapWith({
  map,
  layers,
  panelSettings,
  mapStyleInSheet,
}: {
  readonly map: PlannerMapProps;
  readonly layers: MapLayersProps;
  readonly panelSettings: ReactNode;
  readonly mapStyleInSheet: boolean;
}) {
  // The remembered look is an external, per-device value: the server snapshot
  // is the default so hydration agrees, then the stored choice arrives. Writing
  // it notifies this store, so the sheet and the map change in one commit.
  const look = useSyncExternalStore(subscribeLookChoice, readLookChoice, () => "map" as const);
  const season = useSyncExternalStore(subscribeLookChoice, readSeasonChoice, () => null);
  const [lookOptions, setLookOptions] = useState<readonly BasemapLook[]>(["map"]);
  const chooseLook = useCallback((next: BasemapLook): void => {
    writeLookChoice(next);
  }, []);
  const mapStyle = useMemo<MapStyleChoice>(
    () => ({ look, options: lookOptions, onChoose: chooseLook, season, onSeason: writeSeasonChoice }),
    [look, lookOptions, chooseLook, season],
  );
  const cameraRoute = useMemo(() => {
    const route = map.scene.routes.find((candidate) => candidate.id === map.scene.selectedRouteId);
    if (route === undefined || route.geometry.length < 2) return null;
    return route.geometry.map((coordinate) => [coordinate.lon, coordinate.lat] as const);
  }, [map.scene.routes, map.scene.selectedRouteId]);
  /*
    Layer data waits for the renderer's first frame (W1): the map paints before
    this page asks for gravel, twisty roads or curated rides, so a cold open is
    never held back by a provider. The host's own status is forwarded unchanged.
  */
  const [mapReady, setMapReady] = useState(false);
  const { onLoadStatus } = map;
  const handleLoadStatus = useCallback((status: MapLoadStatus): void => {
    setMapReady(status.state === "ready");
    onLoadStatus?.(status);
  }, [onLoadStatus]);
  // The legend chip and the Layers button open one sheet (W1).
  const [panelOpen, setPanelOpen] = useState(false);
  const view = useMapLayers(layers.source, cameraRoute, mapReady);
  const { enabled, selected } = view;
  // While a ride is shown the discovery layers are dimmed to a third, so the
  // legend explains nothing and would sit on the ride's destination pin.
  const rideShown = map.scene.routes.some((route) => route.state === "selected");
  const legendVisible = map.scene.mode !== "ride" && !rideShown && selected === null && (enabled.includes("gravel") || enabled.includes("great-roads"));
  const legend = legendVisible ? <MapLegendChip onOpen={() => setPanelOpen(true)} mapReady={mapReady} /> : undefined;
  const scene = useMemo(
    () => (view.scene === undefined ? map.scene : { ...map.scene, infoLayers: view.scene }),
    [map.scene, view.scene],
  );
  const { interceptIntent } = view;
  const { onIntent, onViewport } = map;
  const inert = layers.inert === true;
  const intercept = useCallback(
    (intent: MapIntent): void => {
      // A contour line is the ground's shading, not a place: a tap on it is a tap on the map, not a card
      // ("A line every 50 ft…" stood under the ride's sheets, owner 2026-12-25).
      const passThrough = intent.type === "info-feature-click" && (inert || intent.featureId.startsWith("contour:"));
      const tap: MapIntent = passThrough ? { type: "map-click", coordinate: intent.coordinate } : intent;
      const forwarded = interceptIntent(tap);
      if (forwarded !== null) onIntent(forwarded);
    },
    [inert, interceptIntent, onIntent],
  );
  const layerViewport = view.onViewport;
  const viewport = useCallback(
    (extent: MapExtent): void => {
      layerViewport(extent);
      onViewport?.(extent);
    },
    [layerViewport, onViewport],
  );
  const { select } = view;
  const { onAddStop, onRideRoad, onAvoidRoad, rideRoadReference, onRideThisRoute } = layers;
  const addStop = useMemo(
    () =>
      onAddStop === undefined
        ? undefined
        : (coordinate: Coordinate, name: string): void => {
            onAddStop(coordinate, name);
            select(null);
          },
    [onAddStop, select],
  );
  const rideRoad = useMemo(
    () =>
      onRideRoad === undefined
        ? undefined
        : (entry: Coordinate, exit: Coordinate, name: string): void => {
            onRideRoad(entry, exit, name);
            select(null);
          },
    [onRideRoad, select],
  );

  return (
    <>
      <PlannerMap
        {...map}
        {...(mapStyleInSheet ? { look, onLookChange: chooseLook, onLookOptions: setLookOptions } : {})}
        scene={scene}
        onIntent={intercept}
        onViewport={viewport}
        onLoadStatus={handleLoadStatus}
        legend={legend}
        terrain3d={map.terrain3d === true || view.enabled.includes("terrain-3d")}
        onToggleTerrain3d={() => view.toggle("terrain-3d")}
        onLayerStatus={view.onLayerStatus}
      />
      <div className="og-layers-overlay">
        <MapLayersPanel
          freshness={view.freshness}
          enabled={view.enabled}
          status={view.status}
          counts={view.counts}
          cameraRouteOnly={view.cameraRouteOnly}
          cameraRouteAvailable={view.cameraRouteAvailable}
          onToggleCameraRouteOnly={view.toggleCameraRouteOnly}
          onToggle={view.toggle}
          onToggleLens={view.toggleSet}
          onClearAll={view.clearAll}
          open={panelOpen}
          onOpenChange={setPanelOpen}
          {...(mapStyleInSheet ? { mapStyle } : {})}
          {...(panelSettings === undefined ? {} : { settings: panelSettings })}
        />
        {view.radar === null ? null : <RadarTimeline radar={view.radar} />}
        {view.selected === null ? null : (
          <InfoFeatureCard
            feature={view.selected}
            onClose={() => select(null)}
            onAddStop={addStop}
            rideRoadReference={rideRoadReference}
            onRideRoad={rideRoad}
            onRideThisRoute={onRideThisRoute}
            onAvoidRoad={onAvoidRoad === undefined ? undefined : (geometry, name) => { onAvoidRoad(geometry, name); select(null); }}
          />
        )}
      </div>
    </>
  );
}
