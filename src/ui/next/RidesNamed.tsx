"use client";

/**
 * "Where to?" typed as a road or a ride ("route 611", "hawk mountain"): the
 * ready-made rides by that name, under the places, or over them when the words
 * name a road. The library's list is on the phone after the first look, so this
 * works with no signal too. Nothing shows until it is here, or if it fails.
 */

import { useEffect, useMemo, useState } from "react";

import { PLACE_CATEGORIES } from "@/application/geocoding/place-query";
import { loadRouteLibrary } from "@/application/route-library/client";
import { namesARoad, ridesNamed } from "@/application/route-library/discover";
import type { IndexRow } from "@/application/route-library/types";
import type { Coordinate } from "@/domain/ride/types";
import { RideRows } from "@/ui/next/NearbyRides";

export function RidesNamed({ query, from }: { readonly query: string; readonly from: Coordinate | undefined }) {
  const [library, setLibrary] = useState<readonly IndexRow[]>([]);
  useEffect(() => {
    let live = true;
    void loadRouteLibrary().then((loaded) => { if (live && loaded !== null) setLibrary(loaded.rows); }, () => undefined);
    return () => { live = false; };
  }, []);
  const lat = from?.lat, lon = from?.lon;
  const rows = useMemo(() => (PLACE_CATEGORIES.has(query.trim().toLowerCase()) ? []
    : ridesNamed(library, query, lat === undefined || lon === undefined ? undefined : [lat, lon])), [library, query, lat, lon]);
  if (rows.length === 0) return null;
  return (
    // Focus stays in the field: the list closing under the finger would move the row it is on.
    <section className="og-next__named" data-first={namesARoad(query)} aria-labelledby="next-rides-named" onMouseDown={(event) => event.preventDefault()}>
      <h2 id="next-rides-named">Ready-made rides</h2>
      <RideRows rows={rows} from={from} label="Ready-made rides" testId="next-rides-named" />
    </section>
  );
}
