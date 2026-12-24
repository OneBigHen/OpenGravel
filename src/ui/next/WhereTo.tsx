"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { PlaceMatch } from "@/application/geocoding/place-search";
import type { Coordinate } from "@/domain/ride/types";
import { GoodRoads, type GoodRoadsAsk } from "@/ui/next/GoodRoads";
import { Icon } from "@/ui/next/icons";
import { RidesNamed } from "@/ui/next/RidesNamed";
import { PlaceSearchField } from "@/ui/planner/PlaceSearchField";
import type { ComposerPlaceSearch } from "@/ui/planner/usePlannerPlaces";

type Mark = Parameters<typeof Icon>[0]["name"];
const MARKS: Readonly<Record<string, Mark>> = {
  town: "town", gas: "gas", coffee: "coffee", treat: "coffee", food: "food", bar: "food", beer: "food", shop: "shop", camp: "camp", lodging: "lodging",
  view: "view", peak: "view", park: "park", moto: "moto", road: "ride", home: "home", saved: "star", recent: "recent",
};

/** What a rider stops for, one tap each. */
const STOPS = [
  { label: "Gas", words: "gas", mark: "gas" },
  { label: "Food", words: "food", mark: "food" },
  { label: "Coffee", words: "coffee", mark: "coffee" },
  { label: "Overlooks", words: "overlooks", mark: "view" },
  { label: "Camping", words: "camping", mark: "camp" },
  { label: "Moto shops", words: "motorcycle shop", mark: "moto" },
] as const satisfies readonly { readonly label: string; readonly words: string; readonly mark: Mark }[];

/** "Where to?": type a place or tap a kind of stop, pick one, and the ride there is planned. */
export function WhereTo({ search, from, roads, onGo, onClose }: {
  readonly search: ComposerPlaceSearch;
  /** Where the rider is, or where the ride starts. */
  readonly from: Coordinate | undefined;
  /** Set while there is a ride for a road to go in. */
  readonly roads?: GoodRoadsAsk | undefined;
  readonly onGo: (place: PlaceMatch) => void;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [stop, setStop] = useState<{ readonly text: string } | undefined>(undefined);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    // A dialog focuses its first button; the rider came to type.
    dialog.querySelector("input")?.focus({ preventScroll: true });
  }, []);
  const near = from ?? search.bias;
  // What the field is asking about: the rides by that name are looked up beside the places.
  const [asked, setAsked] = useState("");
  const port = useMemo<typeof search.port>(() => ({ search: (query, options) => { setAsked(query); return search.port.search(query, options); }, reverse: (at, options) => search.port.reverse(at, options) }), [search.port]);
  return (
    <dialog ref={ref} className="og-next__ask og-next__where" aria-label="Where to?" data-testid="next-where"
      onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="og-next__where-body">
        <button type="button" className="og-next__where-back" aria-label="Back to the map" onClick={onClose}><Icon name="back" /></button>
        <PlaceSearchField slot="finish" testIdPrefix="next-place" placeholder="Where to?" autoFocus search={port} onPick={onGo}
          mark={(kind) => <Icon name={MARKS[kind] ?? "pin"} />}
          {...(stop === undefined ? {} : { restoredQuery: stop })} {...(from === undefined ? {} : { from })}
          {...(near === undefined ? {} : { bias: near })} {...(search.remembered === undefined ? {} : { remembered: search.remembered })} />
        <div className="og-next__stops" role="group" aria-label="Nearby">
          {STOPS.map(({ label, words, mark }) => (
            // Focus stays in the field, so the list it opens stays too.
            <button key={label} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setStop({ text: words })}><Icon name={mark} />{label}</button>
          ))}
        </div>
        {asked === "" ? null : <RidesNamed query={asked} from={near} />}
        {roads === undefined ? null : <GoodRoads {...roads} />}
      </div>
    </dialog>
  );
}
