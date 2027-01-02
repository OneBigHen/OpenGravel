import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { LOCATE_FAILURE_COPY, type LocateOutcome } from "@/application/geocoding/locate-once";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { defaultLoopToleranceMinutes, DEFAULT_LOOP_MINUTES } from "@/application/planner/build-plan-request";
import { homeByOf, isOver, loopAskFor, setHomeBy, type HomeBy } from "@/application/planner/home-by";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import { keptIn, placesAlong } from "@/application/planner/keep-stretch";
import { authorRoadSpan, removeRoadSpanCommand } from "@/application/planner/road-span-authoring";
import { MAX_PROVIDER_SPAN_ANCHORS } from "@/application/planner/route-provider";
import { clockWords, leavesLater, leaveWords } from "@/application/planner/leave-time";
import { goesAlong, runsAgainst } from "@/application/planner/other-way";
import { RIDE_HOURS, ROAD_TASTES, tasteOf, type RoadTaste } from "@/application/planner/ride-set";
import { routeOrderInsertionBeforeId } from "@/application/planner/stop-insertion";
import { haversine } from "@/domain/geometry/analysis";
import type { RideCommand, RideCommandResult } from "@/domain/ride/commands";
import type { RoadSpanId, StopId } from "@/domain/ride/ids";
import type { RouteCandidateId } from "@/domain/route/ids";
import type { Coordinate, DepartureIntent, LoopHeading, RideDocument, StopPoint } from "@/domain/ride/types";
import type { RideAsk } from "@/ui/next/AskPanel";
import { isPlainRide } from "@/ui/stores/last-open";
import type { PlannerUiStore } from "@/ui/stores/planner-ui-store";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";
import {
  clearRideCommand, departureCommand, directionsCommand, insertStopCommand, loopFromCommand, placeFinishCommand, removeStopCommand, loopHeadingCommand, loopTimeCommand, reverseRideCommand, rideShapeCommand, roadCharacterCommand, tollPolicyCommand,
  rideBudgetCommand, surfacePreferenceCommand, surpriseLoopCommand, type RideDocumentStore,
} from "@/ui/stores/ride-document-store";

/** A ride with a name or places of its own: not one this screen made up. */
export function isOwn(document: RideDocument): boolean {
  return document.title !== null || !isBlank(document);
}

/** Said when the road the rider wants is more than a day's loop away. */
const tooFar = (name: string): string => `${name} is too far from here for a loop in one day.`;

/** Said when the time to be back leaves no room for a ride. */
const TOO_LATE = "There is no time left for a ride before you need to be back. Pick a later time.";

/** What a first-time rider is offered: two hours, and gravel only on a bike that takes it. */
export function firstAsk(document: RideDocument): RideAsk {
  return { minutes: 120, taste: document.intent.bike.maintainedGravel === "avoid" ? "curvy" : "mixed", leaveAt: leavesLater(document.intent.departure, Date.now()), homeBy: null };
}

export function askOf(document: RideDocument): RideAsk {
  const { time } = document.intent;
  const now = Date.now();
  const leaveAt = leavesLater(document.intent.departure, now);
  const home = homeByOf(String(document.rideId));
  const minutes = time.kind === "budget" ? time.targetMinutes : DEFAULT_LOOP_MINUTES;
  // Once the time to be back has gone by, the ride is asked for by its length again, a length on the list.
  const over = home !== null && isOver(home, leaveAt === null ? now : Date.parse(leaveAt));
  return { minutes: over ? RIDE_HOURS.reduce<number>((best, each) => (Math.abs(each - minutes) < Math.abs(best - minutes) ? each : best), RIDE_HOURS[0]) : minutes, taste: tasteOf(document.intent), leaveAt, homeBy: over ? null : home };
}

/** The time a loop needs to get to the road the rider keeps, along it and back; `null` when no ride length here is enough. */
export function minutesAlong(from: Coordinate, places: readonly Coordinate[]): (typeof RIDE_HOURS)[number] | null {
  const [first, last] = [places[0], places.at(-1)];
  if (first === undefined || last === undefined) return RIDE_HOURS[0];
  const along = places.reduce((sum, place, index) => (index === 0 ? 0 : sum + haversine(places[index - 1]!, place)), 0);
  // Roads are longer than the line between two places, and a loop comes home another way.
  const minutes = ((haversine(from, first) + haversine(last, from)) * ROAD_FACTOR + along) / LOOP_METERS_PER_MINUTE;
  return RIDE_HOURS.find((each) => each + defaultLoopToleranceMinutes(each) >= minutes) ?? null;
}

