"use client";

/**
 * "How do you want to get there?" on a ride that starts far away (#532): the
 * fastest way, twisty roads, or gravel for a bike that takes it, each with its
 * time, miles and when the rider would be at the start. Every way is the
 * router's answer; nothing is guessed. The pick rides along to Start, which
 * plans that way again from the live fix.
 *
 * A ride that ends away from the rider also asks "And home?", and once the
 * ways are known the day reads in one line: at the start, done, home (#533).
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { METERS_PER_MILE } from "@/application/planner/measurements";
import { createClientRouteCandidateProvider } from "@/application/planner/client-planning-service";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import {
  APPROACH_STYLE_WORDS,
  approachRequest,
  approachStylesFor,
  pickedApproachStyle,
  rememberApproachStyle,
  rememberHomeWay,
  type ApproachStyle,
} from "@/application/ride-session/approach-style";
import type { BikeConstraintSnapshot, Coordinate } from "@/domain/ride/types";
import { clockLength } from "@/ui/next/ride-numbers";

export interface ApproachProvider {
  beginAttempt?(identity: { readonly rideId: string; readonly rideRevision: number; readonly planningGeneration: number }): void;
  candidates(request: ProviderRouteRequest, signal: AbortSignal): Promise<{ readonly candidates: readonly { readonly distanceMeters: number; readonly durationSeconds: number; readonly geometry?: readonly Coordinate[] }[] }>;
}

type Way = { readonly style: ApproachStyle; readonly seconds: number; readonly meters: number; readonly line: readonly Coordinate[] };

/** The picked ways' lines, for the map: the router's own lines, drawn as they came. */
export interface TripLines { readonly there: readonly Coordinate[] | null; readonly home: readonly Coordinate[] | null }
type State = { readonly status: "idle" } | { readonly status: "loading" } | { readonly status: "ready"; readonly ways: readonly Way[] };
type Leg = "there" | "home";

const clockAt = (ms: number): string => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

const LEG_WORDS: Readonly<Record<Leg, { readonly ask: string; readonly picked: string; readonly at: string; readonly finding: string; readonly none: string; readonly list: string }>> = {
  there: {
    ask: "How do you want to get there?",
    picked: "There",
    at: "At the start",
    finding: "Finding the ways there…",
    none: "Couldn't find a way there just now. Start still guides you to the start.",
    list: "Ways to the start",
  },
  home: {
    ask: "And home?",
    picked: "Home",
    at: "Home",
    finding: "Finding the ways home…",
    none: "Couldn't find a way home just now.",
    list: "Ways home",
  },
};

