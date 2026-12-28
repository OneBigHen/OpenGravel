"use client";

/**
 * Cool stuff ahead on the ride: asks as the rider moves and picks the one place
 * worth showing. It runs with the ride screen, menu shut or open, so the card on
 * the map and the menu's row read one answer.
 *
 * It asks on its own pace (`shouldAsk`), never without signal or a good fix, and
 * drops what it was asking when the ride ends.
 */

import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  ANSWER_STALE_MS,
  DEFAULT_ASK_AGAIN,
  distanceToStop,
  glanceCard,
  outdoorGivesWay,
  overOnArrival,
  placeOnRide,
  remainingLine,
  shouldAsk,
  worthTheMap,
  type LastAsk,
  type StopAhead,
  type StopsAheadBody,
} from "@/application/ride-session/stops-ahead";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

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
  /** The last glance card on the map, and which places have had theirs. */
  lastCard(): { readonly id: string; readonly atMs: number } | null;
  hadCard(id: string): boolean;
  /** When the last card for an outdoor place was shown; `null` before the first. */
  lastOpenAirMs(): number | null;
  carded(id: string, atMs: number, openAir: boolean): void;
}

export function createStopAheadMemory(): StopAheadMemory {
  let last: LastAsk | null = null;
  let answer: Answer | null = null;
  let shown: string | null = null;
  const retired = new Set<string>();
  const closest = new Map<string, number>();
  let card: { readonly id: string; readonly atMs: number } | null = null;
  const cards = new Set<string>();
  let openAirMs: number | null = null;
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
    lastCard: () => card,
    hadCard: (id) => cards.has(id),
    lastOpenAirMs: () => openAirMs,
    carded: (id, atMs, openAir) => { card = { id, atMs }; cards.add(id); if (openAir) openAirMs = atMs; },
  };
}

export interface StopAheadInput {
  readonly memory: StopAheadMemory;
  /** The ride is still on. */
  readonly active: boolean;
  readonly position: Coordinate | null;
  /** A current fix: nothing is asked or claimed from a stale one. */
  readonly fixFresh: boolean;
  readonly headingDegrees: number | null;
  /** The pace expected for the rest of the ride, not the speed right now; `null` when unknown. */
  readonly averageMph: number | null;
  /** The route being followed; `null` on a free ride. */
  readonly route: readonly Coordinate[] | null;
  readonly alongMeters: number | null;
  readonly noSignal: boolean;
  /** The menu is open: its row stays the place it was, under the rider's thumb. */
  readonly menuOpen?: boolean;
}

export interface ShownStop {
  readonly stop: StopAhead;
  readonly meters: number;
}

export function useStopAhead(input: StopAheadInput): { readonly shown: ShownStop | null; readonly retire: (id: string) => void } {
  const { memory, active, position, fixFresh, route, alongMeters, noSignal, averageMph } = input;
  const [answer, setAnswer] = useState<Answer | null>(() => memory.answer());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [shownId, setShownId] = useState(() => memory.shownId());
  const [, setAnswered] = useState(0);
  const inFlight = useRef<AbortController | null>(null);

  const tick = useEffectEvent(() => {
    const now = Date.now();
    setNowMs(now);
    if (!active || position === null || !fixFresh || noSignal || navigator.onLine === false || inFlight.current !== null) return;
    if (!shouldAsk({ nowMs: now, position, last: memory.last() })) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const asked: LastAsk = { atMs: now, position, again: memory.last()?.again ?? DEFAULT_ASK_AGAIN };
    memory.asked(asked);
    const thin = (c: Coordinate): Coordinate => ({ lon: Number(c.lon.toFixed(3)), lat: Number(c.lat.toFixed(3)) });
    void fetch("/api/ride/stops-ahead", {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      signal: controller.signal,
      body: JSON.stringify({
        position: thin(position),
        ...(route === null
          ? input.headingDegrees === null ? {} : { headingDegrees: (input.headingDegrees + 360) % 360 }
          : { line: remainingLine(route, alongMeters).slice(0, 5_000).map(thin) }),
        ...(averageMph === null || averageMph < 5 || averageMph > 200 ? {} : { speedMph: Math.round(averageMph) }),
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

  const canAsk = active && position !== null && fixFresh && !noSignal;
  useEffect(() => {
    if (!active) return;
    const first = window.setTimeout(() => tick(), 0);
    const timer = window.setInterval(() => tick(), TICK_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [active, canAsk]);
  // The ride ended or the screen closed: nothing is still wanted.
  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, [active]);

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
        position, headingDegrees: input.headingDegrees, stop: stop.coordinate,
        riderAlongMeters: alongMeters, onRide, closestMeters: route === null ? closest : null,
      });
      // Along a route, passed is passed; a free rider can still turn back to it.
      if (distance.passed) {
        if (onRide !== null) seen.passed.push(stop.id);
      } else if (!overOnArrival(stop, distance.meters, nowMs, averageMph === null || averageMph < 5 ? undefined : averageMph)) {
        open.push({ stop, meters: distance.meters });
      }
    }
  }
  // A place fit for the map comes before one whose hours nobody knows.
  const fit = open.filter(({ stop }) => worthTheMap(stop));
  const choice = fit.length > 0 ? fit : open;
  const current = choice.find((entry) => entry.stop.id === shownId) ?? choice[0] ?? null;
  const cardFor = ({ stop, meters }: { readonly stop: StopAhead; readonly meters: number }) =>
    ({ nowMs, id: stop.id, meters, last: memory.lastCard(), had: memory.hadCard(stop.id), openAir: stop.openAir, lastOpenAirMs: memory.lastOpenAirMs() });
  // An overlook that has had its say does not keep an open cafe off the map until it is passed.
  const openPlace = current !== null && input.menuOpen !== true && outdoorGivesWay(cardFor(current))
    ? fit.find((entry) => entry.stop.openAir !== true && glanceCard(cardFor(entry)) === "start") : undefined;
  const shown = openPlace ?? current;
  if ((shown?.stop.id ?? null) !== shownId) setShownId(shown?.stop.id ?? null);
  useEffect(() => {
    for (const [id, meters] of seen.closest) memory.cameWithin(id, meters);
    for (const id of seen.passed) memory.retire(id);
    memory.show(shownId);
  });

  const retire = (id: string): void => {
    memory.retire(id);
    setShownId(null);
    setAnswered((count) => count + 1);
  };
  return { shown: active && !noSignal && fixFresh ? shown : null, retire };
}
