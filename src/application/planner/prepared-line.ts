/**
 * Lines that came with the ride instead of from a plan of this page: a Library
 * ride, a saved one, an import, or the ride kept from last time.
 */

import type { RouteCandidate } from "@/domain/route/types";

/** Where a handed-over line came from. Absent means a catalog route. */
export type PreparedRouteOrigin = "catalog" | "saved" | "import" | "planned";

/** Diagnostics names for a handed-over line; never rider copy. */
export const PREPARED_PROVIDER: Readonly<Record<PreparedRouteOrigin, string>> = {
  catalog: "explore-catalog",
  saved: "saved-line",
  import: "imported-track",
  planned: "kept-plan",
};

/** Whether this answer is such a line: no attempt of the planner made it, so its generation says nothing. */
export function isPreparedCandidate(candidate: Pick<RouteCandidate, "provider"> | undefined): boolean {
  return candidate !== undefined && Object.values(PREPARED_PROVIDER).includes(candidate.provider.providerId);
}
