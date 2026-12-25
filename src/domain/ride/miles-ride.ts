import { isKeptStretch } from "@/domain/road/spans";
import type { RideDocument } from "./types";

/** A road to build a ride around, and nothing else yet: no start, no finish, no places. */
export function isMilesRide({ intent }: Pick<RideDocument, "intent">): boolean {
  return intent.start === null && intent.finish === null && intent.stops.length === 0 && intent.shaping.length === 0 && intent.sketch === null && intent.roadSpans.some(isKeptStretch);
}
