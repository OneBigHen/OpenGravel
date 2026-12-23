import type { Metadata } from "next";

import { staticRouteMapUrl } from "@/application/map/static-map";
import { formatDistance, formatDuration } from "@/application/planner/measurements";
import type { ShareSnapshot } from "@/domain/sharing/types";

/** A private link: search engines stay out, and the address never leaks to the sites it points at. */
const PRIVATE = { robots: { index: false, follow: false }, referrer: "no-referrer" } as const satisfies Metadata;

/**
 * A shared ride link unfurls in a message as that ride: its name and miles, how
 * long it takes, and its line on a real map. Everything here is already in the
 * public snapshot, so a preview never says more than the page does. A removed or
 * unknown link gets the site's own card, with nothing of the ride left in it.
 */
export function shareMetadata(snapshot: ShareSnapshot | null, mapboxToken: string | undefined): Metadata {
  if (snapshot === null) return { title: "Shared ride · OpenGravel", ...PRIVATE };
  const title = `${snapshot.title} · ${formatDistance(snapshot.rideDistanceMeters ?? snapshot.distanceMeters)}`;
  const credit = snapshot.credit;
  const description = [
    snapshot.rideDurationSeconds === null ? null : `About ${formatDuration(snapshot.rideDurationSeconds)}`,
    snapshot.author === null ? null : `Shared by ${snapshot.author.pseudonym}`,
    credit === undefined ? null : `Route ${credit.author === null ? "from" : `by ${credit.author},`} ${credit.sourceName}`,
    "Open it to ride it",
  ].filter((part) => part !== null).join(" · ");
  const url = mapboxToken === undefined ? null
    : staticRouteMapUrl(snapshot.route.segments.flat(), { token: mapboxToken, width: 600, height: 315, color: "7b4fa0" });
  return {
    title: `${title} · OpenGravel`,
    description,
    ...PRIVATE,
    openGraph: {
      title, description, siteName: "OpenGravel", type: "website",
      ...(url === null ? {} : { images: [{ url, width: 1200, height: 630, alt: `${snapshot.title} on a map` }] }),
    },
    twitter: { card: url === null ? "summary" : "summary_large_image", title, description, ...(url === null ? {} : { images: [url] }) },
  };
}
