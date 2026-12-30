"use client";

import type { ElevationSource } from "@/application/elevation/profile";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import type { Coordinate } from "@/domain/ride/types";
import { RoadStrip } from "@/ui/next/RideCard";
import { useElevationProfile } from "@/ui/planner/useElevationProfile";

const FEET_PER_METER = 3.28084;
/** A flat ride must not read as a mountain range. */
const LEAST_SPAN_METERS = 60;

/**
 * The chosen ride's hills, and under them where its surface is known. It is a
 * glance, not the chart: the details below carry that. No profile is drawn
 * until real heights are in, and nothing unmeasured is ever drawn as pavement.
 */
export function RideProfile({ card, line, source }: {
  readonly card: RouteCardVm;
  readonly line: readonly Coordinate[];
  readonly source: ElevationSource;
}) {
  const state = useElevationProfile(source, card.routeId, line);
  const profile = state?.status === "ready" ? state.profile : null;
  let hills: string | null = null;
  if (profile !== null && profile.totalMeters > 0) {
    const span = Math.max(profile.maxMeters - profile.minMeters, LEAST_SPAN_METERS);
    const points = profile.points.map((point) =>
      `${((point.distanceMeters / profile.totalMeters) * 100).toFixed(2)},${(96 - ((point.elevationMeters - profile.minMeters) / span) * 90).toFixed(1)}`);
    hills = `M${points.join("L")}`;
  }
  return (
    <div className="og-next__profile" data-testid="next-ride-profile">
      {hills === null ? <span className="og-next__hills" /> : (
        <svg className="og-next__hills" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="og-next__hills-fill" d={`${hills}L100,100L0,100Z`} />
          <path d={hills} />
        </svg>
      )}
      <RoadStrip card={card} />
      {profile === null ? null : <span className="og-next__climb">{Math.round(profile.climbMeters * FEET_PER_METER).toLocaleString("en-US")} ft climb</span>}
    </div>
  );
}
