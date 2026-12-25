import type { LibraryServicePort } from "@/application/library/library-service";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import { activeBike, snapshotOf } from "@/application/garage/garage-model";
import { fetchRoadUnder } from "@/application/planner/road-under";
import type { BestMiles } from "@/application/ride-metrics/best-miles";
import { createShareService } from "@/application/sharing/share-commands";
import type { RideId } from "@/domain/ride/ids";
import { createLocalStorageGarageStorage } from "@/infrastructure/storage/garage-storage";
import { createHomeLocationStorage } from "@/infrastructure/storage/home-location-storage";
import { createPublishedShareRepository } from "@/infrastructure/storage/published-share-repository";
import { createShareRepository } from "@/infrastructure/storage/share-repository";
import type { MilesPort } from "@/ui/ride/BestMiles";

export type MilesPortFor = (rideId: RideId, found: BestMiles | null | undefined) => MilesPort;

/** What a ride's card needs from this browser to keep, share and build on its best miles. */
export function createBrowserMiles(library: LibraryServicePort, geometryStore: GeometryStore): MilesPortFor {
  return (rideId, found) => ({
    rideId, found,
    track: async () => (await library.loadExportSource?.(rideId))?.recordedTrack?.coordinates ?? null,
    homes: () => { const home = createHomeLocationStorage().read(); return home.status === "found" ? [home.coordinate] : []; },
    deps: () => ({ library, geometryStore, roadUnder: fetchRoadUnder, bike: snapshotOf(activeBike(createLocalStorageGarageStorage().read())) }),
    share: createShareService({ repository: createPublishedShareRepository(createShareRepository()), linkBase: window.location.origin }),
    // A full load, deliberately: the planner restores its ride once, at boot.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the planner restores a ride only at boot
    leave: () => { window.location.assign("/"); },
  });
}
