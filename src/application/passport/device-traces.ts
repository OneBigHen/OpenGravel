/**
 * The rider's recordings as passport traces. Read from this device's library
 * (the same read My rides and the road-progress reader use); nothing here
 * touches the network.
 */

import type { LibraryExploreRide } from "@/application/library/library-service";

import type { PassportTrace } from "./types";

/** Only observed recordings with a real end time and a usable line can stamp. */
export function passportTracesFrom(entries: readonly LibraryExploreRide[]): readonly PassportTrace[] {
  return entries.flatMap((entry): PassportTrace[] => {
    if (entry.document.provenance.type !== "recorded") return [];
    if (entry.riddenAt === undefined || !Number.isFinite(Date.parse(entry.riddenAt)) || entry.geometry.length < 2) return [];
    const title = entry.summary.title.trim();
    return [{
      rideId: entry.summary.rideId,
      ...(title === "" ? {} : { name: title }),
      riddenAt: entry.riddenAt,
      geometry: entry.geometry,
    }];
  });
}
