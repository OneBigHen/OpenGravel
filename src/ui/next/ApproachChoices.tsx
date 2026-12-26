"use client";

/**
 * The day around a ride that starts far away (#532, #533): how to get there,
 * whether to ride back to here after it, and what time each part happens. Every
 * way is the router's answer; nothing is guessed. The picks ride along to
 * Start, which plans those ways again from the live fix as one ride.
 */

import { useEffect, useMemo, useState } from "react";

import { sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import { METERS_PER_MILE } from "@/application/planner/measurements";
import { createClientRouteCandidateProvider } from "@/application/planner/client-planning-service";
import { minutesAfterDark } from "@/application/planner/ride-set";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import {
  APPROACH_STYLE_WORDS,
  approachRequest,
  approachStylesFor,
  pickedDay,
  rememberDay,
  type ApproachStyle,
} from "@/application/ride-session/approach-style";
import { haversine } from "@/domain/geometry/analysis";
import type { BikeConstraintSnapshot, Coordinate } from "@/domain/ride/types";
import { clockLength } from "@/ui/next/ride-numbers";

export interface ApproachProvider {
  beginAttempt?(identity: { readonly rideId: string; readonly rideRevision: number; readonly planningGeneration: number }): void;
  candidates(request: ProviderRouteRequest, signal: AbortSignal): Promise<{ readonly candidates: readonly { readonly distanceMeters: number; readonly durationSeconds: number; readonly geometry?: readonly Coordinate[] }[] }>;
}

type Way = { readonly style: ApproachStyle; readonly seconds: number; readonly meters: number; readonly line: readonly Coordinate[] };

/** Past this, straight as the crow flies, only the fastest way is worth asking for. */
const VERY_FAR_METERS = 300 * METERS_PER_MILE;

const milesOf = (meters: number): string => (meters / METERS_PER_MILE >= 10 ? String(Math.round(meters / METERS_PER_MILE)) : (meters / METERS_PER_MILE).toFixed(1));
const lengthOf = (seconds: number): string => `${clockLength(seconds).value} ${clockLength(seconds).unit}`;

/** The router's ways between two places, asked once there is a reason to; null until it has answered. */
function useWays({ id, from, to, styles, bike, wanted, newProvider }: {
  readonly id: string; readonly from: Coordinate; readonly to: Coordinate; readonly styles: readonly ApproachStyle[];
  readonly bike: Pick<BikeConstraintSnapshot, "category" | "maintainedGravel" | "roughTracks"> | null; readonly wanted: boolean; readonly newProvider: () => ApproachProvider;
}): { readonly ways: readonly Way[] | null; readonly again: () => void } {
  const [turn, setTurn] = useState(1);
  const [answer, setAnswer] = useState<{ readonly turn: number; readonly ways: readonly Way[] } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    void Promise.all(styles.map(async (style): Promise<Way | null> => {
      const provider = newProvider();
      provider.beginAttempt?.({ rideId: id, rideRevision: 0, planningGeneration: turn });
      try {
        const found = await provider.candidates(approachRequest({ requestId: `${id}-${turn}`, origin: from, start: to, style, bike }), abort.signal);
        const best = found.candidates[0];
        return best === undefined || !(best.durationSeconds > 0) ? null : { style, seconds: best.durationSeconds, meters: best.distanceMeters, line: best.geometry ?? [] };
      } catch {
        return null;
      }
    })).then((ways) => {
      if (!abort.signal.aborted) setAnswer({ turn, ways: ways.filter((way): way is Way => way !== null) });
    });
    return () => abort.abort();
    // The rider's fix moves by metres while they read: that is no reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, id, styles, turn]);
  return { ways: answer?.turn === turn ? answer.ways : null, again: () => setTurn((value) => value + 1) };
}

/** One quiet row that opens into the ways to pick from. */
function WayRow({ name, question, summary, open, onOpen, ways, again, picked, onPick, none, at }: {
  readonly name: "approach" | "way-back";
  readonly question: string;
  readonly summary: string;
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly ways: readonly Way[] | null;
  readonly again: () => void;
  readonly picked: ApproachStyle | null;
  readonly onPick: (style: ApproachStyle | null) => void;
  /** The words for having no such way, when that may be picked. */
  readonly none?: string;
  readonly at: (way: Way) => string;
}) {
  return (
    <>
      <button type="button" className="og-approach__ask" aria-expanded={open} data-testid={`${name}-open`} onClick={onOpen}>
        <span>{summary}</span><i aria-hidden="true" />
      </button>
      {!open ? null : ways === null ? (
        <p className="og-approach__note" role="status">Finding the ways…</p>
      ) : ways.length === 0 ? (
        <p className="og-approach__note" role="status">Couldn&apos;t find a way just now. Start still guides you to the start. <button type="button" onClick={again}>Try again</button></p>
      ) : (
        <ul className="og-approach__ways" aria-label={question}>
          {ways.map((way) => (
            <li key={way.style}>
              <button type="button" aria-pressed={picked === way.style} data-testid={`${name}-${way.style}`} onClick={() => onPick(way.style)}>
                <strong>{APPROACH_STYLE_WORDS[way.style]}</strong>
                <span className="og-approach__nums"><b>{clockLength(way.seconds).value}</b> {clockLength(way.seconds).unit} · <b>{milesOf(way.meters)}</b> mi</span>
                <span className="og-approach__at">{at(way)}</span>
              </button>
            </li>
          ))}
          {none === undefined || picked === null ? null : <li><button type="button" data-testid={`${name}-none`} onClick={() => onPick(null)}><strong>{none}</strong></button></li>}
        </ul>
      )}
    </>
  );
}

export function ApproachChoices({ entryId, rider, start, end = start, rideSeconds = null, bike = null, onLines, newProvider = createClientRouteCandidateProvider, now = Date.now }: {
  readonly entryId: string;
  readonly rider: Coordinate;
  readonly start: Coordinate;
  /** Where the ride itself ends: its start, for a loop. */
  readonly end?: Coordinate;
  /** How long the ride itself takes, when that is known or estimated. */
  readonly rideSeconds?: number | null;
  readonly bike?: Pick<BikeConstraintSnapshot, "category" | "maintainedGravel" | "roughTracks"> | null;
  /** The picked ways, for the map. */
  readonly onLines?: (lines: readonly (readonly Coordinate[])[]) => void;
  /** One provider per way, so the asks never share an attempt. */
  readonly newProvider?: () => ApproachProvider;
  readonly now?: () => number;
}) {
  const category = bike?.category;
  const gravelOk = bike?.maintainedGravel;
  const veryFar = haversine(rider, start) > VERY_FAR_METERS;
  const styles = useMemo(() => (veryFar ? ["fastest" as const] : approachStylesFor(category === undefined || gravelOk === undefined ? null : { category, maintainedGravel: gravelOk, roughTracks: "avoid" })), [category, gravelOk, veryFar]);
  const [open, setOpen] = useState<"there" | "back" | null>(null);
  const [day, setDay] = useState(() => pickedDay(entryId));
  const there = useWays({ id: `approach-${entryId}`, from: rider, to: start, styles, bike, wanted: open === "there" || day !== null, newProvider });
  const back = useWays({ id: `way-back-${entryId}`, from: end, to: rider, styles, bike, wanted: open === "back" || day?.back !== undefined, newProvider });
  const wayThere = there.ways?.find((way) => way.style === day?.there);
  const wayBack = back.ways?.find((way) => way.style === day?.back);

  useEffect(() => {
    onLines?.([wayThere, wayBack].flatMap((way) => (way === undefined || way.line.length < 2 ? [] : [way.line])));
  }, [onLines, wayThere, wayBack]);

  const pick = (next: typeof day): void => {
    if (next !== null) rememberDay(entryId, next);
    setDay(next);
    setOpen(null);
  };
  const clock = (seconds: number): string => new Date(now() + seconds * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const saying = (words: string, style: ApproachStyle, way: Way | undefined): string =>
    `${words} ${APPROACH_STYLE_WORDS[style].toLowerCase()} way${way === undefined ? "" : ` · ${lengthOf(way.seconds)} · ${milesOf(way.meters)} mi`}`;
  const doneAt = wayThere === undefined || rideSeconds === null ? null : wayThere.seconds + rideSeconds;
  const backAt = doneAt === null || wayBack === undefined ? null : doneAt + wayBack.seconds;
  const last = backAt ?? doneAt;
  const sunset = last === null ? null : sunsetOnDepartureDay(start, new Date(now()).toISOString())?.sunset ?? null;
  const dark = last === null || minutesAfterDark(sunset, now(), last) === null ? null : backAt === null ? "The ride ends after dark" : "Back after dark";

  return (
    <div className="og-approach" data-testid="approach">
      <WayRow name="approach" question="Ways to the start" open={open === "there"} onOpen={() => setOpen(open === "there" ? null : "there")} {...there}
        summary={day === null ? "How do you want to get there?" : saying("There the", day.there, wayThere)} picked={day?.there ?? null}
        onPick={(style) => pick(style === null ? null : { ...day, there: style })} at={(way) => `At the start ${clock(way.seconds)}`} />
      {veryFar && open === "there" ? <p className="og-approach__note">That is a long way, so only the fastest way is planned.</p> : null}
      {day === null ? null : (
        <WayRow name="way-back" question="Ways back to here" open={open === "back"} onOpen={() => setOpen(open === "back" ? null : "back")} {...back}
          summary={day.back === undefined ? "Add the way back here?" : saying("Back the", day.back, wayBack)} picked={day.back ?? null} none="No way back"
          onPick={(style) => pick({ there: day.there, ...(style === null ? {} : { back: style }) })} at={(way) => (doneAt === null ? "" : `Back here ${clock(doneAt + way.seconds)}`)} />
      )}
      {wayThere === undefined || open !== null ? null : (
        <p className="og-approach__day" data-testid="approach-day">
          <span>At the start <b>{clock(wayThere.seconds)}</b></span>
          {doneAt === null ? null : <span>Ride done <b>{clock(doneAt)}</b></span>}
          {backAt === null ? null : <span>Back here <b>{clock(backAt)}</b></span>}
          {dark === null ? null : <span data-tone="warn">{dark}</span>}
        </p>
      )}
    </div>
  );
}
