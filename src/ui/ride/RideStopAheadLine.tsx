"use client";

/**
 * "Farmers market in 9 mi · On until 1 PM": the one thing worth stopping for
 * ahead, in the ride sheet under the gas and break lines. Silent: nothing is
 * spoken and nothing pops up. "Not now" retires the place for this ride.
 *
 * It asks as the rider moves (`shouldAsk`), never without signal or a good fix,
 * and it yields: the stylesheet hides it beside a gas warning or a break offer,
 * and the ride screen holds it back for a turn, a reroute or road news.
 */

import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  ANSWER_STALE_MS,
  DEFAULT_ASK_AGAIN,
  distanceToStop,
  overOnArrival,
  placeOnRide,
  remainingLine,
  shouldAsk,
  stopAheadText,
  type LastAsk,
  type StopAhead,
  type StopsAheadBody,
} from "@/application/ride-session/stops-ahead";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import "./ride-fuel.css";

const MPH_PER_MPS = 2.236936;
const TICK_MS = 5_000;

interface Answer {
  readonly stops: readonly StopAhead[];
  readonly atMs: number;
}

/** What outlives the line: the sheet's rows come and go, the ride does not. */
export interface StopAheadMemory {
  last(): LastAsk | null;
  asked(ask: LastAsk): void;
  answer(): Answer | null;
  answered(answer: Answer): void;
  /** The place on screen, kept while it still holds so it never swaps under a thumb. */
  shownId(): string | null;
  show(id: string | null): void;
  /** Answered or passed: never offered again this ride. */
  isRetired(id: string): boolean;
  retire(id: string): void;
  /** Free rides: the closest the rider has been to each. */
  closest(id: string): number | null;
  cameWithin(id: string, meters: number): void;
}

export function createStopAheadMemory(): StopAheadMemory {
  let last: LastAsk | null = null;
  let answer: Answer | null = null;
  let shown: string | null = null;
  const retired = new Set<string>();
  const closest = new Map<string, number>();
  return {
    last: () => last,
    asked: (ask) => { last = ask; },
    answer: () => answer,
    answered: (next) => { answer = next; },
    shownId: () => shown,
    show: (id) => { shown = id; },
    isRetired: (id) => retired.has(id),
    retire: (id) => { retired.add(id); },
    closest: (id) => closest.get(id) ?? null,
    cameWithin: (id, meters) => { closest.set(id, meters); },
  };
}

export interface RideStopAheadLineProps {
  readonly memory: StopAheadMemory;
  readonly position: Coordinate | null;
  /** A current fix: nothing is asked or claimed from a stale one. */
  readonly fixFresh: boolean;
  readonly headingDegrees: number | null;
  readonly speedMps: number | null;
  /** The route being followed; `null` on a free ride. */
  readonly route: readonly Coordinate[] | null;
  readonly alongMeters: number | null;
  readonly noSignal: boolean;
  /** Something that matters more is on screen: a turn, a reroute, road news. */
  readonly held: boolean;
  readonly busy?: boolean;
  readonly onAddStop?: ((coordinate: Coordinate, name: string) => void) | undefined;
  /** What the button says: a free ride has no ride to add a stop to. */
  readonly addLabel?: string;
}

