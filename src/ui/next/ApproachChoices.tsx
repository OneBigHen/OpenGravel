"use client";

/**
 * "How do you want to get there?" on a ride that starts far away (#532): the
 * fastest way, twisty roads, or gravel for a bike that takes it, each with its
 * time, miles and when the rider would be at the start. Every way is the
 * router's answer; nothing is guessed. The pick rides along to Start, which
 * plans that way again from the live fix.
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
  type ApproachStyle,
} from "@/application/ride-session/approach-style";
import type { BikeConstraintSnapshot, Coordinate } from "@/domain/ride/types";
import { clockLength } from "@/ui/next/ride-numbers";

export interface ApproachProvider {
  beginAttempt?(identity: { readonly rideId: string; readonly rideRevision: number; readonly planningGeneration: number }): void;
  candidates(request: ProviderRouteRequest, signal: AbortSignal): Promise<{ readonly candidates: readonly { readonly distanceMeters: number; readonly durationSeconds: number }[] }>;
}

type Way = { readonly style: ApproachStyle; readonly seconds: number; readonly meters: number };
type State = { readonly status: "idle" } | { readonly status: "loading" } | { readonly status: "ready"; readonly ways: readonly Way[] };

const atClock = (seconds: number, now: number): string =>
  new Date(now + seconds * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function ApproachChoices({ entryId, rider, start, bike = null, newProvider = createClientRouteCandidateProvider, now = Date.now }: {
  readonly entryId: string;
  readonly rider: Coordinate;
  readonly start: Coordinate;
  readonly bike?: Pick<BikeConstraintSnapshot, "category" | "maintainedGravel" | "roughTracks"> | null;
  /** One provider per way, so the three asks never share an attempt. */
  readonly newProvider?: () => ApproachProvider;
  readonly now?: () => number;
}) {
  const category = bike?.category;
  const gravelOk = bike?.maintainedGravel;
  const styles = useMemo(() => approachStylesFor(category === undefined || gravelOk === undefined ? null : { category, maintainedGravel: gravelOk, roughTracks: "avoid" }), [category, gravelOk]);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: "idle" });
  const [picked, setPicked] = useState<ApproachStyle | null>(() => pickedApproachStyle(entryId));
  const generation = useRef(0);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const turn = ++generation.current;
    void Promise.all(styles.map(async (style): Promise<Way | null> => {
      const provider = newProvider();
      provider.beginAttempt?.({ rideId: `approach-${entryId}`, rideRevision: 0, planningGeneration: turn });
      try {
        const answer = await provider.candidates(approachRequest({ requestId: `approach-${entryId}-${turn}`, origin: rider, start, style, bike }), abort.signal);
        const best = answer.candidates[0];
        return best === undefined || !(best.durationSeconds > 0) ? null : { style, seconds: best.durationSeconds, meters: best.distanceMeters };
      } catch {
        return null;
      }
    })).then((ways) => {
      if (abort.signal.aborted || turn !== generation.current) return;
      setState({ status: "ready", ways: ways.filter((way): way is Way => way !== null) });
    });
    return () => abort.abort();
    // The rider's fix moves by metres while they read: the ways are asked again only when opened again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entryId, styles]);

  const pick = (style: ApproachStyle): void => {
    rememberApproachStyle(entryId, style);
    setPicked(style);
    setOpen(false);
  };
  const chosen = state.status === "ready" ? state.ways.find((way) => way.style === picked) : undefined;
  const summary = picked === null ? "How do you want to get there?"
    : chosen === undefined ? `There the ${APPROACH_STYLE_WORDS[picked].toLowerCase()} way`
    : `There the ${APPROACH_STYLE_WORDS[picked].toLowerCase()} way · ${clockLength(chosen.seconds).value} ${clockLength(chosen.seconds).unit}`;

  return (
    <div className="og-approach" data-testid="approach">
      <button type="button" className="og-approach__ask" aria-expanded={open} data-testid="approach-open" onClick={() => { if (!open) setState({ status: "loading" }); setOpen(!open); }}>
        <span>{summary}</span><i aria-hidden="true" />
      </button>
      {!open ? null : state.status !== "ready" ? (
        <p className="og-approach__note" role="status">Finding the ways there…</p>
      ) : state.ways.length === 0 ? (
        <p className="og-approach__note" role="status">Couldn&apos;t find a way there just now. Start still guides you to the start.</p>
      ) : (
        <ul className="og-approach__ways" aria-label="Ways to the start">
          {state.ways.map((way) => {
            const length = clockLength(way.seconds);
            const miles = way.meters / METERS_PER_MILE;
            return (
              <li key={way.style}>
                <button type="button" aria-pressed={picked === way.style} data-testid={`approach-${way.style}`} onClick={() => pick(way.style)}>
                  <strong>{APPROACH_STYLE_WORDS[way.style]}</strong>
                  <span className="og-approach__nums"><b>{length.value}</b> {length.unit} · <b>{miles >= 10 ? Math.round(miles) : miles.toFixed(1)}</b> mi</span>
                  <span className="og-approach__at">At the start {atClock(way.seconds, now())}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
