"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { RIDE_HOURS, ROAD_TASTES, type RoadTaste } from "@/application/planner/ride-set";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { Icon } from "@/ui/next/icons";
import { LeavePicker } from "@/ui/next/LeavePicker";
import { PlaceSearchField } from "@/ui/planner/PlaceSearchField";
import type { ComposerPlaceSearch } from "@/ui/planner/usePlannerPlaces";

export interface RideAsk {
  readonly minutes: number;
  readonly taste: RoadTaste;
  /** When to leave, or `null` for now. */
  readonly leaveAt: string | null;
}

const TASTES = Object.keys(ROAD_TASTES) as RoadTaste[];

/** The one question the home asks: how long, and what kind of road. */
export function AskPanel({ ask, search, onAsk, onGo, onEdit, onFreeRide, onClose }: {
  readonly ask: RideAsk;
  /** Absent when this device has no place search. */
  readonly search: ComposerPlaceSearch | undefined;
  readonly onAsk: (ask: RideAsk) => void;
  readonly onGo: (place: PlaceMatch) => void;
  /** Opens today's planner on the same ride, for what this screen does not do yet. */
  readonly onEdit: () => void;
  readonly onFreeRide: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(ask);
  const [going, setGoing] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }, []);
  // The question itself takes focus, so no choice looks picked by a focus ring.
  return (
    <dialog ref={ref} className="og-next__ask" aria-labelledby="og-next-ask-title" data-testid="next-ask"
      onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      {going && search !== undefined ? <div className="og-next__ask-body" data-going="true">
        <h2 id="og-next-ask-title">Go to a place</h2>
        <PlaceSearchField slot="finish" testIdPrefix="next-place" autoFocus search={search.port} onPick={onGo}
          {...(search.bias === undefined ? {} : { bias: search.bias })} {...(search.remembered === undefined ? {} : { remembered: search.remembered })} />
        <button type="button" className="og-next__back" onClick={() => setGoing(false)}>Back</button>
      </div> : <div className="og-next__ask-body">
        <h2 id="og-next-ask-title" tabIndex={-1} autoFocus>What kind of ride?</h2>
        <fieldset className="og-next__choices" data-kind="time">
          <legend>Time</legend>
          {RIDE_HOURS.map((minutes) => (
            <label key={minutes}><input type="radio" name="og-next-time" checked={draft.minutes === minutes} onChange={() => setDraft({ ...draft, minutes })} /><span>{minutes / 60} h</span></label>
          ))}
        </fieldset>
        <fieldset className="og-next__choices" data-kind="road">
          <legend>Roads</legend>
          {TASTES.map((taste) => (
            <label key={taste}><input type="radio" name="og-next-road" checked={draft.taste === taste} onChange={() => setDraft({ ...draft, taste })} />
              <span><strong>{ROAD_TASTES[taste].label}</strong>{ROAD_TASTES[taste].note}</span></label>
          ))}
        </fieldset>
        <LeavePicker name="next-ask-leave" legend="Leave" leaveAt={draft.leaveAt} onChange={(leaveAt) => setDraft({ ...draft, leaveAt })} />
        <button type="button" className="og-next__go" data-testid="next-ask-go" onClick={() => onAsk(draft)}>Show rides</button>
        <div className="og-next__also">
          <button type="button" onClick={() => { if (search === undefined) onEdit(); else setGoing(true); }}><Icon name="pin" />Go to a place</button>
          <button type="button" onClick={onEdit}><Icon name="draw" />Draw a route</button>
          <Link href="/rides"><Icon name="file" />Open a GPX</Link>
          {onFreeRide === undefined ? null : <button type="button" onClick={onFreeRide}><Icon name="here" />Free ride</button>}
        </div>
      </div>}
    </dialog>
  );
}