/** What the rider last asked for, or what a first-time rider is offered. */
export function askAgain(document: RideDocument): RideAsk {
  return document.intent.time.kind === "budget" ? askOf(document) : firstAsk(document);
}

const ROAD_FACTOR = 1.3;
/** About 38 mph: country roads, with their stops. */
const LOOP_METERS_PER_MINUTE = 1_020;

const departureAt = (at: string | null): DepartureIntent => (at === null ? { kind: "now" } : { kind: "future", at });

const NEXT_WAY: Readonly<Record<LoopHeading, LoopHeading>> = { any: "north", north: "east", east: "south", south: "west", west: "any" };

/** A ride with nothing in it but, perhaps, where it starts. */
export function isBlank({ intent }: RideDocument): boolean {
  return intent.finish === null && intent.stops.length === 0 && intent.shaping.length === 0 && intent.sketch === null && intent.breadcrumb == null;
}

/** Clears the ride to a blank map and says how many undos bring it back. */
export function clearToBlank(store: RideDocumentStore): number {
  let steps = 0;
  // Clearing a trip keeps where the rider is as its start; a second one clears that too.
  for (let left = store.getState().document; steps < 2 && (left.intent.start !== null || !isBlank(left) || keptIn(left.intent) !== null); left = store.getState().document) {
    if (store.getState().dispatch(clearRideCommand(left)).outcome !== "applied") break;
    steps += 1;
  }
  return steps;
}

type Fix = Extract<LocateOutcome, { status: "located" }>;

/** Farther than this from where last time's loops start, "from where you are" is not true any more. */
const MOVED_METERS = 5_000;
/** A start this fresh is where the rider is. */
const FRESH_START_MS = 10 * 60_000;
/** How the far end of a road that is part of the ride is called. */
const ROAD_END = "End of ";
/** The stops that go when this one does: a road leaves the ride with both its ends. */
export function leavingWith(stops: readonly StopPoint[], stopId: StopId): readonly StopId[] {
  const at = stops.findIndex((stop) => stop.id === stopId);
  const [before, stop, after] = [stops[at - 1], stops[at], stops[at + 1]];
  if (stop === undefined) return [stopId];
  if (isOneRoad(stop, after)) return [stopId, after!.id];
  return isOneRoad(before, stop) ? [before!.id, stopId] : [stopId];
}
/** Two stops in a row that are a road's two ends, whichever way round the ride goes. */
function isOneRoad(one: StopPoint | undefined, next: StopPoint | undefined): boolean {
  return one?.label !== undefined && next?.label !== undefined && (next.label === `${ROAD_END}${one.label}` || one.label === `${ROAD_END}${next.label}`);
}
/** The far ends of the ride's roads. The rider asked for a road, so it is one pin and one row: its near end. */
export function roadEnds(stops: readonly StopPoint[]): ReadonlySet<string> {
  return new Set(stops.flatMap((stop, at) => (stop.label?.startsWith(ROAD_END) === true && (isOneRoad(stops[at - 1], stop) || isOneRoad(stop, stops[at + 1])) ? [stop.id] : [])));
}
/** Two stops this close are one place. */
const SAME_SPOT_METERS = 30;
/** Opening on rides does not wait longer than this to hear whether the rider has moved. */
const MOVED_WAIT_MS = 3_000;

/** Loops this screen made from the rider's own location, a while ago. A start the rider picked is theirs to keep. */
export function mayHaveMoved(document: RideDocument, now = Date.now()): boolean {
  const from = document.intent.start?.provenance;
  return from?.type === "gps" && !isOwn(document) && keptIn(document.intent) === null && !(now - Date.parse(from.observedAt) < FRESH_START_MS);
}

