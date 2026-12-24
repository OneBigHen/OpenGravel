/**
 * What the road authorities say about a line nobody planned: a ready-made ride
 * is followed as it is, so it is held against the same closures, road work and
 * access rules as a planned route. It reports; it never changes the ride.
 */

import type { LngLat } from "@/application/map-layers";
import { projectAlong } from "@/application/map-layers/along";
import { thinLine } from "@/application/discover/search-area";
import type { EvidenceValue } from "@/domain/evidence/types";
import type { RoadAuthorityFailureCode, RoadAuthorityVerdict, RoadAuthorityWarningCode } from "./coordinator";
import type { RoadAuthorityGeometry } from "./types";
import type { Coordinate } from "@/domain/ride/types";

export interface LineNotice {
  readonly code: RoadAuthorityFailureCode | RoadAuthorityWarningCode;
  readonly message: string;
  /** Miles from the start to where the ride first meets it. */
  readonly mile?: number;
}

export interface LineCheck {
  readonly closures: EvidenceValue<number>;
  readonly access: EvidenceValue<number>;
  /** Worst first: what shuts the road, then what may, then the caveats. */
  readonly notices: readonly LineNotice[];
}

const ORDER: Readonly<Record<LineNotice["code"], number>> = {
  "road-closed": 0,
  "road-closure-reported": 1,
  "access-prohibited": 2,
  "road-restriction-on-route": 3,
  "road-work-on-route": 4,
  "seasonal-access-unverified": 5,
  "road-authority-unavailable": 6,
};
const MAX_NOTICES = 12;

const METERS_PER_MILE = 1609.344;
/** As near as the check itself asks: a point farther off is not the ride's. */
const MET_METERS = 40;

function mileOf(geometry: RoadAuthorityGeometry, line: readonly LngLat[]): number | null {
  const points = geometry.type === "point" ? [geometry.coordinate] : thinLine(geometry.coordinates, 60);
  const met = points.map((point) => projectAlong(line, [point.lon, point.lat])).filter(({ offMeters }) => offMeters <= MET_METERS);
  return met.length === 0 ? null : Math.min(...met.map(({ alongMeters }) => alongMeters)) / METERS_PER_MILE;
}

export function lineCheckOf(verdict: RoadAuthorityVerdict, route: readonly Coordinate[]): LineCheck {
  const line = route.map((point): LngLat => [point.lon, point.lat]);
  return {
    closures: verdict.evidence.closures,
    access: verdict.evidence.access,
    notices: [...verdict.failures, ...verdict.warnings]
      // A feed that did not answer is told by the evidence, not as news about a road.
      .filter((notice) => notice.code !== "road-authority-unavailable")
      .sort((left, right) => ORDER[left.code] - ORDER[right.code])
      .slice(0, MAX_NOTICES)
      .map((notice) => {
        const place = verdict.places?.find(({ message }) => notice.message.startsWith(message));
        const mile = place === undefined ? null : mileOf(place.geometry, line);
        return mile === null ? notice : { ...notice, mile: Math.round(mile * 10) / 10 };
      }),
  };
}

/** What can stop the ride, against what only slows it or is not known. */
export function isStopping(code: LineNotice["code"]): boolean {
  return code === "road-closed" || code === "road-closure-reported" || code === "access-prohibited";
}

/** Notices that can stop the ride, said where the rider presses Start. */
export function stoppingNotices(check: LineCheck): readonly LineNotice[] {
  return check.notices.filter(({ code }) => isStopping(code));
}

/** "Mile 31: Gun Club Road reported closed: …" */
export function noticeText({ message, mile }: LineNotice): string {
  return mile === undefined ? message : `Mile ${mile < 10 ? mile : Math.round(mile)}: ${message}`;
}
