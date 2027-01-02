"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { PlaceMatch } from "@/application/geocoding/place-search";
import { chainage } from "@/application/ride-session/rejoin-splice";
import type { Coordinate } from "@/domain/ride/types";
import { GoodRoads, type GoodRoadsAsk } from "@/ui/next/GoodRoads";
import { Icon } from "@/ui/next/icons";
import { SavedRoads, type SavedRoadsAsk } from "@/ui/next/RoadMarks";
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

/** What was already asked for in the rider's own words, looked up as it opens. */
export interface Wanted {
  readonly words: string;
  /** "Around halfway": the nearest to the middle of the ride first. */
  readonly halfway?: true;
  /** Asked for in a town by name, so it is looked for there and not along the ride. */
  readonly near?: string;
  /** One of several places said together: which this is, and what comes after it. */
  readonly step?: string;
}

/** The ride on the map, which a place can become a stop of. */
export interface JoinRide {
  readonly line: readonly Coordinate[];
  /** Opened to add a stop, not to go somewhere else. */
  readonly first: boolean;
  /** The rider's own trip, not a loop the home offered: gas for it is a stop on the way. */
  readonly onTheWay?: boolean;
  readonly onJoin: (place: PlaceMatch) => void;
}

const plain = (words: string): string => words.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The town these words name, whole or still being typed, when it is the first thing they find. */
export function townNamed(query: string, places: readonly PlaceMatch[]): PlaceMatch | undefined {
  const asked = plain(query);
  const first = places[0];
  if (first?.kind !== "town") return undefined;
  const name = plain(first.name);
  return name === asked || (asked.length > 3 && name.startsWith(asked)) || asked.startsWith(`${name} `) ? first : undefined;
}

/** "Where to?": type a place or tap a kind of stop, pick one, and it is where the ride goes, or a stop on the one there is. */
export function WhereTo({ search, from, saved, roads, ride, wanted: said, onGo, onClose }: {
  readonly search: ComposerPlaceSearch;
  /** Where the rider is, or where the ride starts. */
  readonly from: Coordinate | undefined;
  /** The roads the rider saved. */
  readonly saved?: SavedRoadsAsk | undefined;
  /** Set while there is a ride for a road to go in. */
  readonly roads?: GoodRoadsAsk | undefined;
  readonly ride?: JoinRide | undefined;
  readonly wanted?: Wanted | undefined;
  readonly onGo: (place: PlaceMatch) => void;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [stop, setStop] = useState<{ readonly text: string } | undefined>(undefined);
  const [wanted] = useState(said);
  const opening = useRef(wanted?.words);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    // A dialog focuses its first button; the rider came to type.
    dialog.querySelector("input")?.focus({ preventScroll: true });
    const words = opening.current;
    if (words !== undefined) queueMicrotask(() => setStop({ text: words }));
  }, []);
  const near = from ?? search.bias;
  // What the field is asking about: the rides by that name are looked up beside the places.
  const [asked, setAsked] = useState("");
  const [picked, setPicked] = useState<boolean | null>(null);
  const [kindAsked, setKindAsked] = useState(false);
  // Until the rider says which: a tap on Gas while on a trip is a stop, a place typed by name is somewhere to go.
  const joining = ride !== undefined && (picked ?? (ride.first || (kindAsked && ride.onTheWay === true)));
  const line = joining ? ride?.line : undefined;
  // Why what is listed is not on the ride, when it is not.
  const [offRide, setOffRide] = useState<string | null>(null);
  const port = useMemo<typeof search.port>(() => ({
    search: async (query, options) => {
      setAsked(query);
      if (line === undefined || (wanted?.near !== undefined && query === wanted.words)) { if (line !== undefined) setOffRide(null); return search.port.search(query, options); }
      const [found, anywhere] = await Promise.all([search.port.along?.(query, line, options) ?? null, search.port.search(query, options)]);
      const middle = wanted?.halfway === true && query === wanted.words && found !== null ? chainage(line).at(-1)! / 2 : null;
      const along = found === null || middle === null ? found : [...found].sort((a, b) => Math.abs((a.alongMeters ?? 0) - middle) - Math.abs((b.alongMeters ?? 0) - middle));
      // A town by that name is what was meant, not the shops named after it.
      const town = anywhere.status !== "ok" ? undefined : townNamed(query, anywhere.places);
      if (options?.signal?.aborted !== true) setOffRide(town !== undefined ? null : along === null ? "Could not look along this ride. Others:" : along.length === 0 ? "None on this ride that we know of. Others:" : null);
      if (along === null || along.length === 0) return anywhere;
      return { status: "ok", places: town === undefined ? along : [town, ...along.filter((place) => place.id !== town.id)] };
    },
    reverse: (at, options) => search.port.reverse(at, options),
  }), [search.port, line, wanted]);
  return (
    <dialog ref={ref} className="og-next__ask og-next__where" aria-label="Where to?" data-testid="next-where"
      onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="og-next__where-body">
        <button type="button" className="og-next__where-back" aria-label="Back to the map" onClick={onClose}><Icon name="back" /></button>
        <PlaceSearchField slot="finish" testIdPrefix="next-place" placeholder={joining ? "Add a stop" : "Where to?"} autoFocus search={port} onPick={joining && ride !== undefined ? ride.onJoin : onGo}
          mark={(kind) => <Icon name={MARKS[kind] ?? "pin"} />}
          {...(stop === undefined ? {} : { restoredQuery: stop })} {...(from === undefined ? {} : { from })}
          {...(near === undefined ? {} : { bias: near })} {...(search.remembered === undefined ? {} : { remembered: search.remembered })} />
        <div className="og-next__where-how">
          {wanted?.step === undefined ? null : <p className="og-next__told" role="status" data-testid="next-where-step">{wanted.step}</p>}
          {ride === undefined ? null : (
            // Focus stays in the field here too, so the list is asked again and not closed.
            <div className="og-next__join" role="group" aria-label="What to do with the place">
              {[false, true].map((join) => (
                <button key={String(join)} type="button" aria-pressed={joining === join} onMouseDown={(event) => event.preventDefault()} onClick={() => setPicked(join)}>{join ? "Stop on this ride" : "New trip"}</button>
              ))}
            </div>
          )}
          <div className="og-next__stops" role="group" aria-label={joining ? "On this ride" : "Nearby"}>
            {STOPS.map(({ label, words, mark }) => (
              // Focus stays in the field, so the list it opens stays too.
              <button key={label} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { setKindAsked(true); setStop({ text: words }); }}><Icon name={mark} />{label}</button>
            ))}
          </div>
          {joining && offRide !== null && asked !== "" ? <p className="og-next__told" role="status">{offRide}</p> : null}
        </div>
        {asked === "" || joining ? null : <RidesNamed query={asked} from={near} />}
        {saved === undefined ? null : <SavedRoads {...saved} from={near} />}
        {roads === undefined ? null : <GoodRoads {...roads} />}
      </div>
    </dialog>
  );
}
