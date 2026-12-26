"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { DEFAULT_RESERVE_MINUTES, loopAskFor, nextClockTime, RESERVE_CHOICES, STOP_CHOICES, suggestedHomeBy, withDeparture, type HomeBy } from "@/application/planner/home-by";
import { clockWords, dayWords, toLocalField } from "@/application/planner/leave-time";
import { formatDuration } from "@/application/planner/measurements";
import { RIDE_HOURS, ROAD_TASTES, type RoadTaste } from "@/application/planner/ride-set";
import { hearRide, type OnDeviceRideReader } from "@/application/planner/on-device-ride-reader";
import { readRideWords, understoodWords } from "@/application/planner/ride-words";
import { Icon } from "@/ui/next/icons";
import { LeavePicker } from "@/ui/next/LeavePicker";

export interface RideAsk {
  readonly minutes: number;
  readonly taste: RoadTaste;
  /** When to leave, or `null` for now. */
  readonly leaveAt: string | null;
  /** When to be back; the ride's length then follows from it. `null`: `minutes` is the length asked for. */
  readonly homeBy: HomeBy | null;
}

const TASTES = Object.keys(ROAD_TASTES) as RoadTaste[];

/** A row of minutes to pick one of. */
function MinutesRow({ name, legend, choices, value, onChange }: {
  readonly name: string;
  readonly legend: string;
  readonly choices: readonly number[];
  readonly value: number;
  readonly onChange: (minutes: number) => void;
}) {
  // One tap on "+15 min stop" can make a number that is not on the list.
  const all = choices.includes(value) ? choices : [...choices, value].sort((a, b) => a - b);
  return (
    <fieldset className="og-next__choices" data-kind="minutes">
      <legend>{legend}</legend>
      {all.map((minutes) => (
        <label key={minutes}><input type="radio" name={name} checked={value === minutes} onChange={() => onChange(minutes)} /><span>{minutes}<span className="og-visually-hidden"> min</span></span></label>
      ))}
    </fieldset>
  );
}

/** Back by a time: the time itself, or the sunset, with stops and reserve said apart, and what is left to ride. */
function BackBy({ home, leaveMs, sunset, onChange }: {
  readonly home: HomeBy;
  readonly leaveMs: number;
  readonly sunset: string | null;
  readonly onChange: (home: HomeBy) => void;
}) {
  const dark = sunset !== null && Date.parse(sunset) > leaveMs ? sunset : null;
  const loop = loopAskFor(home, leaveMs);
  const day = home.at === "" ? "Today" : dayWords(home.at, leaveMs);
  return (
    <div className="og-next__back" data-testid="next-back-by">
      <div className="og-next__back-at">
        <input type="time" aria-label="Back by" data-testid="next-back-by-time" value={home.at === "" ? "" : toLocalField(home.at).slice(11)}
          onChange={(event) => onChange({ at: nextClockTime(event.target.value, leaveMs) ?? "", stopMinutes: home.stopMinutes, reserveMinutes: home.reserveMinutes })} />
        {dark === null ? null : <button type="button" aria-pressed={home.dark === true} data-testid="next-back-by-dark" onClick={() => onChange({ ...home, at: dark, dark: true })}>Sunset {clockWords(dark)}</button>}
      </div>
      <MinutesRow name="og-next-stops" legend="Stops" choices={STOP_CHOICES} value={home.stopMinutes} onChange={(stopMinutes) => onChange({ ...home, stopMinutes })} />
      <MinutesRow name="og-next-reserve" legend="Spare" choices={RESERVE_CHOICES} value={home.reserveMinutes} onChange={(reserveMinutes) => onChange({ ...home, reserveMinutes })} />
      <p className="og-next__told" role="status" data-testid="next-back-by-left">{home.at === "" ? "Pick a time to be back." : loop === null
        ? "That leaves no time for a ride. Pick a later time." : `Up to ${formatDuration((loop.minutes + loop.toleranceMinutes) * 60)} of riding${home.stopMinutes === 0 ? "" : `, ${home.stopMinutes} min of stops`}${home.reserveMinutes === 0 ? "" : `, ${home.reserveMinutes} min in hand`}${day === "Today" ? "" : `. Back ${day.toLowerCase()}`}.`}</p>
    </div>
  );
}

