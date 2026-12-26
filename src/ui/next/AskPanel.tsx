"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { DEFAULT_RESERVE_MINUTES, loopAskFor, nextClockTime, ONE_STOP_MINUTES, RESERVE_CHOICES, STOP_CHOICES, suggestedHomeBy, withDeparture, type HomeBy } from "@/application/planner/home-by";
import { clockWords, dayWords, leaveWords, toLocalField } from "@/application/planner/leave-time";
import { formatDuration } from "@/application/planner/measurements";
import { rideSaid, type SaidStop } from "@/application/planner/say-ride";
import { RIDE_HOURS, ROAD_TASTES, type RoadTaste } from "@/application/planner/ride-set";
import { Icon } from "@/ui/next/icons";
import { LeavePicker } from "@/ui/next/LeavePicker";

export interface RideAsk {
  readonly minutes: number;
  readonly taste: RoadTaste;
  /** When to leave, or `null` for now. */
  readonly leaveAt: string | null;
  /** When to be back; the ride's length then follows from it. `null`: `minutes` is the length asked for. */
  readonly homeBy: HomeBy | null;
  /** A stop said in the rider's own words: picked from real places once there is a ride to put it on. */
  readonly stop?: SaidStop | undefined;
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
          onChange={(event) => onChange({ at: nextClockTime(event.target.value, leaveMs) ?? "", stopMinutes: home.stopMinutes, reserveMinutes: home.reserveMinutes, ...(home.rideMinutes === undefined ? {} : { rideMinutes: home.rideMinutes }) })} />
        {dark === null ? null : <button type="button" aria-pressed={home.dark === true} data-testid="next-back-by-dark" onClick={() => onChange({ ...home, at: dark, dark: true })}>Sunset {clockWords(dark)}</button>}
      </div>
      <MinutesRow name="og-next-stops" legend="Stops" choices={STOP_CHOICES} value={home.stopMinutes} onChange={(stopMinutes) => onChange({ ...home, stopMinutes })} />
      <MinutesRow name="og-next-reserve" legend="Spare" choices={RESERVE_CHOICES} value={home.reserveMinutes} onChange={(reserveMinutes) => onChange({ ...home, reserveMinutes })} />
      <p className="og-next__told" role="status" data-testid="next-back-by-left">{home.at === "" ? "Pick a time to be back." : loop === null
        ? "That leaves no time for a ride. Pick a later time." : `Up to ${formatDuration((loop.minutes + loop.toleranceMinutes) * 60)} of riding${home.stopMinutes === 0 ? "" : `, ${home.stopMinutes} min of stops`}${home.reserveMinutes === 0 ? "" : `, ${home.reserveMinutes} min in hand`}${day === "Today" ? "" : `. Back ${day.toLowerCase()}`}.`}</p>
    </div>
  );
}

/** The next length on the list, shorter or longer; the same one at the end of it. */
function nextLength(minutes: number, way: "shorter" | "longer"): number {
  return (way === "longer" ? RIDE_HOURS.find((each) => each > minutes) : [...RIDE_HOURS].reverse().find((each) => each < minutes)) ?? minutes;
}

/** The one question the home asks: how long, and what kind of road. */
export function AskPanel({ ask, changing = false, sunsetFor, onAsk, onDraw, onFreeRide, onClose }: {
  readonly ask: RideAsk;
  /** There is a ride already: the words may change it ("shorter", "more gravel"). */
  readonly changing?: boolean;
  /** Sunset on the day a ride leaves (`null` is now), or `null` when that is not known. */
  readonly sunsetFor: (leaveAt: string | null) => string | null;
  readonly onAsk: (ask: RideAsk) => void;
  /** A blank map with the pen already in hand. */
  readonly onDraw: () => void;
  readonly onFreeRide: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(ask);
  // Read once: the minutes left must not tick under a thumb.
  const [openedMs] = useState(() => Date.now());
  const leaveMsOf = (leaveAt: string | null): number => (leaveAt === null ? openedMs : Date.parse(leaveAt));
  const leaveMs = leaveMsOf(draft.leaveAt);
  const { homeBy } = draft;
  const [said, setSaid] = useState("");
  const field = useRef<HTMLInputElement>(null);
  /** The words set the same choices the rows below show, so what was understood is seen, and one tap fixes it. */
  const say = (words: string): void => {
    setSaid(words);
    // Every word again from what the question opened with: a word taken back is taken back below too.
    const heard = rideSaid(words, openedMs);
    const leaveAt = heard.leaveAt === undefined ? ask.leaveAt : heard.leaveAt === "now" ? null : heard.leaveAt;
    const dark = heard.backBy !== "dark" ? null : sunsetFor(leaveAt);
    const back = heard.backBy === undefined || (heard.backBy === "dark" && dark === null) ? null
      : { at: dark ?? heard.backBy, ...(dark === null ? {} : { dark: true as const }), stopMinutes: heard.stop === undefined ? 0 : ONE_STOP_MINUTES, reserveMinutes: DEFAULT_RESERVE_MINUTES, ...(heard.minutes === undefined ? {} : { rideMinutes: heard.minutes }) };
    const minutes = heard.minutes ?? (heard.length === undefined ? ask.minutes : nextLength(ask.minutes, heard.length));
    setDraft({
      minutes, taste: heard.taste ?? (heard.gravel === "less" ? (ask.taste === "dirt" ? "mixed" : "curvy") : ask.taste), leaveAt, stop: heard.stop,
      homeBy: back ?? (heard.minutes !== undefined || heard.length !== undefined || ask.homeBy === null ? null : withDeparture(ask.homeBy, leaveMsOf(ask.leaveAt), leaveMsOf(leaveAt), sunsetFor(leaveAt))),
    });
  };
  const understood = said.trim() === "" ? null : [
    ...(homeBy?.rideMinutes === undefined ? [] : [`${homeBy.rideMinutes / 60} h`]), homeBy !== null ? `Back by ${homeBy.at === "" ? "a time" : clockWords(homeBy.at)}` : `${draft.minutes / 60} h`, ROAD_TASTES[draft.taste].label,
    ...(draft.leaveAt === null ? [] : [`Leave ${leaveWords(draft.leaveAt, openedMs)}`]), ...(draft.stop === undefined ? [] : [`${draft.stop.label.charAt(0).toUpperCase()}${draft.stop.label.slice(1)} stop, you pick where`]),
  ].join(" · ");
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
        <div className="og-next__say">
          <input ref={field} type="text" enterKeyHint="done" autoComplete="off" aria-label="Say or type the ride you want" data-testid="next-say" placeholder={changing ? "Shorter, more gravel, add coffee" : "2 hours, some gravel, back by 5"} value={said}
            onChange={(event) => say(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
          <button type="button" aria-label="Talk: opens the keyboard, then tap its microphone" onClick={() => field.current?.focus()}><Icon name="mic" /></button>
        </div>
        {understood === null ? null : <p className="og-next__told" role="status" data-testid="next-say-heard">{understood}</p>}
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
