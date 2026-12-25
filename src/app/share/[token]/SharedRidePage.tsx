"use client";

import { useMemo } from "react";

import type { CatalogEntry } from "@/application/explore/catalog";
import { isBlurredRoute } from "@/domain/sharing/privacy";
import { createMapLibreHost } from "@/infrastructure/map/maplibre/host";
import { RideCreditLine } from "@/ui/credit/RideCreditLine";
import type { ExploreMapConfig } from "@/ui/explore/ExploreMap";
import { RidePage } from "@/ui/next/RidePage";
import { OwnerRevoke } from "./OwnerRevoke";
import type { SharedRideProps } from "./SharedRide";
import { useOpenSharedRide } from "./useOpenSharedRide";

/** A ride a friend sent, on the redesign's own ride page. One button puts it on the home, ready to start. */
export function SharedRidePage({ snapshot, token, ownerShareId, basemap, mapboxToken, assetBasePath }: SharedRideProps) {
  const { opening, message, open } = useOpenSharedRide(snapshot, token);
  const line = useMemo(() => snapshot.route.segments.flat(), [snapshot]);
  const map = useMemo<ExploreMapConfig>(() => ({
    basemap,
    hostFactory: mapboxToken === undefined ? createMapLibreHost : (container, options) => createMapLibreHost(container, { ...options, mapboxToken }),
    ...(assetBasePath === undefined ? {} : { assetBasePath }),
  }), [basemap, mapboxToken, assetBasePath]);
  const entry = useMemo<CatalogEntry>(() => ({
    id: `shared-${token}`, source: "personal", name: snapshot.title, region: "", summary: "", bounds: null, geometry: line, provenance: "",
    // The planner's own miles: the shared line may be trimmed at its ends.
    distanceKm: (snapshot.rideDistanceMeters ?? snapshot.distanceMeters) / 1000,
    ...(snapshot.rideDurationSeconds === null ? {} : { estimatedTimeMinutes: snapshot.rideDurationSeconds / 60 }),
    ...(snapshot.credit === undefined ? {} : { credit: snapshot.credit }),
  }), [line, snapshot, token]);
  const miles = snapshot.miles === true;
  const blurred = useMemo(() => isBlurredRoute(snapshot.route), [snapshot]);
  return (
    <RidePage entry={entry} line={line} kind={snapshot.author === null ? miles ? "A road shared with you" : "A ride shared with you" : `Shared by ${snapshot.author.pseudonym}`}
      surface={null} curves={blurred ? "Exact road blurred" : null} away={null} back={{ href: "/", label: "Back to your rides" }} backScroll place="shared" map={map} stillMap={null}
      credit={<RideCreditLine credit={snapshot.credit} />} share={null} save={null} note={null} problem={message} overlay={null}
      primary={<button type="button" className="og-next__go" data-testid="ride-this-shared" aria-busy={opening} disabled={opening} onClick={() => void open()}>{opening ? "Opening…" : miles ? "Build a ride around it" : "Ride this"}</button>}>
      <section><h2>Before you ride</h2>
        {blurred ? <p><strong>The sender blurred the exact road.</strong> The line can sit about 300 feet to either side, so its turns will not match. To ride it, ask them to share it again with the blur off.</p> : null}
        {miles ? <><p>You get loops from where you are that go along this road, the way it was ridden. Nothing starts until you say so.</p>
          <p>Closures were not checked. They are when the rides are found.</p></> : <><p>Ride this puts it on your map, where you can check the surface, weather and light, then start.</p>
          <p>The start and finish may be left off, and closures were not checked.</p></>}
      </section>
      {ownerShareId === null ? null : <OwnerRevoke shareId={ownerShareId} />}
    </RidePage>
  );
}
