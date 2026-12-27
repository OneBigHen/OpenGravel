import { openWords, type OpeningHours } from "@/application/places/opening-hours";

import "./place-open.css";

/** "Open till 9 pm" or "Closed, opens 11 am"; nothing at all when nobody has said. */
export function PlaceOpen({ place, after = "" }: { readonly place: { readonly hours?: OpeningHours; readonly openNow?: boolean }; readonly after?: string }) {
  // The list is drawn anew at every search, so the clock is read then.
  const said = openWords(place);
  return said === null ? null : <><span className="og-place-open" data-open={said.open}>{said.words}</span>{after}</>;
}
