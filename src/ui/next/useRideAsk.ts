import { useCallback, useEffect, useRef, useState } from "react";

import { LOCATE_FAILURE_COPY, type LocateOutcome } from "@/application/geocoding/locate-once";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { defaultLoopToleranceMinutes, DEFAULT_LOOP_MINUTES } from "@/application/planner/build-plan-request";
import { leavesLater, leaveWords } from "@/application/planner/leave-time";
import { ROAD_TASTES, tasteOf } from "@/application/planner/ride-set";
import type { RideCommand } from "@/domain/ride/commands";
import type { DepartureIntent, LoopHeading, RideDocument } from "@/domain/ride/types";
import type { RideAsk } from "@/ui/next/AskPanel";
import type { PlannerUiStore } from "@/ui/stores/planner-ui-store";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";
import {
  departureCommand, directionsCommand, loopFromCommand, loopHeadingCommand, loopTimeCommand, rideShapeCommand, roadCharacterCommand,
  surfacePreferenceCommand, surpriseLoopCommand, type RideDocumentStore,
} from "@/ui/stores/ride-document-store";

/** A ride with a name or places of its own: not one this screen made up. */
export function isOwn(document: RideDocument): boolean {
  return document.title !== null || !isBlank(document);
}

/** What a first-time rider is offered: two hours, and gravel only on a bike that takes it. */
export function firstAsk(document: RideDocument): RideAsk {
  return { minutes: 120, taste: document.intent.bike.maintainedGravel === "avoid" ? "curvy" : "mixed", leaveAt: leavesLater(document.intent.departure, Date.now()) };
}

export function askOf(document: RideDocument): RideAsk {
  const { time } = document.intent;
  return { minutes: time.kind === "budget" ? time.targetMinutes : DEFAULT_LOOP_MINUTES, taste: tasteOf(document.intent), leaveAt: leavesLater(document.intent.departure, Date.now()) };
}

const departureAt = (at: string | null): DepartureIntent => (at === null ? { kind: "now" } : { kind: "future", at });

const NEXT_WAY: Readonly<Record<LoopHeading, LoopHeading>> = { any: "north", north: "east", east: "south", south: "west", west: "any" };

/** A ride with nothing in it but, perhaps, where it starts. */
export function isBlank({ intent }: RideDocument): boolean {
  return intent.finish === null && intent.stops.length === 0 && intent.shaping.length === 0 && intent.sketch === null && intent.breadcrumb == null;
}

