"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { forgetRoad, markedRoads, markRoad, noMarkedRoads, subscribeMarkedRoads } from "@/application/persistence/marked-road-repository";
import { heldOff, NO_NAME, roadName, type MarkedRoad, type RoadMark } from "@/application/roads/marked-roads";
import type { Coordinate } from "@/domain/ride/types";

/** What was just done to a road, and how to take it back. */
export interface ToldMark {
  readonly text: string;
  readonly undo: (() => void) | null;
}

export type MarkRoad = (mark: RoadMark, name: string | null, line: readonly Coordinate[]) => void;

const TOLD_MS = 9_000;
export const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

export const useMarkedRoads = (): readonly MarkedRoad[] => useSyncExternalStore(subscribeMarkedRoads, markedRoads, noMarkedRoads);

/**
 * The rider's own roads: saved for later, or never again. `lines` are the rides
 * on the screen; `without` asks for them again once one of them uses a road
 * just ruled out, and is absent when they are not the planner's to change.
 */
export function useRoadMarks({ lines, without }: {
  readonly lines: readonly (readonly Coordinate[])[];
  readonly without: ((said: string, undo: () => void) => void) | undefined;
}) {
  const marks = useMarkedRoads();
  const [told, setTold] = useState<ToldMark | null>(null);
  useEffect(() => {
    if (told === null) return undefined;
    const timer = setTimeout(() => setTold(null), TOLD_MS);
    return () => clearTimeout(timer);
  }, [told]);

  const mark = useCallback<MarkRoad>((kind, name, line) => {
    const made = markRoad(kind, name, line);
    if (made === null) { setTold({ text: "This phone has no room to remember that", undo: null }); return; }
    const said = roadName(made.road);
    if (kind === "never" && without !== undefined && lines.some((ride) => heldOff([made.road], ride).on.length > 0)) {
      setTold(null);
      without(`${capital(said)} is off your rides`, made.undo);
      return;
    }
    setTold({ text: kind === "like" ? `${capital(said === NO_NAME ? "road" : said)} saved` : `New rides stay off ${said}`, undo: () => { made.undo(); setTold(null); } });
  }, [lines, without]);

  return { marks, told, mark, forget: forgetRoad };
}
