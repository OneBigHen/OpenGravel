"use client";

/**
 * What the rider meets in the coming hour, under the turn card: one line, the
 * worst first ("Rain in 25 min · Gusts to 40 mph"). Asked every few minutes.
 * With no signal the last answer counts down until it is about roads already
 * ridden; what needs no signal (road work, fords, sunset, deer hour) stays.
 */

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { aheadFacts, isAheadReport, isWetNow, pointsAhead, type AheadFact, type AheadReport } from "@/application/ride-ahead/sky";
import { sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import type { RideItemId } from "@/application/ride-session/ride-shown";
import type { WaterCrossings } from "@/application/water/crossings";
import { haversine } from "@/domain/geometry/analysis";
import type { LineStretch } from "@/application/route-intelligence/line-check";
import type { Coordinate } from "@/domain/ride/types";
import "./ride-ahead.css";

const ASK_EVERY_MS = 5 * 60_000;
/** After an answer that never came. */
const AGAIN_MS = 60_000;
const CLOCK_MS = 30_000;
/** Worth a glance, not a place on the map for the whole ride (owner, 2026-12-30). */
const SHOWN_MS = 30_000;

export interface RideAheadInput {
  /** Off when no ride is on. */
  readonly on: boolean;
  readonly noSignal: boolean;
  readonly here: Coordinate | null;
  readonly line: readonly Coordinate[];
  readonly alongMeters: number | null;
  readonly remainingSeconds: number | null;
  /** Road work reported on this ride; kept on the phone, so it needs no signal. */
  readonly work?: readonly LineStretch[] | undefined;
  readonly trouble?: readonly LineStretch[] | undefined;
  /** The water crossings mapped on it, kept the same way. */
  readonly water?: WaterCrossings | null;
  /** What the rider switched off. */
  readonly hidden: ReadonlySet<RideItemId>;
  /** Told of each new answer: the voice asks it whether the sun is out. */
  readonly onSky?: ((report: AheadReport) => void) | undefined;
  readonly say: (text: string) => void;
}

const newsOf = ({ kind, nth }: AheadFact): string => (nth === undefined ? kind : `${kind}:${nth}`);

export function useRideAhead({ on, noSignal, here, line, alongMeters, remainingSeconds, work, trouble, water, hidden, onSky, say }: RideAheadInput): { readonly facts: readonly AheadFact[]; readonly wetNow: boolean } {
  const [report, setReport] = useState<AheadReport | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const along = useMemo(() => { const meters = [0]; for (let at = 1; at < line.length; at += 1) meters.push(meters[at - 1]! + haversine(line[at - 1]!, line[at]!)); return meters; }, [line]);
  const located = here !== null;

  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, [on]);

  const body = useEffectEvent((): string | null => (here === null ? null : JSON.stringify({ points: pointsAhead({ here, line, along, alongMeters, remainingSeconds }).map(({ lon, lat, inSeconds }) => [lon, lat, inSeconds]) })));
  const heard = useEffectEvent((told: AheadReport) => onSky?.(told));
  // A new line is a new way ahead: ask again.
  useEffect(() => {
    if (!on || noSignal || !located) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (): Promise<void> => {
      const asked = body();
      const answer = asked === null ? null : await fetch("/api/ride-ahead", { method: "POST", headers: { "content-type": "application/json" }, body: asked, signal: controller.signal })
        .then(async (response) => (response.ok ? await response.json() as unknown : null)).catch(() => null);
      if (controller.signal.aborted) return;
      const good = isAheadReport(answer);
      // The phone's own clock counts it down.
      if (good) { const at = Date.now(); const told = { ...answer, askedAtMs: at }; setReport(told); setNowMs(at); heard(told); }
      timer = setTimeout(() => { void ask(); }, good ? ASK_EVERY_MS : AGAIN_MS);
    };
    void ask();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [on, noSignal, located, line]);

  const facts = useMemo(() => {
    if (!on) return [];
    const sunset = here === null ? null : sunsetOnDepartureDay(here, new Date(nowMs).toISOString());
    return aheadFacts(report, { nowMs, sunsetMs: sunset === null ? null : Date.parse(sunset.sunset), endsMs: remainingSeconds === null ? null : nowMs + remainingSeconds * 1000, work, trouble, water, alongMeters, hidden });
  }, [on, here, nowMs, remainingSeconds, report, work, trouble, water, alongMeters, hidden]);

  // Each kind of trouble is said once on a ride, and each road work and ford once; a changing number is not news.
  const told = useRef(new Set<string>());
  const due = facts.filter((fact) => fact.say !== null).map(newsOf).join();
  const speak = useEffectEvent(() => {
    const news = facts.filter((fact) => fact.say !== null && !told.current.has(newsOf(fact)));
    if (news.length === 0) return;
    for (const fact of news) told.current.add(newsOf(fact));
    if (hidden.has("say-ahead")) return;
    say(news.map(({ say: words }) => words).join(" "));
  });
  useEffect(() => { if (due !== "") speak(); }, [due]);
  return { facts, wetNow: on && isWetNow(report, nowMs) };
}

/** The line leaves after a glance and comes back when there is news: another kind of trouble, not another count. */
export function RideAheadLine({ facts, covered = false }: { readonly facts: readonly AheadFact[]; readonly covered?: boolean }) {
  const news = facts.map((fact) => `${newsOf(fact)}/${fact.tone}`).join();
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    // Only time on the screen counts: under the menu it has not been seen.
    if (news === "" || covered) return;
    const timer = setTimeout(() => setSeen(news), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [news, covered]);
  if (covered || facts.length === 0 || seen === news) return null;
  return (
    <p className="og-ride-ahead" data-testid="ride-ahead" data-tone={facts[0]!.tone}>
      {facts.map(({ kind, text, tone }) => <span key={kind} data-kind={kind} data-tone={tone}>{text}</span>)}
    </p>
  );
}
