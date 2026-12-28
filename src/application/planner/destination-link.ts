/**
 * `/?to=40.31000,-75.13000&name=Farmers%20Market`: another site's "Ride there".
 *
 * The link is a stranger's input: the coordinate is checked, the name is cut
 * short and only ever drawn as text, and anything wrong is ignored in silence.
 */

import type { Coordinate } from "@/domain/ride/types";

export const DESTINATION_NAME_MAX = 80;
const UNNAMED = "Shared place";
const PAIR = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

export interface DestinationLink {
  readonly coordinate: Coordinate;
  readonly name: string;
}

export function parseDestinationLink(search: string): DestinationLink | null {
  const params = new URLSearchParams(search);
  const pair = PAIR.exec(params.get("to") ?? "");
  if (pair === null) return null;
  const lat = Number(pair[1]);
  const lon = Number(pair[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // Control and direction-override characters are dropped, not shown.
  const name = Array.from((params.get("name") ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim())
    .slice(0, DESTINATION_NAME_MAX).join("").trim();
  return { coordinate: { lat, lon }, name: name === "" ? UNNAMED : name };
}

/** The address without the link's own parameters; everything else is kept. */
export function withoutDestination(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("to");
  url.searchParams.delete("name");
  return url.toString();
}