/** The ride a new question took the place of, and how to get back to it. */
export interface ReplacedRide {
  readonly name: string;
  /** Undo steps back to it, true only while the ride is still at `revision`. */
  readonly steps: number;
  /** The revision it stood at, so its own line answers again and not a new plan of it. */
  readonly from: number;
  readonly revision: number;
  /** When it had to be back. */
  readonly home: HomeBy | null;
  /** The road these rides were asked again without: said, with Undo, instead of "Go back to". */
  readonly offRoad?: string;
  /** What else has to be taken back with it. */
  readonly undo?: () => void;
  /** What "Go back" offered before a road was ruled out; offered again once that is taken back. */
  readonly earlier?: ReplacedRide | undefined;
  /** The answer it stood in, when its places did not change and one revision had several. */
  readonly generation?: number;
  /** The ride's own line, for planning it again along it once that answer is gone. */
  readonly line?: readonly Coordinate[];
}

/** A road of the rider's own to ride loops along. */
export interface AlongRoad {
  readonly name: string;
  readonly line: readonly Coordinate[];
}

/** Said when a way that was checked could not be planned after all. */
const NOT_THAT_WAY = "That way could not be planned just now, so this is your ride as it was.";

/**
 * The home's one action: a time and a kind of road become loops from where the
 * rider is. Everything goes through the planner's own typed commands, so the
 * same ride opens unchanged in today's planner.
 */
