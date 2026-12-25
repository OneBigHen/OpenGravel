"use client";

import { useState } from "react";

import { createLibraryService } from "@/application/library/library-service";
import { activeBike, snapshotOf } from "@/application/garage/garage-model";
import { fetchRoadUnder } from "@/application/planner/road-under";
import { openSharedMiles, openSharedRide } from "@/application/sharing/ride-this";
import type { ShareSnapshot } from "@/domain/sharing/types";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createLocalStorageGarageStorage } from "@/infrastructure/storage/garage-storage";
import { rideRepository } from "@/infrastructure/storage/ride-repository";

/**
 * The one action on a public share page: put this exact line in the planner.
 *
 * It uses the browser's own library and geometry stores, then navigates to the
 * planner, which restores the ride from the prepared-route note. Nothing here
 * is a preview or a second planning attempt: the line that was just read is the
 * answer the planner shows.
 */
export function useOpenSharedRide(snapshot: ShareSnapshot, sourceId: string): {
  readonly opening: boolean; readonly message: string | null; readonly open: () => Promise<void>;
} {
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const open = async (): Promise<void> => {
    setOpening(true);
    setMessage(null);
    try {
      const geometryStore = createIndexedDbGeometryStore();
      const library = createLibraryService(rideRepository, { geometryStore });
      if (snapshot.miles === true) await openSharedMiles(snapshot, sourceId, { library, geometryStore, roadUnder: fetchRoadUnder, bike: snapshotOf(activeBike(createLocalStorageGarageStorage().read())) });
      else await openSharedRide(snapshot, sourceId, { library, geometryStore, storage: window.sessionStorage, now: () => new Date().toISOString() });
      // A full load, deliberately: the planner restores its ride once, at boot.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the planner restores a ride only at boot
      window.location.assign("/");
    } catch (error: unknown) {
      setOpening(false);
      setMessage(error instanceof Error && error.message.length > 0 ? error.message : "This ride could not be opened. Check your connection and try again.");
    }
  };
  return { opening, message, open };
}
