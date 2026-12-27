import type { PlaceMatch } from "@/application/geocoding/place-search";
import { openWords } from "@/application/places/opening-hours";

import "./place-open.css";

/** "Open till 9 pm" or "Closed, opens 11 am"; nothing at all when nobody has said. */
export function PlaceOpen({ place, after = "", className = "" }: { readonly place: PlaceMatch; readonly after?: string; readonly className?: string }) {
  // The list is drawn anew at every search, so the clock is read then.
  const said = openWords(place, Date.now());
  return said === null ? null : <><span className={`og-place-open ${className}`.trim()} data-open={said.open}>{said.words}</span>{after}</>;
}