export function RideStopAheadLine(props: RideStopAheadLineProps) {
  const { memory, position, fixFresh, route, alongMeters, noSignal } = props;
  const [answer, setAnswer] = useState<Answer | null>(() => memory.answer());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [shownId, setShownId] = useState(() => memory.shownId());
  const [, setAnswered] = useState(0);
  const inFlight = useRef<AbortController | null>(null);

  const tick = useEffectEvent(() => {
    const now = Date.now();
    setNowMs(now);
    if (position === null || !fixFresh || noSignal || navigator.onLine === false || inFlight.current !== null) return;
    if (!shouldAsk({ nowMs: now, position, last: memory.last() })) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const asked: LastAsk = { atMs: now, position, again: memory.last()?.again ?? DEFAULT_ASK_AGAIN };
    memory.asked(asked);
    const mph = props.speedMps === null ? null : props.speedMps * MPH_PER_MPS;
    const thin = (c: Coordinate): Coordinate => ({ lon: Number(c.lon.toFixed(3)), lat: Number(c.lat.toFixed(3)) });
    void fetch("/api/ride/stops-ahead", {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      signal: controller.signal,
      body: JSON.stringify({
        position: thin(position),
        ...(route === null
          ? props.headingDegrees === null ? {} : { headingDegrees: (props.headingDegrees + 360) % 360 }
          : { line: remainingLine(route, alongMeters).slice(0, 5_000).map(thin) }),
        ...(mph === null || mph < 5 ? {} : { speedMph: Math.round(mph) }),
      }),
    })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as StopsAheadBody;
        if (controller.signal.aborted || body.availability !== "available") return;
        const next = { stops: body.stops, atMs: now };
        memory.asked({ ...asked, again: body.askAgain });
        memory.answered(next);
        setAnswer(next);
      })
      // No answer is no line; the next tick that is due asks again.
      .catch(() => undefined)
      .finally(() => {
        if (inFlight.current === controller) inFlight.current = null;
      });
  });

  const canAsk = position !== null && fixFresh && !noSignal;
  useEffect(() => {
    const first = window.setTimeout(() => tick(), 0);
    const timer = window.setInterval(() => tick(), TICK_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [canAsk]);
  // The ride ended or the screen closed: nothing is still wanted.
  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  // Placed once per answer and route, from where the rider was when it came.
  const [placed, setPlaced] = useState<{ readonly answer: Answer; readonly route: readonly Coordinate[]; readonly on: ReadonlyMap<string, ReturnType<typeof placeOnRide>> } | null>(null);
  if (answer !== null && route !== null && alongMeters !== null && (placed?.answer !== answer || placed.route !== route)) {
    setPlaced({ answer, route, on: new Map(answer.stops.map((stop) => [stop.id, placeOnRide(route, stop.coordinate, alongMeters)])) });
  }

  // What still holds, worked out from the fix in hand; what that teaches is kept below.
  const seen: { readonly closest: [string, number][]; readonly passed: string[] } = { closest: [], passed: [] };
  const open: { readonly stop: StopAhead; readonly meters: number }[] = [];
  if (position !== null && answer !== null && nowMs - answer.atMs <= ANSWER_STALE_MS) {
    for (const stop of answer.stops) {
      if (memory.isRetired(stop.id)) continue;
      const onRide = route === null || alongMeters === null ? null : placed?.on.get(stop.id);
      // Not on what is left of this ride.
      if (onRide === undefined || (onRide === null && route !== null && alongMeters !== null)) continue;
      const straight = haversine(position, stop.coordinate);
      const closest = Math.min(straight, memory.closest(stop.id) ?? straight);
      seen.closest.push([stop.id, closest]);
      const distance = distanceToStop({
        position, headingDegrees: props.headingDegrees, stop: stop.coordinate,
        riderAlongMeters: alongMeters, onRide, closestMeters: route === null ? closest : null,
      });
      // Along a route, passed is passed; a free rider can still turn back to it.
      if (distance.passed) {
        if (onRide !== null) seen.passed.push(stop.id);
      } else if (!overOnArrival(stop, distance.meters, nowMs)) {
        open.push({ stop, meters: distance.meters });
      }
    }
  }
  const shown = open.find((entry) => entry.stop.id === shownId) ?? open[0] ?? null;
  if ((shown?.stop.id ?? null) !== shownId) setShownId(shown?.stop.id ?? null);
  useEffect(() => {
    for (const [id, meters] of seen.closest) memory.cameWithin(id, meters);
    for (const id of seen.passed) memory.retire(id);
    memory.show(shownId);
  });

  if (shown === null || props.held || noSignal || !fixFresh) return null;
  const { stop } = shown;
  const retire = (): void => {
    memory.retire(stop.id);
    setShownId(null);
    setAnswered((count) => count + 1);
  };
  return (
    <section className="og-ride-fuel og-ride-stop-ahead" data-testid="ride-stop-ahead" data-tone="next" aria-label="Worth a stop ahead">
      <p className="og-ride-fuel__line" data-testid="ride-stop-ahead-line">{stopAheadText(stop, shown.meters)}</p>
      <div className="og-ride-fuel__actions">
        {props.onAddStop === undefined ? null : (
          <button type="button" className="og-ride__action og-ride__action--primary" data-testid="ride-stop-ahead-add"
            disabled={props.busy} aria-busy={props.busy ? "true" : undefined}
            onClick={() => {
              props.onAddStop?.(stop.coordinate, stop.name);
              retire();
            }}>
            {props.addLabel ?? "Add stop"}
          </button>
        )}
        <button type="button" className="og-ride__action og-ride__action--link" data-testid="ride-stop-ahead-dismiss" onClick={retire}>
          Not now
        </button>
      </div>
    </section>
  );
}
