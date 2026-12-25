"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { WayAround } from "@/application/planner/ride-around";
import { acceptRoads, askRoads, lookForWayAround, roadsAccepted, stops, type RoadsAnswer } from "@/application/planner/road-gate";
import type { LineCheck } from "@/application/route-intelligence/line-check";
import type { Coordinate, RideIntent } from "@/domain/ride/types";

/** Start waits this long for the road check; after that the rider decides. */
const START_WAIT_MS = 7_000;
const LATE: RoadsAnswer = { answered: false };

/** Ride it, do not, or ride it around what is shut. */
export type GateAnswer = boolean | WayAround;

export interface GateQuestion {
  /** `null` when nobody could check the roads. */
  readonly check: LineCheck | null;
  /** The phone itself says it has no signal: asking again cannot help. */
  readonly noSignal: boolean;
  readonly answer: (choice: GateAnswer | "again") => void;
}

/** `undefined` while it is looked for, `null` when there is none. */
export type AroundState = WayAround | null | undefined;

const waited = <Value,>(promise: Promise<Value>, late: Value): Promise<Value> =>
  Promise.race([promise, new Promise<Value>((resolve) => { window.setTimeout(() => resolve(late), START_WAIT_MS); })]);

/**
 * Between Start and the ride: a ready-made line is asked about while it is on
 * screen, so Start usually goes straight through, and only a road that can stop
 * the ride, or no answer at all, puts a question in front of the rider.
 */
export function useRoadGate(line: readonly Coordinate[] | null, intent: () => RideIntent): {
  readonly question: GateQuestion | null;
  readonly around: AroundState;
  readonly ask: () => Promise<GateAnswer>;
} {
  const [question, setQuestion] = useState<GateQuestion | null>(null);
  const [found, setFound] = useState<{ readonly line: readonly Coordinate[]; readonly around: WayAround | null } | null>(null);
  const intentRef = useRef(intent);
  useEffect(() => { intentRef.current = intent; }, [intent]);

  const look = useCallback((shut: readonly Coordinate[], check: LineCheck): void => {
    void lookForWayAround(shut, check, intentRef.current()).then((around) => setFound({ line: shut, around }));
  }, []);

  useEffect(() => {
    if (line === null || line.length < 2) return;
    let live = true;
    void askRoads(line).then((answer) => { if (live && answer.answered && answer.check !== null && stops(answer)) look(line, answer.check); });
    return () => { live = false; };
  }, [line, look]);

  const ask = useCallback(async (): Promise<GateAnswer> => {
    if (line === null || line.length < 2 || roadsAccepted(line)) return true;
    for (;;) {
      const roads = await waited(askRoads(line), LATE);
      if (!stops(roads)) return true;
      const check = roads.answered ? roads.check : null;
      if (check !== null) look(line, check);
      const choice = await new Promise<GateAnswer | "again">((resolve) => setQuestion({ check, noSignal: navigator.onLine === false, answer: resolve }));
      setQuestion(null);
      if (choice === "again") continue;
      if (choice === true) acceptRoads(line);
      return choice;
    }
  }, [line, look]);

  return { question, around: found !== null && found.line === line ? found.around : undefined, ask };
}
