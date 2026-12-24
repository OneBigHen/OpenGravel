/**
 * The one honest surface sentence on a route preview: how much of the ride is
 * dirt or gravel, and how much nobody knows. Unknown is never rounded away
 * (CLAUDE.md core invariant): a ride with any unknown stretch says so, even
 * when it is under a mile.
 */

import type { SurfaceMeters } from "@/application/roads/engine-road-evidence";

const METERS_PER_MILE = 1609.344;

/** Under this the sums of a ride's parts differ by rounding alone. */
export const ROUNDING_METERS = 0.5;

/**
 * What may be said about a ride's surface, from raw metres. Every card, detail
 * and saved ride asks this one question, and rounds only what it prints.
 */
export type SurfaceVerdict = "unmeasured" | "loose" | "paved-where-known" | "paved-by-road-type" | "paved";

export function surfaceVerdict(surface: SurfaceMeters | null | undefined): SurfaceVerdict {
  if (surface == null || !(surface.paved + surface.gravel + surface.dirt > ROUNDING_METERS)) return "unmeasured";
  if (surface.gravel + surface.dirt > ROUNDING_METERS) return "loose";
  if (surface.unknown > 0) return "paved-where-known";
  return surface.inferred > ROUNDING_METERS ? "paved-by-road-type" : "paved";
}

/** `6.3`, `24`, `<0.1`: miles as a card prints them. Something is never printed as nothing. */
export function milesWords(meters: number): string {
  const miles = meters / METERS_PER_MILE;
  return miles >= 9.95 ? String(Math.round(miles)) : miles >= 0.05 ? String(Number(miles.toFixed(1))) : meters > 0 ? "<0.1" : "0";
}

/** `null` when no stretch of the ride is unmeasured. */
export function unknownMilesWords(surface: SurfaceMeters | null | undefined): string | null {
  return surface != null && surface.unknown > 0 ? milesWords(surface.unknown) : null;
}

export interface SurfaceShares {
  readonly paved: number;
  readonly gravel: number;
  readonly dirt: number;
  readonly unknown: number;
  /** Part of `paved` read from the kind of road, not from a recorded surface. */
  readonly inferred?: number;
}

export interface SurfaceFacts {
  /** Dirt plus gravel, 0–1. */
  readonly unpavedShare: number;
  /** Miles of unknown surface; `null` when the ride length is not known. */
  readonly unknownMiles: number | null;
  /** e.g. `41% gravel · 3 mi surface unknown`, `all paved`, `surface unknown`. */
  readonly line: string;
}

function unknownPart(share: number, distanceMeters: number | undefined): string {
  if (distanceMeters === undefined || !(distanceMeters > 0)) return `${Math.max(1, Math.round(share * 100))}% surface unknown`;
  const miles = (share * distanceMeters) / METERS_PER_MILE;
  return miles < 0.5 ? "<1 mi surface unknown" : `${Math.round(miles)} mi surface unknown`;
}

export function surfaceFacts(strip: SurfaceShares | undefined, distanceMeters?: number): SurfaceFacts {
  if (strip === undefined) return { unpavedShare: 0, unknownMiles: null, line: "surface unknown" };
  const total = strip.paved + strip.gravel + strip.dirt + strip.unknown;
  if (!(total > 0)) return { unpavedShare: 0, unknownMiles: null, line: "surface unknown" };
  const share = (value: number): number => value / total;
  const unpaved = share(strip.gravel + strip.dirt);
  const unknown = share(strip.unknown);
  const unknownMiles = distanceMeters !== undefined && distanceMeters > 0 ? (unknown * distanceMeters) / METERS_PER_MILE : null;
  if (unknown >= 0.999) return { unpavedShare: 0, unknownMiles, line: "surface unknown" };
  const parts: string[] = [];
  if (unpaved > 0) {
    const word = strip.dirt > 0 && strip.gravel > 0 ? "dirt & gravel" : strip.dirt > 0 ? "dirt" : "gravel";
    parts.push(`${Math.max(1, Math.round(unpaved * 100))}% ${word}`);
  } else if (unknown === 0) {
    parts.push((strip.inferred ?? 0) > 0 ? "paved" : "all paved");
  } else {
    // Never "no gravel found" beside an unknown stretch: what is known is paved.
    parts.push("paved where known");
  }
  if (unknown > 0) parts.push(unknownPart(unknown, distanceMeters));
  return { unpavedShare: unpaved, unknownMiles, line: parts.join(" · ") };
}
