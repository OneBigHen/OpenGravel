"use client";

import { useMemo } from "react";

import { activeBike, snapshotOf } from "@/application/garage/garage-model";
import { createLibraryService } from "@/application/library/library-service";
import { createLocalStorageGarageStorage } from "@/infrastructure/storage/garage-storage";
import { createHomeLocationStorage } from "@/infrastructure/storage/home-location-storage";
import { createLocalStorageBootstrapPointer } from "@/infrastructure/storage/bootstrap-pointer";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createIndexedDbImportBlobStore } from "@/infrastructure/storage/indexeddb-import-blob-store";
import { createRideRepository } from "@/infrastructure/storage/ride-repository";
import { PassportPage } from "@/ui/passport/PassportPage";

/** Browser composition root for the Ride Passport: the same device library My rides reads. */
export function PassportClient() {
  const repository = useMemo(
    () => createRideRepository({ bootstrapPointer: createLocalStorageBootstrapPointer() }),
    [],
  );
  const blobStore = useMemo(() => createIndexedDbImportBlobStore(), []);
  const geometryStore = useMemo(() => createIndexedDbGeometryStore(), []);
  const service = useMemo(() => createLibraryService(repository, { blobStore, geometryStore }), [repository, blobStore, geometryStore]);
  const garageStorage = useMemo(() => createLocalStorageGarageStorage(), []);
  const homeStorage = useMemo(() => createHomeLocationStorage(), []);
  return (
    <PassportPage
      library={service}
      readBike={() => snapshotOf(activeBike(garageStorage.read()))}
      readHome={() => {
        const saved = homeStorage.read();
        return saved.status === "found" ? saved.coordinate : null;
      }}
    />
  );
}
