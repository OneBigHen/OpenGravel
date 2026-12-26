"use client";

import { activeBike, snapshotOf } from "@/application/garage/garage-model";
import { approachStylesFor } from "@/application/ride-session/approach-style";
import { createLocalStorageGarageStorage } from "@/infrastructure/storage/garage-storage";
import { useEffect, useMemo, useState } from "react";

import { createBrowserMiles } from "@/app/miles-client";
import { createLibraryService } from "@/application/library/library-service";
import { createImportService } from "@/application/import/import-service";
import { createLocalStorageBootstrapPointer } from "@/infrastructure/storage/bootstrap-pointer";
import { createRideRepository } from "@/infrastructure/storage/ride-repository";
import { createWorkerImportParser } from "@/infrastructure/import/worker-client";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createIndexedDbImportBlobStore } from "@/infrastructure/storage/indexeddb-import-blob-store";
import { RidesLibrary } from "@/ui/rides/RidesLibrary";
import { createHttpMapLayersSource } from "@/infrastructure/map-layers/http-map-layers-source";
import { createRoadProgressReader } from "@/application/roads/explorable-roads";
import { createLocalStorageRiderSettings } from "@/infrastructure/storage/rider-settings-storage";
import { createBrowserRidePackService } from "@/app/ride-pack-client";

/** The ways to a far start that the bike in the garage may take. */
const bikeWays = () => approachStylesFor(snapshotOf(activeBike(createLocalStorageGarageStorage().read())));

/** Browser composition root for the rides library and its IndexedDB adapter. */
export function RidesClient({ mapboxToken }: { readonly mapboxToken?: string } = {}) {
  const repository = useMemo(
    () => createRideRepository({ bootstrapPointer: createLocalStorageBootstrapPointer() }),
    [],
  );
  const blobStore = useMemo(() => createIndexedDbImportBlobStore(), []);
  const geometryStore = useMemo(() => createIndexedDbGeometryStore(), []);
  const service = useMemo(() => createLibraryService(repository, { blobStore, geometryStore }), [repository, blobStore, geometryStore]);
  const importService = useMemo(() => createImportService({
    blobStore,
    geometryStore,
    libraryService: service,
    parse: createWorkerImportParser(),
  }), [blobStore, geometryStore, service]);
  // The rider's own unit system, read after mount: the first render cannot see
  // device storage, and a card must not print miles to a rider who chose km.
  const riderSettings = useMemo(() => createLocalStorageRiderSettings(), []);
  const [units, setUnits] = useState<"imperial" | "metric">("imperial");
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setUnits(riderSettings.read().units));
    return () => window.cancelAnimationFrame(frame);
  }, [riderSettings]);
  const roadProgressReader = useMemo(
    () => createRoadProgressReader({
      listExploreRides: () => service.listExploreRides?.() ?? Promise.resolve([]),
      mapLayersSource: createHttpMapLayersSource(),
    }),
    [service],
  );
  const ridePacks = useMemo(() => createBrowserRidePackService(service, { rides: repository, geometry: geometryStore }), [service, repository, geometryStore]);
  const milesFor = useMemo(() => createBrowserMiles(service, geometryStore), [service, geometryStore]);
  return <RidesLibrary
    milesFor={milesFor}
    service={service}
    ridePacks={ridePacks}
    bikeWays={bikeWays}
    importService={importService}
    roadProgressReader={roadProgressReader}
    geometryStore={geometryStore}
    units={units}
    {...(mapboxToken === undefined ? {} : { mapboxToken })}
  />;
}