/** The one question the home asks: how long, and what kind of road. */
export function AskPanel({ ask, sunsetFor, onAsk, onDraw, onFreeRide, onClose, reader = null }: {
  readonly ask: RideAsk;
  /** Sunset on the day a ride leaves (`null` is now), or `null` when that is not known. */
  readonly sunsetFor: (leaveAt: string | null) => string | null;
  readonly onAsk: (ask: RideAsk) => void;
  /** A blank map with the pen already in hand. */
  readonly onDraw: () => void;
  readonly onFreeRide: (() => void) | undefined;
  readonly onClose: () => void;
  /** The phone's own model, in the native app on a phone that has one; the rules read alone without it. */
  readonly reader?: OnDeviceRideReader | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(ask);
  // Read once: the minutes left must not tick under a thumb.
  const [openedMs] = useState(() => Date.now());
  const leaveMsOf = (leaveAt: string | null): number => (leaveAt === null ? openedMs : Date.parse(leaveAt));
  const leaveMs = leaveMsOf(draft.leaveAt);
  const { homeBy } = draft;
  const [said, setSaid] = useState("");
  const [heard, setHeard] = useState<string | null>(null);
  const [heardFrom, setHeardFrom] = useState("");
  // Read on the phone itself: the keyboard's own dictation turns speech into the words (#534).
  const hear = (): void => {
    const text = said.trim();
    if (text === "" || text === heardFrom) return;
    setHeardFrom(text);
    const first = readRideWords(text, openedMs);
    if (reader !== null) setHeard("Reading that on your phone…");
    void hearRide(text, openedMs, sunsetFor(first.leaveAt === undefined ? draft.leaveAt : first.leaveAt), reader).then((words) => {
      setDraft((current) => {
        const leaveAt = words.leaveAt === undefined ? current.leaveAt : words.leaveAt;
        const currentLeaveMs = leaveMsOf(current.leaveAt);
        return {
          minutes: words.minutes ?? current.minutes,
          taste: words.taste ?? current.taste,
          leaveAt,
          // A length said on its own asks for that length; a time to be back said asks for that.
          homeBy: words.homeBy ?? (words.minutes === undefined && current.homeBy !== null
            ? withDeparture(current.homeBy, currentLeaveMs, leaveMsOf(leaveAt), sunsetFor(leaveAt)) : null),
        };
      });
      setHeard(understoodWords(words));
    });
  };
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
      <div className="og-next__ask-body">
        <h2 id="og-next-ask-title" tabIndex={-1} autoFocus>What kind of ride?</h2>
        <form className="og-next__say" onSubmit={(event) => { event.preventDefault(); hear(); }}>
          <input type="text" aria-label="Say or type the ride" data-testid="next-ask-say" enterKeyHint="done" autoComplete="off" autoCorrect="on"
            placeholder="Say or type: 3 hours, twisty, back by 5" value={said} onChange={(event) => setSaid(event.target.value)} onBlur={hear} />
        </form>
        {heard === null ? null : <p className="og-next__told" role="status" data-testid="next-ask-heard">{heard}</p>}
        <fieldset className="og-next__choices" data-kind="time">
          <legend>Time</legend>
          {RIDE_HOURS.map((minutes) => (
            <label key={minutes}><input type="radio" name="og-next-time" checked={homeBy === null && draft.minutes === minutes} onChange={() => setDraft({ ...draft, minutes, homeBy: null })} /><span>{minutes / 60} h</span></label>
          ))}
          <label data-wide><input type="radio" name="og-next-time" data-testid="next-ask-back-by" checked={homeBy !== null}
            onChange={() => setDraft({ ...draft, homeBy: { at: suggestedHomeBy(leaveMs), stopMinutes: 0, reserveMinutes: DEFAULT_RESERVE_MINUTES } })} /><span>Back by a time</span></label>
        </fieldset>
        {homeBy === null ? null : <BackBy home={homeBy} leaveMs={leaveMs} sunset={sunsetFor(draft.leaveAt)} onChange={(home) => setDraft({ ...draft, homeBy: home })} />}
        <fieldset className="og-next__choices" data-kind="road">
          <legend>Roads</legend>
          {TASTES.map((taste) => (
            <label key={taste}><input type="radio" name="og-next-road" checked={draft.taste === taste} onChange={() => setDraft({ ...draft, taste })} />
              <span><strong>{ROAD_TASTES[taste].label}</strong>{ROAD_TASTES[taste].note}</span></label>
          ))}
        </fieldset>
        <LeavePicker name="next-ask-leave" legend="Leave" leaveAt={draft.leaveAt} onChange={(leaveAt) => setDraft({ ...draft, leaveAt,
          homeBy: homeBy === null ? null : withDeparture(homeBy, leaveMs, leaveMsOf(leaveAt), sunsetFor(leaveAt)) })} />
        <div className="og-next__ask-foot"><button type="button" className="og-next__go" data-testid="next-ask-go" disabled={homeBy !== null && loopAskFor(homeBy, leaveMs) === null} onClick={() => onAsk(draft)}>Show rides</button></div>
        <div className="og-next__also">
          <button type="button" onClick={onDraw}><Icon name="draw" />Draw a route</button>
          <Link href="/rides"><Icon name="file" />Open a GPX</Link>
          {onFreeRide === undefined ? null : <button type="button" onClick={onFreeRide}><Icon name="here" />Free ride</button>}
        </div>
      </div>
    </dialog>
  );
}
