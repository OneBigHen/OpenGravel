import { useCallback, useEffect, useRef, useState } from "react";

import { LOCATE_FAILURE_COPY, type LocateOutcome } from "@/application/geocoding/locate-once";
import { defaultLoopToleranceMinutes, DEFAULT_LOOP_MINUTES } from "@/application/planner/build-plan-request";
import { ROAD_TASTES, tasteOf, type RoadTaste } from "@/application/planner/ride-set";
import type { RideCommand } from "@/domain/ride/commands";
import type { LoopHeading, RideDocument } from "@/domain/ride/types";
import type { RideAsk } from "@/ui/next/AskPanel";
import type { PlannerUiStore } from "@/ui/stores/planner-ui-store";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";
import {
  loopFromCommand, loopHeadingCommand, loopTimeCommand, rideShapeCommand, roadCharacterCommand,
  surfacePreferenceCommand, surpriseLoopCommand, type RideDocumentStore,
} from "@/ui/stores/ride-document-store";

/** What a first-time rider is offered: two hours, and gravel only on a bike that takes it. */
export function firstAsk(document: RideDocument): RideAsk {
  return { minutes: 120, taste: document.intent.bike.maintainedGravel === "avoid" ? "curvy" : "mixed" };
}

export function askOf(document: RideDocument): RideAsk {
  const { time } = document.intent;
  return { minutes: time.kind === "budget" ? time.targetMinutes : DEFAULT_LOOP_MINUTES, taste: tasteOf(document.intent) };
}

const NEXT_WAY: Readonly<Record<LoopHeading, LoopHeading>> = { any: "north", north: "east", east: "south", south: "west", west: "any" };

/** A ride with nothing in it but, perhaps, where it starts. */
export function isBlank({ intent }: RideDocument): boolean {
  return intent.finish === null && intent.stops.length === 0 && intent.shaping.length === 0 && intent.sketch === null && intent.breadcrumb == null;
}

/**
 * The home's one action: a time and a kind of road become loops from where the
 * rider is. Everything goes through the planner's own typed commands, so the
 * same ride opens unchanged in today's planner.
 */
export function useRideAsk(input: {
  readonly document: RideDocument;
  readonly rideDocumentStore: RideDocumentStore;
  readonly planningSessionStore: PlanningSessionStore;
  readonly plannerUiStore: PlannerUiStore;
  readonly locateStart: () => Promise<LocateOutcome>;
  readonly markRevisionAttempted: (revision: number) => void;
  /** Startup has settled and this ride has no answer, plan or error of its own. */
  readonly idle: boolean;
}) {
  const { document, rideDocumentStore, planningSessionStore, plannerUiStore, locateStart, markRevisionAttempted, idle } = input;
  const [locating, setLocating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const ask = useCallback(async (wanted: RideAsk, heading: LoopHeading = "any"): Promise<void> => {
    setFailure(null);
    const run = (build: (current: RideDocument) => RideCommand): void => {
      const state = rideDocumentStore.getState();
      state.dispatch(build(state.document));
    };
    const toleranceMinutes = defaultLoopToleranceMinutes(wanted.minutes);
    const start = rideDocumentStore.getState().document.intent.start;
    if (start === null) {
      setLocating(true);
      const fix = await locateStart();
      setLocating(false);
      if (fix.status === "failed") {
        setFailure(LOCATE_FAILURE_COPY[fix.code]);
        return;
      }
      run((current) => surpriseLoopCommand(current, fix, { heading: "north", targetMinutes: wanted.minutes, toleranceMinutes }));
    } else if (!isBlank(rideDocumentStore.getState().document)) {
      run((current) => loopFromCommand(current, start.coordinate));
    }
    const taste = ROAD_TASTES[wanted.taste];
    run((current) => rideShapeCommand(current, "loop"));
    run((current) => loopTimeCommand(current, wanted.minutes, toleranceMinutes));
    run((current) => roadCharacterCommand(current, taste.roadCharacter));
    run((current) => surfacePreferenceCommand(current, taste.surface));
    run((current) => loopHeadingCommand(current, heading));
    const ready = rideDocumentStore.getState().document;
    if (ready.intent.start === null) return;
    markRevisionAttempted(ready.revision);
    plannerUiStore.getState().setCameraUserOwned(false);
    void planningSessionStore.getState().begin({ rideId: ready.rideId, rideRevision: ready.revision, intent: ready.intent });
  }, [rideDocumentStore, planningSessionStore, plannerUiStore, locateStart, markRevisionAttempted]);

  // Opening on rides: once the phone knows where it is (it never asks for
  // location by itself), the first set is planned without a tap.
  const opened = useRef(false);
  const ready = idle && document.intent.start !== null && isBlank(document);
  useEffect(() => {
    if (!ready || opened.current) return;
    opened.current = true;
    const { document: current } = rideDocumentStore.getState();
    void ask(current.intent.time.kind === "budget" ? askOf(current) : firstAsk(current));
  }, [ready, ask, rideDocumentStore]);

  const otherWay = useCallback((): void => {
    const { document: current } = rideDocumentStore.getState();
    void ask(askOf(current), NEXT_WAY[current.intent.loopHeading ?? "any"]);
  }, [ask, rideDocumentStore]);

  return { ask, otherWay, locating, failure };
}

export function askLabel(ask: { readonly minutes: number; readonly taste: RoadTaste }): string {
  const hours = ask.minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h · ${ROAD_TASTES[ask.taste].label}`;
}
