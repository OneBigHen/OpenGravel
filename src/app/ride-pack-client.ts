/**
 * Browser composition for "Keep for no signal" (R3-7): the ride-pack service
 * wired to Cache Storage, IndexedDB and the rider's saved rides.
 */

import type { LibraryService } from "@/application/library/library-service";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import { createRidePackService, type KeepSource, type RidePackService } from "@/application/offline/ride-pack";
import { stopsToKeep } from "@/application/offline/kept-stops";
import type { RideRepositoryPort } from "@/application/persistence/ride-repository";
import { fetchLineFacts } from "@/application/planner/start-with-turns";
import { surfaceRunSpans } from "@/application/roads/engine-road-evidence";
import { fetchWaterCrossings } from "@/application/water/fetch-crossings";
import type { RideId } from "@/domain/ride/ids";
import { createHttpMapLayersSource } from "@/infrastructure/map-layers/http-map-layers-source";
import {
  createCacheRideTileStore,
  createIndexedDbRidePackStore,
  rideHasSpaceFor,
} from "@/infrastructure/offline/ride-pack-stores";

/** `from` is where a saved ride and its places are read, to look for its ways home. */
export function createBrowserRidePackService(library?: Pick<LibraryService, "savedRideLine">, from?: { readonly rides: RideRepositoryPort; readonly geometry: GeometryStore }): RidePackService {
  return createRidePackService({
    loadRide: async (rideId): Promise<KeepSource | null> => {
      const saved = await library?.savedRideLine(rideId as RideId);
      if (saved == null) return null;
      const surfaceRuns = surfaceRunSpans(saved.line.evidence["surfaceMix"]);
      return {
        rideId,
        title: saved.title,
        line: saved.line.geometry,
        ...(saved.line.instructions === undefined
          ? { facts: (signal: AbortSignal) => fetchLineFacts(saved.line.geometry, fetch, signal) }
          : { instructions: saved.line.instructions }),
        ...(surfaceRuns === null ? {} : { surfaceRuns }),
        stops: (signal) => stopsToKeep(createHttpMapLayersSource(), saved.line.geometry, signal),
        water: async (signal) => (await fetchWaterCrossings(saved.line.geometry, fetch, signal))?.alongMeters ?? null,
        ...(from === undefined ? {} : {
          waysHome: async (ride, found, signal) => {
            // Asked for when a ride is kept, and not before.
            const [{ createWaysOff }, { createClientRouteCandidateProvider }, loaded] = await Promise.all([
              import("@/application/ride-session/ways-off"), import("@/application/planner/client-planning-service"), from.rides.loadRide(rideId as RideId),
            ]);
            if (loaded === null || !loaded.ok || signal.aborted) return;
            await createWaysOff({ ...from, provider: createClientRouteCandidateProvider() }).homes({ document: loaded.document, route: { ...ride, ...(saved.line.durationSeconds === null ? {} : { durationSeconds: saved.line.durationSeconds }) }, found, signal });
          },
        }),
      };
    },
    tiles: createCacheRideTileStore(),
    packs: createIndexedDbRidePackStore(),
    hasSpaceFor: rideHasSpaceFor,
  });
}
