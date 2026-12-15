/** Rider-facing sentences for the passport's one-line mentions. */

import type { PassportPlace } from "@/application/passport/types";

/** "Knecht's Covered Bridge, Hawk Mountain overlook and 2 more". */
export function placeNames(places: readonly Pick<PassportPlace, "name">[], shown = 2): string {
  const names = places.slice(0, shown).map((place) => place.name);
  const rest = places.length - names.length;
  return rest > 0 ? `${names.join(", ")} and ${rest} more` : names.join(", ");
}

export function stampCount(count: number): string {
  return `${count} ${count === 1 ? "stamp" : "stamps"}`;
}

/** The planned ride's passport line, or null when it passes nothing new. */
export function plannedStampLine(fresh: readonly Pick<PassportPlace, "name">[]): string | null {
  if (fresh.length === 0) return null;
  return `Passport: ${fresh.length} new ${fresh.length === 1 ? "stamp" : "stamps"} on this ride · ${placeNames(fresh)}`;
}

/** A recorded ride's detail line, or null when the ride earned none. */
export function rideStampsLine(earned: readonly Pick<PassportPlace, "name">[]): string | null {
  if (earned.length === 0) return null;
  return `New stamps on this ride: ${placeNames(earned, 3)}`;
}