/** The ride a new question took the place of, and how to get back to it. */
export interface ReplacedRide {
  readonly name: string;
  /** Undo steps back to it, true only while the ride is still at `revision`. */
  readonly steps: number;
  /** The revision it stood at, so its own line answers again and not a new plan of it. */
  readonly from: number;
  readonly revision: number;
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
  /** Whether this ride is being ridden right now. */
  readonly riding: () => Promise<boolean>;
  /** Startup has settled and this ride has no answer, plan or error of its own. */
  readonly idle: boolean;
}) {
  const { document, rideDocumentStore, planningSessionStore, plannerUiStore, locateStart, markRevisionAttempted, riding, idle } = input;
  const [locating, setLocating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [replaced, setReplaced] = useState<ReplacedRide | null>(null);

  const locate = useCallback(async (): Promise<LocateOutcome> => {
    setLocating(true);
    try { return await locateStart(); } finally { setLocating(false); }
  }, [locateStart]);

  /** Plans the ride as it now stands, once. */
  const begin = useCallback((backTo?: number): void => {
    const { document: ready } = rideDocumentStore.getState();
    markRevisionAttempted(ready.revision);
    plannerUiStore.getState().setCameraUserOwned(false);
    void planningSessionStore.getState().begin({ rideId: ready.rideId, rideRevision: ready.revision, intent: ready.intent, ...(backTo === undefined ? {} : { backTo }) });
  }, [rideDocumentStore, planningSessionStore, plannerUiStore, markRevisionAttempted]);

  /**
   * A ride still being ridden stays itself: other rides go on a copy with its
   * own id, or Start would say Resume and add the new ride to the old recording.
   */
  const leaveOpenRide = useCallback(async (): Promise<void> => {
    if (await riding()) await rideDocumentStore.getState().keepMyCopy();
  }, [riding, rideDocumentStore]);

  /** Runs commands as one step a rider can take back when they replace a ride of the rider's own. */
  const recorder = useCallback(() => {
    const { document: before } = rideDocumentStore.getState();
    let steps = 0;
    return {
      run(build: (current: RideDocument) => RideCommand): void {
        const state = rideDocumentStore.getState();
        if (state.dispatch(build(state.document)).outcome === "applied") steps += 1;
      },
      done(): void {
        const { revision } = rideDocumentStore.getState().document;
        setReplaced((last) => isOwn(before) ? { name: before.title ?? "your ride", steps, revision, from: before.revision }
          : last !== null && last.revision === before.revision ? { ...last, steps: last.steps + steps, revision } : null);
      },
    };
  }, [rideDocumentStore]);

  const ask = useCallback(async (wanted: RideAsk, heading: LoopHeading = "any"): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const toleranceMinutes = defaultLoopToleranceMinutes(wanted.minutes);
    const asked = rideDocumentStore.getState().document;
    const own = isOwn(asked);
    const { start } = asked.intent;
    // New rides leave from the rider, not from where the ride being replaced
    // started. Only when the phone cannot say where that is does that start stand in.
    const fix = start === null || own ? await locate() : null;
    if (rideDocumentStore.getState().document.revision !== asked.revision) return;
    if (fix?.status === "failed" && start === null) {
      setFailure(LOCATE_FAILURE_COPY[fix.code]);
      return;
    }
    const { run, done } = recorder();
    if (fix?.status === "located") run((current) => surpriseLoopCommand(current, fix, { heading: "north", targetMinutes: wanted.minutes, toleranceMinutes }));
    else if (own && start !== null) run((current) => loopFromCommand(current, start.coordinate));
    const taste = ROAD_TASTES[wanted.taste];
    run((current) => rideShapeCommand(current, "loop"));
    run((current) => loopTimeCommand(current, wanted.minutes, toleranceMinutes));
    run((current) => roadCharacterCommand(current, taste.roadCharacter));
    run((current) => surfacePreferenceCommand(current, taste.surface));
    run((current) => loopHeadingCommand(current, heading));
    run((current) => departureCommand(current, departureAt(wanted.leaveAt)));
    done();
    if (rideDocumentStore.getState().document.intent.start !== null) begin();
  }, [rideDocumentStore, leaveOpenRide, locate, recorder, begin]);

  /** "Go to a place": the way there from the rider, planned at once. */
  const goTo = useCallback(async (place: PlaceMatch): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { revision } = rideDocumentStore.getState().document;
    const fix = await locate();
    if (rideDocumentStore.getState().document.revision !== revision) return;
    if (fix.status === "failed") {
      setFailure(LOCATE_FAILURE_COPY[fix.code]);
      return;
    }
    const { run, done } = recorder();
    run((current) => directionsCommand(current, { ...place, placeId: place.id }, fix));
    done();
    begin();
  }, [rideDocumentStore, leaveOpenRide, locate, recorder, begin]);

  /** The same ride at another time. `sameLine`: its line is one someone made, so it stays; any other is planned for that time. */
  const leaveAt = useCallback(async (at: string | null, sameLine: boolean): Promise<void> => {
    if (await riding()) return;
    const state = rideDocumentStore.getState();
    const before = state.document.revision;
    if (state.dispatch(departureCommand(state.document, departureAt(at))).outcome === "applied") begin(sameLine ? before : undefined);
  }, [riding, rideDocumentStore, begin]);

  const goBack = useCallback((): void => {
    if (replaced === null) return;
    setFailure(null);
    for (let step = 0; step < replaced.steps; step += 1) rideDocumentStore.getState().undo();
    setReplaced(null);
    begin(replaced.from);
  }, [replaced, rideDocumentStore, begin]);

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

  return { ask, goTo, leaveAt, goBack, replaced: replaced?.revision === document.revision ? replaced.name : null, otherWay, locating, failure };
}

export function askLabel(ask: RideAsk, nowMs: number): string {
  const hours = ask.minutes / 60;
  // The day leads: on a narrow phone the end of the line is what gets cut.
  return `${ask.leaveAt === null ? "" : `${leaveWords(ask.leaveAt, nowMs)} · `}${Number.isInteger(hours) ? hours : hours.toFixed(1)} h · ${ROAD_TASTES[ask.taste].label}`;
}
