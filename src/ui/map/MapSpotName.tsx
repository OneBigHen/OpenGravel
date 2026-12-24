"use client";

import { useEffect, useState } from "react";
import type { PlaceMatch, PlaceSearchPort } from "@/application/geocoding/place-search";
import { formatAway } from "@/application/planner/measurements";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** What a screen lends the map so a held spot can say where it is. */
export interface SpotNames {
  readonly reverse: PlaceSearchPort["reverse"];
  /** Where "12 mi away" is counted from; no distance without it. */
  readonly from?: Coordinate;
}

/** The top of the hold menu: what is here, and how far away it is. */
export function MapSpotName({ at, name, names }: { readonly at: Coordinate; readonly name: string | undefined; readonly names: SpotNames }) {
  const { reverse, from } = names;
  const [found, setFound] = useState<{ readonly at: Coordinate; readonly place: PlaceMatch | null } | null>(null);
  useEffect(() => {
    if (name !== undefined) return;
    const controller = new AbortController();
    void reverse(at, { signal: controller.signal }).catch(() => null)
      .then((place) => { if (!controller.signal.aborted) setFound({ at, place }); });
    return () => controller.abort();
  }, [at, name, reverse]);
  const place = name === undefined && found?.at === at ? found.place : null;
  const facts = [place?.context, from === undefined ? undefined : `${formatAway(haversine(from, at))} away`].filter((fact) => fact !== undefined && fact !== "");
  // A spot nobody can name is still a spot: it never borrows a name.
  return (
    <p className="og-map-point-menu__name" data-testid="map-point-name" aria-live="polite">
      <strong>{name ?? place?.name ?? "This spot"}</strong>
      {facts.length === 0 ? null : <small>{facts.join(" · ")}</small>}
    </p>
  );
}
