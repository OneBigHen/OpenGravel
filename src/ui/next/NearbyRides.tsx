"use client";

/**
 * Where we make no loops of our own, the national library still has rides: the
 * best three around the rider, each with its line, how far off it starts and
 * how long it is. Nothing shows until they are here, and nothing if they fail.
 */

import Link from "next/link";
import { useEffect, useState } from "react";

import { loadRouteLibrary } from "@/application/route-library/client";
import { awayWords, ridesNear } from "@/application/route-library/discover";
import { typeWord } from "@/application/route-library/row-words";
import type { IndexRow } from "@/application/route-library/types";
import type { Coordinate } from "@/domain/ride/types";
import { ShapeThumb } from "@/ui/explore/RoutesList";
import { RowMiles } from "@/ui/next/LibraryTabs";

const SHOWN = 3;
/** A ride out to the start, the ride, and home again is still one day. */
const DAY_RIDE_MILES = 160;
const NEAR_MILES = 40;

export function NearbyRides({ from }: { readonly from: Coordinate }) {
  const [rows, setRows] = useState<readonly IndexRow[]>([]);
  const { lat, lon } = from;
  useEffect(() => {
    let live = true;
    void loadRouteLibrary().then((library) => {
      if (live && library !== null) setRows(ridesNear(library.rows.filter((row) => row.c !== null && row.k !== "trip" && (row.mi ?? 0) <= DAY_RIDE_MILES), [lat, lon], NEAR_MILES, SHOWN, SHOWN).rows.slice(0, SHOWN));
    }, () => undefined);
    return () => { live = false; };
  }, [lat, lon]);
  if (rows.length === 0) return null;
  return (
    <ul className="og-next__near" aria-label="Rides near you" data-testid="next-nearby">
      {rows.map((row) => (
        <li key={row.id}>
          <Link href={`/explore/${encodeURIComponent(row.id)}`}>
            <ShapeThumb card={row.c} name={row.n} className="og-next__near-line" square />
            <span><strong>{row.n}</strong><small>{[awayWords(row, [lat, lon]), typeWord(row)].filter(Boolean).join(" · ")}</small></span>
            <RowMiles meters={row.mi === null ? null : row.mi * 1609.344} timed />
          </Link>
        </li>
      ))}
    </ul>
  );
}