/** One leg's question: it asks the router once per way when opened, and shows each answer. */
function LegChoice({ leg, entryId, from, to, styles, bike, newProvider, picked, arriveAfterSeconds, now, onWays, onPick }: {
  readonly leg: Leg;
  readonly entryId: string;
  readonly from: Coordinate;
  readonly to: Coordinate;
  readonly styles: readonly ApproachStyle[];
  readonly bike: Pick<BikeConstraintSnapshot, "category" | "maintainedGravel" | "roughTracks"> | null;
  readonly newProvider: () => ApproachProvider;
  readonly picked: ApproachStyle | null;
  /** Seconds from now until this leg begins (none for the way there); `null` while that is not known. */
  readonly arriveAfterSeconds: number | null;
  readonly now: () => number;
  readonly onWays: (ways: readonly Way[]) => void;
  readonly onPick: (style: ApproachStyle) => void;
}) {
  const words = LEG_WORDS[leg];
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: "idle" });
  const generation = useRef(0);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const turn = ++generation.current;
    const id = `${leg === "there" ? "approach" : "home"}-${entryId}`;
    void Promise.all(styles.map(async (style): Promise<Way | null> => {
      const provider = newProvider();
      provider.beginAttempt?.({ rideId: id, rideRevision: 0, planningGeneration: turn });
      try {
        const answer = await provider.candidates(approachRequest({ requestId: `${id}-${turn}`, origin: from, start: to, style, bike }), abort.signal);
        const best = answer.candidates[0];
        return best === undefined || !(best.durationSeconds > 0) ? null : { style, seconds: best.durationSeconds, meters: best.distanceMeters, line: best.geometry ?? [] };
      } catch {
        return null;
      }
    })).then((ways) => {
      if (abort.signal.aborted || turn !== generation.current) return;
      const found = ways.filter((way): way is Way => way !== null);
      setState({ status: "ready", ways: found });
      onWays(found);
    });
    return () => abort.abort();
    // The rider's fix moves by metres while they read: the ways are asked again only when opened again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entryId, styles]);

  const chosen = state.status === "ready" ? state.ways.find((way) => way.style === picked) : undefined;
  const summary = picked === null ? words.ask
    : chosen === undefined ? `${words.picked} the ${APPROACH_STYLE_WORDS[picked].toLowerCase()} way`
    : `${words.picked} the ${APPROACH_STYLE_WORDS[picked].toLowerCase()} way · ${clockLength(chosen.seconds).value} ${clockLength(chosen.seconds).unit}`;
  const testid = leg === "there" ? "approach" : "home-leg";

  return (
    <>
      <button type="button" className="og-approach__ask" aria-expanded={open} data-testid={`${testid}-open`} onClick={() => { if (!open) setState({ status: "loading" }); setOpen(!open); }}>
        <span>{summary}</span><i aria-hidden="true" />
      </button>
      {!open ? null : state.status !== "ready" ? (
        <p className="og-approach__note" role="status">{words.finding}</p>
      ) : state.ways.length === 0 ? (
        <p className="og-approach__note" role="status">{words.none}</p>
      ) : (
        <ul className="og-approach__ways" aria-label={words.list}>
          {state.ways.map((way) => {
            const length = clockLength(way.seconds);
            const miles = way.meters / METERS_PER_MILE;
            return (
              <li key={way.style}>
                <button type="button" aria-pressed={picked === way.style} data-testid={`${testid}-${way.style}`} onClick={() => { onPick(way.style); setOpen(false); }}>
                  <strong>{APPROACH_STYLE_WORDS[way.style]}</strong>
                  <span className="og-approach__nums"><b>{length.value}</b> {length.unit} · <b>{miles >= 10 ? Math.round(miles) : miles.toFixed(1)}</b> mi</span>
                  {arriveAfterSeconds === null ? null : <span className="og-approach__at">{words.at} {clockAt(now() + (arriveAfterSeconds + way.seconds) * 1000)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export function ApproachChoices({ entryId, rider, start, end = null, rideSeconds = null, bike = null, newProvider = createClientRouteCandidateProvider, now = Date.now, onLines }: {
  readonly entryId: string;
  readonly rider: Coordinate;
  readonly start: Coordinate;
  /** Where the ride ends, when that is away from the rider; `null` for a loop, which has no way home to choose. */
  readonly end?: Coordinate | null;
  /** The ride's own time, when known, for the day's times. */
  readonly rideSeconds?: number | null;
  readonly bike?: Pick<BikeConstraintSnapshot, "category" | "maintainedGravel" | "roughTracks"> | null;
  /** One provider per way, so the asks never share an attempt. */
  readonly newProvider?: () => ApproachProvider;
  readonly now?: () => number;
  /** Told the picked ways' lines whenever a pick or its answer changes. */
  readonly onLines?: (lines: TripLines) => void;
}) {
  const category = bike?.category;
  const gravelOk = bike?.maintainedGravel;
  const styles = useMemo(() => approachStylesFor(category === undefined || gravelOk === undefined ? null : { category, maintainedGravel: gravelOk, roughTracks: "avoid" }), [category, gravelOk]);
  const [there, setThere] = useState<ApproachStyle | null>(() => pickedApproachStyle(entryId));
  const [home, setHome] = useState<ApproachStyle | null>(null);
  const [thereWays, setThereWays] = useState<readonly Way[]>([]);
  const [homeWays, setHomeWays] = useState<readonly Way[]>([]);
  const thereWay = thereWays.find((way) => way.style === there);
  const homeWay = homeWays.find((way) => way.style === home);
  // Home is asked from the end of the ride, so its times count from when the ride is done.
  const doneAfter = thereWay === undefined || rideSeconds === null ? null : thereWay.seconds + rideSeconds;
  const thereLine = thereWay !== undefined && thereWay.line.length >= 2 ? thereWay.line : null;
  const homeLine = homeWay !== undefined && homeWay.line.length >= 2 ? homeWay.line : null;
  useEffect(() => { onLines?.({ there: thereLine, home: homeLine }); }, [onLines, thereLine, homeLine]);
  const at = now();
  const day = thereWay === undefined ? null : [
    `at the start ${clockAt(at + thereWay.seconds * 1000)}`,
    ...(doneAfter === null ? [] : [`done ${clockAt(at + doneAfter * 1000)}`]),
    ...(doneAfter === null || homeWay === undefined ? [] : [`home ${clockAt(at + (doneAfter + homeWay.seconds) * 1000)}`]),
  ].join(" · ");

  return (
    <div className="og-approach" data-testid="approach">
      <LegChoice leg="there" entryId={entryId} from={rider} to={start} styles={styles} bike={bike} newProvider={newProvider} picked={there} arriveAfterSeconds={0} now={now}
        onWays={setThereWays} onPick={(style) => { rememberApproachStyle(entryId, style); setThere(style); }} />
      {end === null ? null : (
        <LegChoice leg="home" entryId={entryId} from={end} to={rider} styles={styles} bike={bike} newProvider={newProvider} picked={home} arriveAfterSeconds={doneAfter} now={now}
          onWays={setHomeWays} onPick={(style) => { rememberHomeWay(entryId, { style, home: rider }); setHome(style); }} />
      )}
      {day === null ? null : <p className="og-approach__day" data-testid="trip-day">Leaving now: {day}.</p>}
    </div>
  );
}
