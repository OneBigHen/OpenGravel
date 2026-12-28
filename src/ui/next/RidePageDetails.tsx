"use client";

/**
 * What a Library ride's page says under its numbers, in the order the home says
 * it about a planned ride: climbs, the road, gas, then what the ride is like.
 */

import { useMemo, type ReactNode } from "react";

import type { CatalogEntry } from "@/application/explore/catalog";
import { isStopping, noticeText, type LineNotice } from "@/application/route-intelligence/line-check";
import type { RideTruth, RideTruthLine } from "@/application/planner/ride-truth";
import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import type { Worth } from "@/application/route-library/worth";
import { PlannerElevationProfile } from "@/ui/planner/PlannerElevationProfile";
import { PlannerFuelAlong } from "@/ui/planner/PlannerFuelAlong";
import { RideTruthLines } from "@/ui/planner/RideTruthLines";

export function RideClimbs({ entry, source }: { readonly entry: CatalogEntry; readonly source: PreparationProviderRegistry["elevationProfile"] }) {
  const route = useMemo(() => ({ routeId: entry.id, geometry: entry.geometry, distanceMeters: (entry.distanceKm ?? 0) * 1000, durationSeconds: (entry.estimatedTimeMinutes ?? 0) * 60 }),
    [entry.id, entry.geometry, entry.distanceKm, entry.estimatedTimeMinutes]);
  if (source === undefined || entry.geometry.length < 2) return null;
  return <section><PlannerElevationProfile route={route} source={source} tint={0} surface={undefined} expandedBySheet /></section>;
}

export function RideGas({ entry, source, usableRangeMiles }: {
  readonly entry: CatalogEntry;
  readonly source: PreparationProviderRegistry["mapLayers"];
  readonly usableRangeMiles: number | null;
}) {
  const route = useMemo(() => ({ routeId: entry.id, geometry: entry.geometry }), [entry.id, entry.geometry]);
  if (source === undefined || entry.geometry.length < 2) return null;
  return <section><PlannerFuelAlong title="Gas" headingLevel="h2" route={route} source={source} usableRangeMiles={usableRangeMiles} /></section>;
}

/** The three truth lines, with the source's own claims about surface, track and access said once, beside them. */
export function RideRoad({ truth, worth, notices = [], water = null }: {
  readonly truth: RideTruth;
  readonly worth: Worth | null;
  /** The roads behind the checked line, in the authorities' words. */
  readonly notices?: readonly LineNotice[];
  /** The water crossings on it. */
  readonly water?: ReactNode;
}) {
  const claims = worth?.truth ?? [];
  const claimed = claims.find((line) => line.key === "surface")?.text;
  const surface: RideTruthLine = claimed === undefined ? truth[0] : { ...truth[0], text: claimed };
  return (
    <section>
      <h2>The road</h2>
      <div className="og-truth">
        <RideTruthLines truth={[surface, truth[1], truth[2]]} riderReports={false} />
        {notices.map((notice) => (
          <p key={notice.message} className="og-truth__line" data-truth="notice"><span className="og-truth__dot" data-tone={isStopping(notice.code) ? "bad" : "warn"} aria-hidden="true" /><span className="og-truth__text">{noticeText(notice)}</span></p>
        ))}
        {claims.filter((line) => line.key !== "surface").map((line) => (
          <p key={line.key} className="og-truth__line" data-truth={line.key}><span className="og-truth__dot" data-tone="unknown" aria-hidden="true" /><span className="og-truth__text">{line.text}</span></p>
        ))}
      </div>
      {water}
    </section>
  );
}