export function useRideAsk(input: {
  readonly document: RideDocument;
  readonly rideDocumentStore: RideDocumentStore;
  readonly planningSessionStore: PlanningSessionStore;
  readonly geometryStore?: GeometryStore | undefined;
  readonly plannerUiStore: PlannerUiStore;
  readonly locateStart: () => Promise<LocateOutcome>;
  readonly quietFix: () => Promise<LocateOutcome | null>;
  readonly markRevisionAttempted: (revision: number) => void;
  /** Whether this ride is being ridden right now. */
  readonly riding: () => Promise<boolean>;
  /** The ride from last time, if any, is back. */
  readonly settled: boolean;
  /** The ride that came back is from more than a day ago, and nobody asked for it. */
  readonly leftBehind: boolean;
  /** Startup has settled and this ride has no answer, plan or error of its own. */
  readonly idle: boolean;
}) {
  const { document, rideDocumentStore, planningSessionStore, geometryStore, plannerUiStore, locateStart, quietFix, markRevisionAttempted, riding, settled, leftBehind, idle } = input;
  const [locating, setLocating] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The road that no loop from here reaches. */
  const [far, setFar] = useState<RoadSpanId | null>(null);
  const [replaced, setReplaced] = useState<ReplacedRide | null>(null);

  const locate = useCallback(async (): Promise<LocateOutcome> => {
    setLocating(true);
    try { return await locateStart(); } finally { setLocating(false); }
  }, [locateStart]);

  /** Plans the ride as it now stands, once. */
  const begin = useCallback((backTo?: number, keepLine?: readonly Coordinate[], backToGeneration?: number): Promise<void> => {
    const { document: ready } = rideDocumentStore.getState();
    markRevisionAttempted(ready.revision);
    plannerUiStore.getState().setCameraUserOwned(false);
    return planningSessionStore.getState().begin({ rideId: ready.rideId, rideRevision: ready.revision, intent: ready.intent, ...(backTo === undefined ? {} : { backTo }), ...(backToGeneration === undefined ? {} : { backToGeneration }), ...(keepLine === undefined || keepLine.length < 2 ? {} : { keepLine }) });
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
    const home = homeByOf(String(before.rideId));
    let steps = 0;
    return {
      run(build: (current: RideDocument) => RideCommand): RideCommandResult {
        const state = rideDocumentStore.getState();
        const result = state.dispatch(build(state.document));
        if (result.outcome === "applied") steps += 1;
        return result;
      },
      /** `same`: the ride stays itself, so there is none to go back to. */
      done(same = false): void {
        const { revision } = rideDocumentStore.getState().document;
        // Rides with a road the rider keeps are theirs too, however they were made.
        const kept = keptIn(before.intent);
        setReplaced((last) => (isOwn(before) || kept !== null) && !same ? { name: before.title ?? (isOwn(before) ? "your ride" : "the last rides"), steps, revision, from: before.revision, home }
          : last !== null && last.offRoad === undefined && last.revision === before.revision ? { ...last, steps: last.steps + steps, revision } : null);
      },
    };
  }, [rideDocumentStore]);

  const ask = useCallback(async (asking: RideAsk, heading: LoopHeading = "any", from?: Fix | Coordinate, letGo?: RoadSpanId, along?: AlongRoad): Promise<void> => {
    let wanted = asking;
    setFailure(null);
    // Back by a time: how long the ride may be follows from when it leaves, and is worked out afresh each time.
    const lengthNow = () => (wanted.homeBy === null ? { minutes: wanted.minutes, toleranceMinutes: defaultLoopToleranceMinutes(wanted.minutes) }
      : loopAskFor(wanted.homeBy, Math.max(Date.now(), wanted.leaveAt === null ? 0 : Date.parse(wanted.leaveAt))));
    if (lengthNow() === null) { setFailure(TOO_LATE); return; }
    await leaveOpenRide();
    const asked = rideDocumentStore.getState().document;
    const own = isOwn(asked);
    const { start } = asked.intent;
    // New rides leave from the rider, not from where the ride being replaced
    // started. Only when the phone cannot say where that is does that start stand in.
    const spot = from !== undefined && "lon" in from ? from : null;
    const fix = spot !== null ? null : from !== undefined && "status" in from ? from : start === null || own ? await locate() : null;
    if (rideDocumentStore.getState().document.revision !== asked.revision) return;
    if (fix?.status === "failed" && start === null) {
      setFailure(LOCATE_FAILURE_COPY[fix.code]);
      return;
    }
    // The first loops along a road are as long as it takes to ride it from here; the rider asked for the road, not for a length.
    const held = asked.intent.time.kind === "none" && isBlank(asked) ? keptIn(asked.intent) : null;
    const anchors = along === undefined ? held?.anchorRefs : placesAlong(along.line, MAX_PROVIDER_SPAN_ANCHORS);
    if (anchors !== undefined) {
      const here = spot ?? (fix?.status === "located" ? fix.coordinate : start?.coordinate);
      const least = here === undefined ? null : minutesAlong(here, anchors);
      if (least === null) { setFailure(tooFar(along?.name ?? held?.label ?? "That road")); if (along === undefined && held !== null) setFar(held.id); return; }
      wanted = { ...wanted, minutes: Math.max(wanted.minutes, least) };
    }
    // Finding the rider can take a while, and the deadline does not wait for it.
    const length = lengthNow();
    if (length === null) { setFailure(TOO_LATE); return; }
    const { minutes, toleranceMinutes } = length;
    const { run, done } = recorder();
    if (spot !== null) run((current) => loopFromCommand(current, spot));
    else if (fix?.status === "located") run((current) => surpriseLoopCommand(current, fix, { heading: "north", targetMinutes: minutes, toleranceMinutes }));
    else if (own && start !== null) run((current) => loopFromCommand(current, start.coordinate));
    if (letGo !== undefined) run((current) => removeRoadSpanCommand(current, letGo));
    const taste = ROAD_TASTES[wanted.taste];
    run((current) => rideShapeCommand(current, "loop"));
    run((current) => loopTimeCommand(current, minutes, toleranceMinutes));
    run((current) => roadCharacterCommand(current, taste.roadCharacter));
    run((current) => surfacePreferenceCommand(current, taste.surface));
    run((current) => loopHeadingCommand(current, heading));
    run((current) => departureCommand(current, departureAt(wanted.leaveAt)));
    if (wanted.noTolls === true) run((current) => tollPolicyCommand(current, true));
    if (along !== undefined && anchors !== undefined && geometryStore !== undefined) {
      const before = keptIn(rideDocumentStore.getState().document.intent);
      if (before !== null) run((current) => removeRoadSpanCommand(current, before.id));
      const kept = await authorRoadSpan({ document: rideDocumentStore.getState().document, geometry: along.line, anchors, direction: "either", mode: "must", geometryStore, dispatch: (command) => run(() => command), name: along.name }).catch(() => undefined);
      if (kept?.outcome !== "applied") setFailure(`${along.name} could not be put in these rides. Try again.`);
    }
    done();
    setHomeBy(String(rideDocumentStore.getState().document.rideId), wanted.homeBy);
    if (rideDocumentStore.getState().document.intent.start !== null) void begin();
  }, [rideDocumentStore, geometryStore, leaveOpenRide, locate, recorder, begin]);

  /** "Go to a place", or to a spot on the map: the way there from the rider, planned at once. */
  const goTo = useCallback(async (place: PlaceMatch | Coordinate, said?: { readonly taste?: RoadTaste | undefined; readonly leaveAt: string | null; readonly noTolls?: true | undefined; readonly longWay?: true | undefined }, via: readonly PlaceMatch[] = []): Promise<void> => {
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
    run((current) => ("lon" in place
      ? { ...directionsCommand(current, { coordinate: place, label: "", provider: "map" }, fix), finish: placeFinishCommand(current, place).point } as RideCommand
      : directionsCommand(current, { ...place, placeId: place.id }, fix)));
    // Places said before it ("to Hawk Mountain, then Jim Thorpe") are its stops, in that order.
    for (const { coordinate, name } of via) run((current) => { const command = insertStopCommand(current, coordinate, undefined); return { ...command, stop: { ...command.stop, label: name } }; });
    // What was said with the place ("the curvy way, leaving at nine") is part of the same step.
    if (said?.taste !== undefined) {
      const { roadCharacter, surface } = ROAD_TASTES[said.taste];
      run((current) => roadCharacterCommand(current, roadCharacter));
      run((current) => surfacePreferenceCommand(current, surface));
    }
    if (said !== undefined) run((current) => departureCommand(current, departureAt(said.leaveAt)));
    if (said?.noTolls === true) run((current) => tollPolicyCommand(current, true));
    if (said?.longWay === true) run((current) => rideBudgetCommand(current, "scenic"));
    done();
    // The way to a place has its own arrival, and no loop to be back from.
    setHomeBy(String(rideDocumentStore.getState().document.rideId), null);
    void begin();
  }, [rideDocumentStore, leaveOpenRide, locate, recorder, begin]);

  /** The ride as it was before each of its stops, so taking one off gives that ride back. */
  const without = useRef(new Map<string, readonly Coordinate[]>());

  /** A spot becomes a stop of the ride as it stands, where it falls along `line`. */
  const addStop = useCallback(async (coordinate: Coordinate, line: readonly Coordinate[], label?: string): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { run, done } = recorder();
    run((current) => {
      const command = insertStopCommand(current, coordinate, routeOrderInsertionBeforeId(current.intent.stops, line, coordinate));
      without.current.set(command.stop.id, line);
      return label === undefined ? command : { ...command, stop: { ...command.stop, label } };
    });
    done();
    void begin(undefined, line);
  }, [leaveOpenRide, recorder, begin]);

  /** A road becomes part of the ride as it stands: in at one end and out at the other, where it falls along `line`. */
  const rideRoad = useCallback(async (entry: Coordinate, exit: Coordinate, name: string, line: readonly Coordinate[]): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { run, done } = recorder();
    const { stops } = rideDocumentStore.getState().document.intent;
    // Both ends go before the same stop, so nothing comes between them. Tapped twice, it is still ridden once.
    const before = routeOrderInsertionBeforeId(stops, line, entry);
    const ends: readonly (readonly [Coordinate, string])[] = stops.some((stop) => haversine(stop.coordinate, entry) < SAME_SPOT_METERS || haversine(stop.coordinate, exit) < SAME_SPOT_METERS)
      ? [] : [[entry, name], [exit, `${ROAD_END}${name}`]];
    for (const [coordinate, label] of ends) {
      run((current) => {
        const command = insertStopCommand(current, coordinate, before);
        without.current.set(command.stop.id, line);
        return { ...command, stop: { ...command.stop, label } };
      });
    }
    done();
    if (ends.length > 0) void begin(undefined, line);
  }, [leaveOpenRide, recorder, begin, rideDocumentStore]);

  /** `ride` is the ride on the screen: turned round since, the way it was before this stop is turned round with it. */
  const removeStop = useCallback(async (stopId: StopId, ride: readonly Coordinate[], more: readonly StopId[] = []): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { run, done } = recorder();
    const leaving = leavingWith(rideDocumentStore.getState().document.intent.stops, stopId);
    const held = without.current.get(leaving[0]!);
    const line = held !== undefined && runsAgainst(held, ride) ? [...held].reverse() : held;
    for (const id of leaving) run((current) => removeStopCommand(current, id));
    for (const id of more) if (rideDocumentStore.getState().document.intent.stops.some((stop) => stop.id === id)) run((current) => removeStopCommand(current, id));
    done(line !== undefined);
    // The way to this stop is part of the ride as it was before every later one.
    const at = [...without.current.keys()].indexOf(leaving[0]!);
    if (line !== undefined) [...without.current.keys()].slice(at).forEach((id) => without.current.set(id, line));
    void begin(undefined, line);
  }, [leaveOpenRide, recorder, begin, rideDocumentStore]);

  /** The same ride at another time. `sameLine`: its line is one someone made, so it stays; any other is checked for that time and still leads. */
  const leaveAt = useCallback(async (at: string | null, sameLine: boolean, line: readonly Coordinate[]): Promise<void> => {
    if (await riding()) return;
    const state = rideDocumentStore.getState();
    const before = state.document.revision;
    if (state.dispatch(departureCommand(state.document, departureAt(at))).outcome === "applied") void begin(sameLine ? before : undefined, line);
  }, [riding, rideDocumentStore, begin]);

  const restore = useCallback((back: ReplacedRide): void => {
    for (let step = 0; step < back.steps; step += 1) rideDocumentStore.getState().undo();
    setHomeBy(String(rideDocumentStore.getState().document.rideId), back.home);
    setReplaced(back.earlier ?? null);
    back.undo?.();
    void begin(back.from, back.line, back.generation);
  }, [rideDocumentStore, begin]);

  /**
   * The ride goes another way, along `line`: it was checked before it was offered, for the ride `offered`.
   * One tap goes back to exactly the ride there was, and so does a plan that cannot follow the line after all.
   */
  const goThatWay = useCallback(async (name: string, line: readonly Coordinate[], ride: readonly Coordinate[], change?: (current: RideDocument) => RideCommand): Promise<void> => {
    setFailure(null);
    const { intent: offered } = rideDocumentStore.getState().document;
    await leaveOpenRide();
    const { document: before } = rideDocumentStore.getState();
    // Changed while the tap was being handled: what was checked is not about this ride any more.
    if (before.intent !== offered) return;
    const generation = planningSessionStore.getState().snapshot.committedBundle?.planningGeneration;
    // A loop with no stops reads the same both ways: then only its line changes, and there is no step to undo.
    const steps = change !== undefined && rideDocumentStore.getState().dispatch(change(before)).outcome === "applied" ? 1 : 0;
    const { revision } = rideDocumentStore.getState().document;
    const back: ReplacedRide = { name, steps, revision, from: before.revision, home: homeByOf(String(before.rideId)), line: ride, ...(generation === undefined ? {} : { generation }) };
    setReplaced(back);
    const alongIt = (): RouteCandidateId | null => {
      const { snapshot, geometry } = planningSessionStore.getState();
      return snapshot.committedBundle?.candidates.find(({ geometryRef }) => { const drawn = geometry[geometryRef]; return drawn?.kind === "line" && goesAlong(drawn.coordinates, line); })?.id ?? null;
    };
    const planned = begin(undefined, line);
    const mine = planningSessionStore.getState().snapshot.identity.planningGeneration;
    // The rider took this ride: it leads the moment it is there, over one they had picked before and over whatever else is still on its way.
    let led = false;
    const lead = (): void => {
      const { snapshot, selectRoute } = planningSessionStore.getState();
      if (led || snapshot.identity.planningGeneration !== mine) return;
      const id = alongIt();
      if (id === null) return;
      led = true;
      selectRoute(id);
    };
    const stop = planningSessionStore.subscribe(lead);
    await planned.finally(stop);
    lead();
    const { snapshot } = planningSessionStore.getState();
    // The rider went on to something else, or stopped it: theirs to decide.
    if (snapshot.identity.planningGeneration !== mine || snapshot.phase === "cancelled" || rideDocumentStore.getState().document.revision !== revision) return;
    // Nor is a ride that was started since taken from under the rider.
    if (alongIt() !== null || await riding() || rideDocumentStore.getState().document.revision !== revision) return;
    restore(back);
    setFailure(NOT_THAT_WAY);
  }, [leaveOpenRide, riding, rideDocumentStore, planningSessionStore, begin, restore]);

  /** The same loop the other way round. `ride` is the ride as it is. */
  const turnRound = useCallback((line: readonly Coordinate[], ride: readonly Coordinate[]): Promise<void> =>
    goThatWay("the other way round", line, ride, (current) => ({ ...reverseRideCommand(current), label: "Ride it the other way" })), [goThatWay]);

  /** The same loop with another way home. */
  const takeHome = useCallback((line: readonly Coordinate[], ride: readonly Coordinate[]): Promise<void> => goThatWay("the earlier way home", line, ride), [goThatWay]);

  /** The same ride, asked again now that a road is ruled out. `undo` takes that back with it. */
  const rideWithout = useCallback(async (offRoad: string, ride: readonly Coordinate[], undo: () => void): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { rideId, revision, intent } = rideDocumentStore.getState().document;
    const generation = planningSessionStore.getState().snapshot.committedBundle?.planningGeneration;
    setReplaced((last) => {
      const now = last?.revision === revision ? last : undefined;
      // Ruled out while the rides without the one before are still on their way: they are taken back together.
      if (generation === undefined && now?.offRoad !== undefined) return { ...now, offRoad: `${now.offRoad} and ${offRoad}`, undo: () => { undo(); now.undo?.(); } };
      return { name: "your ride", offRoad, undo, steps: 0, revision, from: revision, home: homeByOf(String(rideId)), line: ride, earlier: now, ...(generation === undefined ? {} : { generation }) };
    });
    plannerUiStore.getState().setCameraUserOwned(false);
    void planningSessionStore.getState().begin({ rideId, rideRevision: revision, intent, sameLoops: true });
  }, [leaveOpenRide, rideDocumentStore, planningSessionStore, plannerUiStore]);

  /** The same trip, with toll roads or without them. */
  const avoidTolls = useCallback(async (avoid: boolean): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { run, done } = recorder();
    run((current) => tollPolicyCommand(current, avoid));
    done(true);
    void begin();
  }, [leaveOpenRide, recorder, begin]);

  /** The same trip, given the time its good roads need, or held to the usual limit again. */
  const takeLonger = useCallback(async (longer: boolean): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { run, done } = recorder();
    run((current) => rideBudgetCommand(current, longer ? "scenic" : "balanced"));
    done(true);
    void begin();
  }, [leaveOpenRide, recorder, begin]);

  /** The same trip on another kind of road ("make it twistier"), with its places as they are. */
  const changeRoads = useCallback(async (taste: RoadTaste, noTolls: boolean): Promise<void> => {
    setFailure(null);
    await leaveOpenRide();
    const { run, done } = recorder();
    run((current) => roadCharacterCommand(current, ROAD_TASTES[taste].roadCharacter));
    run((current) => surfacePreferenceCommand(current, ROAD_TASTES[taste].surface));
    if (noTolls) run((current) => tollPolicyCommand(current, true));
    done(true);
    void begin();
  }, [leaveOpenRide, recorder, begin]);

  const goBack = useCallback((): void => {
    if (replaced === null) return;
    setFailure(null);
    restore(replaced);
  }, [replaced, restore]);

  /** The rider does not want the ride before this one: the way back to it goes. */
  const dropBack = useCallback((): void => setReplaced(null), []);

  /** Where the rider is, when that is far from where last time's loops start. */
  const movedTo = useCallback(async (): Promise<Fix | null> => {
    const { document: current } = rideDocumentStore.getState();
    const start = current.intent.start?.coordinate;
    if (start === undefined || !mayHaveMoved(current)) return null;
    const fix = await quietFix();
    return fix?.status === "located" && haversine(fix.coordinate, start) > MOVED_METERS ? fix : null;
  }, [quietFix, rideDocumentStore]);

  // Opening on rides: once the phone knows where it is (it never asks for
  // location by itself), the first set is planned without a tap.
  // Each of these is once per ride: the ride from last time arrives after this screen does.
  const { rideId } = document;
  const opened = useRef<string | null>(null);
  const ready = idle && document.intent.start !== null && isBlank(document);
  // Before the paint, so the button that asks for rides never shows in between.
  useLayoutEffect(() => {
    if (!ready || opened.current === rideId) return;
    opened.current = rideId;
    setAsking(true);
    const patience = new Promise<null>((resolve) => { setTimeout(() => resolve(null), MOVED_WAIT_MS); });
    void Promise.race([movedTo(), patience])
      .then((fix) => ask(askAgain(rideDocumentStore.getState().document), "any", fix ?? undefined))
      .finally(() => setAsking(false));
  }, [ready, rideId, ask, movedTo, rideDocumentStore]);

  // Last time's loops are shown at once. A rider who has gone somewhere else since gets new ones
  // from there, unless they have already done something with these or are riding one.
  const checked = useRef<string | null>(null);
  useEffect(() => {
    if (!settled || checked.current === rideId) return;
    checked.current = rideId;
    if (opened.current === rideId) return;
    const { document: before } = rideDocumentStore.getState();
    void movedTo().then(async (fix) => {
      if (fix === null || await riding()) return;
      const { document: current } = rideDocumentStore.getState();
      if (current.rideId === before.rideId && current.revision === before.revision) await ask(askAgain(current), "any", fix);
    });
  }, [settled, rideId, movedTo, riding, ask, rideDocumentStore]);

  /** The X on a ride: back to the plain map. One tap on "Go back to …" undoes it. */
  const close = useCallback(async (name: string): Promise<void> => {
    setFailure(null);
    // An answer still on its way must not bring back a ride the rider closed.
    planningSessionStore.getState().cancel();
    await leaveOpenRide();
    opened.current = rideDocumentStore.getState().document.rideId;
    const { document: before } = rideDocumentStore.getState();
    const home = homeByOf(String(before.rideId));
    const steps = clearToBlank(rideDocumentStore);
    setHomeBy(String(rideDocumentStore.getState().document.rideId), null);
    plannerUiStore.getState().setCameraUserOwned(false);
    setReplaced(name === "" || steps === 0 ? null : { name, steps, revision: rideDocumentStore.getState().document.revision, from: before.revision, home });
  }, [leaveOpenRide, planningSessionStore, plannerUiStore, rideDocumentStore]);

  // A plain ride from more than a day ago makes room for today's: rides from where the
  // rider is, or the plain map when the phone cannot say. "Go back to …" still has it.
  useLayoutEffect(() => {
    if (!settled || !leftBehind || checked.current === rideId || !isPlainRide(document)) return;
    checked.current = rideId;
    opened.current = rideId;
    setAsking(true);
    void (async () => {
      const { revision } = rideDocumentStore.getState().document;
      if (await riding()) return;
      const fix = await Promise.race([quietFix(), new Promise<null>((resolve) => { setTimeout(() => resolve(null), MOVED_WAIT_MS); })]);
      const { document: old } = rideDocumentStore.getState();
      if (old.rideId !== rideId || old.revision !== revision) return;
      if (fix?.status === "located") await ask(askAgain(old), "any", fix);
      else if (isOwn(old)) await close("your last ride");
    })().finally(() => setAsking(false));
  }, [settled, leftBehind, rideId, document, riding, quietFix, ask, close, rideDocumentStore]);

  const otherWay = useCallback((): void => {
    const { document: current } = rideDocumentStore.getState();
    void ask(askOf(current), NEXT_WAY[current.intent.loopHeading ?? "any"]);
  }, [ask, rideDocumentStore]);

  return { ask, goTo, addStop, rideRoad, removeStop, changeRoads, leaveAt, turnRound, takeHome, avoidTolls, takeLonger, goBack, dropBack, close, rideWithout, ...(replaced?.revision === document.revision ? { replaced: replaced.name, offRoad: replaced.offRoad ?? null } : { replaced: null, offRoad: null }), otherWay, locating, asking, failure, tooFar: far !== null && far === keptIn(document.intent)?.id };
}

export function askLabel(ask: RideAsk, nowMs: number): string {
  const hours = ask.minutes / 60;
  const length = ask.homeBy !== null ? `By ${clockWords(ask.homeBy.at)}` : `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h`;
  // The day, or the time to be back, matters more than the kind of road, and a phone has no room for both.
  if (ask.leaveAt === null && ask.homeBy !== null) return length;
  return ask.leaveAt === null ? `${length} · ${ROAD_TASTES[ask.taste].label}` : `${leaveWords(ask.leaveAt, nowMs)} · ${length.replace(/^By/, "by")}`;
}
