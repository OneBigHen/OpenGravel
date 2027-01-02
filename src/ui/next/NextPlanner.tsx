"use client";

/**
 * The redesigned planner home: it opens with rides, not with a
 * form. One question at the top, one sheet over the map, one Start.
 *
 * It is a second face on the same ride: the ride document, the planning session,
 * the map and the Start handoff are the ones today's planner uses, so a rider can
 * move between the two on the same ride. This file only composes them.
 */

import dynamic from "next/dynamic";
import { canTurnRound } from "@/application/planner/other-way";
import { onDemand } from "@/ui/on-demand";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { drawnRoutesKey, sceneExtent, type MapExtent } from "@/application/map/build-map-scene";
import type { MapIntent, MapObjectRef, MapPointAction } from "@/application/map/types";
import { rideRoadViaPoints } from "@/application/map-layers";
import { sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import { selectedOfflineRoute } from "@/application/offline/selected-offline-route";
import { fitWords, homeByOf, homeFit, isOver, ONE_STOP_MINUTES, setHomeBy, stoppedMinutes, subscribeHomeBy } from "@/application/planner/home-by";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { lingerSeconds } from "@/application/planner/arrive-by";
import { clockWords, dayWords, endWords, leavesLater, leaveWords } from "@/application/planner/leave-time";
import { formatDuration, METERS_PER_MILE } from "@/application/planner/measurements";
import { MAX_ROUTE_CARDS, isPlanningInFlight } from "@/application/planner/planner-view-model";
import { fullName, minutesAfterDark, rideOrder, rideSetWords, tasteOf, viaWords } from "@/application/planner/ride-set";
import { isStopKind, type SaidStop } from "@/application/planner/say-ride";
import { waypointsFromIntent } from "@/application/library/library-service";
import { longestUnpaved, onLine, stretchExtent, type Stretch } from "@/application/planner/stretch-extent";
import { milesWords } from "@/application/planner/surface-facts";
import { chainage, pointAlong } from "@/application/ride-session/rejoin-splice";
import { distanceToRideStartMeters, needsApproach, settleAutoStart, startingFor, startingLine, toStartLine } from "@/application/ride-session/approach-request";
import { heldOff, lineOfRoad, NO_NAME, roadAt, type RideRoad } from "@/application/roads/marked-roads";
import { ANOTHER_RIDE_OPEN, buildRideHandoff } from "@/application/ride-session/ride-focus-handoff";
import { isExactLineCandidate, isSavedLineCandidate } from "@/application/explore/ride-this";
import { buildSketchCorridor } from "@/application/planner/sketch-corridor";
import type { RideId } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import { shareSourceFromRide } from "@/domain/sharing/from-ride";
import type { RouteCandidateId } from "@/domain/route/ids";
import { LayeredMap } from "@/ui/layers/LayeredMap";
import { ConditionsPill } from "@/ui/place/ConditionsPill";
import { KeepChip, KeptEnds, keptWarning } from "@/ui/next/KeepStretch";
import { useKeepStretch, type MovingEnds } from "@/ui/next/useKeepStretch";
import { shutOnArrival } from "@/ui/next/shut-on-arrival";
import { LongerLine } from "@/ui/next/LongerLine";
import { TollLine } from "@/ui/next/TollLine";
import { WhereTo } from "@/ui/next/WhereTo";
import { stopAskedFor, stopAskDone } from "@/ui/next/add-stop";
import { AskPanel, type RideAsk } from "@/ui/next/AskPanel";
import { RoadGate } from "@/ui/next/RoadGate";
import { useRoadGate, type GateAnswer } from "@/ui/next/useRoadGate";
import { Icon } from "@/ui/next/icons";
import { askedFact, bestOf, RideCard, rideLetter, surfaceLine } from "@/ui/next/RideCard";
import { clockLength } from "@/ui/next/ride-numbers";
import { noGravel, useMoreGravel } from "@/ui/next/useMoreGravel";
import { useBackCloses } from "@/ui/hooks/use-back-closes";
import { isPreparedCandidate } from "@/application/planner/prepared-line";
import { keepName, keptName } from "@/ui/next/kept-name";
import { aboveSheet } from "@/ui/next/useDrawFromHome";
import type { BackBy } from "@/ui/next/useFreshHome";
import { askAgain, askLabel, askOf, firstAsk, isBlank, isOwn, roadEnds, useRideAsk } from "@/ui/next/useRideAsk";
import { aroundExtent, OPENING_EXTENT, useOpeningRides } from "@/ui/next/useOpeningRides";
import { neverWarning, type SavedRoadsAsk } from "@/ui/next/RoadMarks";
import { PassingNote } from "@/ui/next/PassingNote";
import { useDestinationLink, useIncomingDestination } from "@/ui/next/useDestinationLink";
import { StartButton } from "@/ui/next/StartButton";
import { capital, useRoadMarks } from "@/ui/next/useRoadMarks";
import { isMapTap, useRideSheet, type SheetLevel } from "@/ui/next/useRideSheet";
import { RideOpening } from "@/ui/ride/RideOpening";
import {
  usePlanCommand, usePlannerActiveRoute, usePlannerAnswerLifecycle, usePlannerGeometryCache, usePlannerPlaces,
  usePlannerScene, usePlannerStartRide, usePlannerViewModel, usePlannerVisibleSession,
} from "@/ui/planner/controllers";
import { useMinuteClock } from "@/ui/planner/hooks/usePlannerDaylight";
import { locateExtent } from "@/ui/planner/usePlannerPlaces";
import { MapFailure } from "@/ui/next/MapFailure";
import type { PlannerWorkspaceProps } from "@/ui/planner/PlannerWorkspace";
import { useOneTapSave } from "@/ui/planner/useOneTapSave";
import { KeepForNoSignal } from "@/ui/offline/KeepForNoSignal";
import { useRidePacks } from "@/ui/offline/ride-packs-context";
import { hasSidePanel, useSidePanel } from "@/ui/planner/usePhonePlanner";
import { useLongAway } from "@/ui/stores/last-open";
import { plannerUiStore } from "@/ui/stores/planner-ui-store";

const NearbyRides = dynamic(onDemand(() => import("@/ui/next/NearbyRides").then((mod) => mod.NearbyRides), null));
const RideDetails = dynamic(onDemand(() => import("@/ui/next/RideDetails").then((mod) => mod.RideDetails), "The details need a signal."), { loading: () => <p role="status">Opening the details…</p> });

const RideProfile = dynamic(onDemand(() => import("@/ui/next/RideProfile").then((mod) => mod.RideProfile), null));
const SharePanel = dynamic(onDemand(() => import("@/ui/next/SharePanel").then((mod) => mod.SharePanel), "Sharing needs a signal."));
const SendToPhone = dynamic(onDemand(() => import("@/ui/sharing/SendToPhone").then((mod) => mod.SendToPhone), "Sending to your phone needs a signal."));

const subscribeNothing = (): (() => void) => () => undefined;
/** The weather, the search and the way back to the rider stand in a row on top of the sheet, open or not: the rides end above it. */
const ABOVE_SHEET_PX = 80;
const NO_LINE: readonly Coordinate[] = [];
const NO_SKETCH = { onDone: (): void => undefined };
/** What a finger held on the map offers; a ride on the map can take the spot in as a stop. */
const HOLD_ROWS = { finish: "Ride here", loop: "Loops from here" } as const;
const HOLD_ROWS_ON_A_RIDE = { finish: "Ride here", stop: "Add as a stop", loop: "Loops from here" } as const;
/** A finger covers this much of the screen; zoomed far out or in, it still means a road and not a county. */
const [FINGER_PX, HELD_LEAST_METERS, HELD_MOST_METERS] = [24, 60, 800];
/** "8.4", "48": a ride's whole length. */
const tripMiles = (meters: number): string => { const miles = meters / METERS_PER_MILE; return miles >= 10 ? String(Math.round(miles)) : miles.toFixed(1); };
/** A shorter stretch off the pavement is not worth a tag on the map. */
const NOTED_METERS = 500;
const AT_REST = { refineEditing: false, activeTool: "pan", placementTool: "idle" } as const;

type NextPlannerProps = PlannerWorkspaceProps & Required<Pick<PlannerWorkspaceProps, "rideDocumentStore" | "planningSessionStore">> & {
  /** Opens today's planner on this same ride. */
  readonly onEdit: () => void;
  /** Opens it with the pen armed: a new drawing, or more of this one. */
  /** `view` is the ground on screen, when the rider moved the map there themselves. */
  readonly onDraw: (kind: "new" | "extend", view?: MapExtent) => void;
};

function SaveButton({ onError, name, onKeep, onSaved, ...input }: Omit<Parameters<typeof useOneTapSave>[0], "automaticName"> & {
  readonly name: string;
  readonly onError: (error: string | null) => void;
  readonly onKeep: () => void;
  /** The library ride this one is kept as, or `null` until it is. */
  readonly onSaved: (rideId: string | null) => void;
}) {
  const saving = useOneTapSave({ ...input, automaticName: name });
  useEffect(() => { onError(saving.error ?? null); return () => onError(null); }, [saving.error, onError]);
  const saved = saving.state === "saved";
  const { savedRideId } = saving;
  useEffect(() => { onSaved(savedRideId); return () => onSaved(null); }, [savedRideId, onSaved]);
  return (
    <button type="button" className="og-next__square" data-testid="next-save" aria-pressed={saved} disabled={!saving.canSave && !saved}
      aria-label={saved ? "Saved to your library" : saving.error ?? "Save this ride"} onClick={() => { if (!saved) { onKeep(); void saving.save(); } }}>
      <Icon name="save" />
    </button>
  );
}

export function NextPlanner({
  rideDocumentStore, planningSessionStore, mapHostFactory, basemap = "empty", libraryService, assetBasePath, geometryStore,
  rideActions, places, shareService, preparationProviders, bikes = [], onEdit, onDraw,
}: NextPlannerProps) {
  const router = useRouter();
  const document = useStore(rideDocumentStore, (state) => state.document);
  const restoreStatus = useStore(rideDocumentStore, (state) => state.restoreStatus);
  const trouble = useStore(rideDocumentStore, (state) => state.conflict !== null || state.saveStatus.state === "failed" || state.saveStatus.state === "quota");
  const snapshot = useStore(planningSessionStore, (state) => state.snapshot);
  const geometry = useStore(planningSessionStore, (state) => state.geometry);
  const cameraUserOwned = useStore(plannerUiStore, (state) => state.cameraUserOwned);
  const seen = useRef<MapExtent | null>(null);
  const insets = useStore(plannerUiStore, (state) => state.insets);
  const mapLoad = useStore(plannerUiStore, (state) => state.mapLoadStatus);
  const mapRetryToken = useStore(plannerUiStore, (state) => state.mapRetryToken);
  const { placeNameFor, riderPosition, locateMe, locateStart, quietFix, opening, composerSearch } = usePlannerPlaces({ document, rideDocumentStore, plannerUiStore, places });
  const { session, showingSketchPreview } = usePlannerVisibleSession({ document, snapshot, plannerUiStore });
  const { readGeometry, sketchStrokeGeometry } = usePlannerGeometryCache({ document, geometryStore, sessionGeometry: geometry });
  const { activeRoute, selectedCandidate } = usePlannerActiveRoute({ session, geometry });
  // A drawn ride has no authored ends: its line supplies them.
  const sketchDerivedEndpoints = useMemo(() => (document.intent.sketch === null || sketchStrokeGeometry.length === 0 ? null : buildSketchCorridor(sketchStrokeGeometry).derivedEndpoints), [document.intent.sketch, sketchStrokeGeometry]);
  // The rides on the cards, in the order they stand.
  const [order, setOrder] = useState<readonly RouteCandidateId[]>([]);
  const { viewModel } = usePlannerViewModel({ heldRouteIds: order, document, session, sketchDerivedEndpoints, placeNameFor, routeLine: activeRoute, bikes });
  const { markRevisionAttempted } = usePlannerAnswerLifecycle({
    document, session: snapshot, geometry, routeCardCount: viewModel.routeCards.length,
    restored: restoreStatus.state === "restored", planningSessionStore, plannerUiStore,
  });
  const restoring = restoreStatus.state === "loading";
  const longAway = useLongAway();
  const readRides = useMemo(() => { const read = libraryService?.listExploreRides; return read === undefined ? undefined : read.bind(libraryService); }, [libraryService]);
  const plan = usePlanCommand({ document, markRevisionAttempted, planningSessionStore, restoreSettled: !restoring, sketchDerivedEndpoints });
  const scene = usePlannerScene({ document, session, uiState: { selectedObject: null }, preview: null, readGeometry, riderPosition }, AT_REST);

  const planning = isPlanningInFlight(session.phase);
  const bundle = session.committedBundle ?? session.lastGoodBundle;
  const loop = document.intent.shape === "loop";
  // Rides that answer an older question are not shown as the answer to this one.
  // Nor is the ride being opened, until its own name and places are here too.
  const stale = bundle !== null && (restoring || bundle.rideRevision !== document.revision || bundle.rideId !== document.rideId);
  const nextOrder = bundle === null || stale ? [] : rideOrder({
    before: order, offered: bundle.candidates.map((candidate) => candidate.id), chosen: session.selectedRouteId,
    picked: bundle.selectionSource === "rider", most: MAX_ROUTE_CARDS,
  });
  if (nextOrder.join() !== order.join()) setOrder(nextOrder);
  const rides = useMemo(() => {
    if (bundle === null || stale) return [];
    return order.flatMap((id) => {
      const candidate = bundle.candidates.find((entry) => entry.id === id);
      if (candidate === undefined) return [];
      const card = viewModel.routeCards.find((entry) => entry.routeId === candidate.id);
      const payload = geometry[candidate.geometryRef];
      return card === undefined ? [] : [{ card, line: payload?.kind === "line" ? payload.coordinates : NO_LINE, instructions: candidate.instructions }];
    });
  }, [bundle, stale, order, viewModel.routeCards, geometry]);
  const farEnds = useMemo(() => roadEnds(document.intent.stops), [document.intent.stops]);
  const words = useMemo(() => {
    const { stops } = document.intent;
    const said = rideSetWords(rides, loop, document.title, stops[stops.findIndex((stop) => farEnds.has(stop.id)) - 1]?.label ?? null, loop ? null : document.intent.finish?.label ?? null);
    // The ride kept from last time stands alone, and goes on being called what it was.
    const was = document.title === null && said.length === 1 && isPreparedCandidate(selectedCandidate ?? undefined) ? keptName(String(selectedCandidate!.geometryRef)) : null;
    return was === null ? said : said.map((ride) => (ride.via === null ? { ...ride, name: was } : { ...ride, via: was }));
  }, [rides, loop, document.title, document.intent, farEnds, selectedCandidate]);
  const chosen = Math.max(0, rides.findIndex((ride) => ride.card.routeId === session.selectedRouteId));
  const ride = rides[chosen];
  const calledNow = document.title === null ? words[chosen]?.via ?? words[chosen]?.name ?? null : null;
  useEffect(() => {
    if (calledNow !== null && selectedCandidate != null && !isPreparedCandidate(selectedCandidate)) keepName(String(selectedCandidate.geometryRef), calledNow);
  }, [calledNow, selectedCandidate]);
  const taste = tasteOf(document.intent);
  const facts = useMemo(() => rides.map(({ card }) => askedFact(card, taste, loop)), [rides, taste, loop]);
  const best = bestOf(facts);
  const alike = facts.length > 1 && facts.every(({ value, amount }) => value === null && amount === 0);
  // While more may come the first ride is already A, so it never changes its look when they do.
  const lettered = rides.length > 1 || planning;
  const none = useMemo(() => (planning ? null : noGravel(rides.map(({ card }) => card), taste, loop)), [planning, rides, taste, loop]);
  const { rideId } = document;
  // The one road this ride is for: marked on a loop, and held by every ride after it.
  const { kept, verdicts, suggested, moving, unsaved: endsUnsaved, drawn: keptScene, keep, letGo, adjust, move, done: keepEnds, stop: stopMoving } = useKeepStretch({
    document, rides, chosen, taste, offers: loop && document.title === null && document.intent.sketch === null && !planning && !isExactLineCandidate(selectedCandidate ?? undefined),
    geometryStore, readGeometry, rideDocumentStore, planningSessionStore, markRevisionAttempted,
  });
  /** The ends have been open: when they close, the keyboard goes back to the chip. */
  const [endsClosed, setEndsClosed] = useState(false);
  const allKeep = verdicts.every(({ verdict }) => verdict === "kept");
  const noted = useSyncExternalStore(subscribeHomeBy, () => homeByOf(String(rideId)), () => null);
  // Never offered in place of a ride with the rider's own places in it.
  const more = useMoreGravel(document, none !== null && !isOwn(document) && noted === null);

  const inProgress = rideActions?.inProgress;
  const riding = useCallback(async (): Promise<boolean> => (await inProgress?.(String(rideDocumentStore.getState().document.rideId))) === true, [inProgress, rideDocumentStore]);
  const [incoming, setIncoming] = useIncomingDestination();
  const { ask, goTo, addStop, rideRoad, removeStop, changeRoads, leaveAt, turnRound, takeHome, avoidTolls, takeLonger, goBack, dropBack, close, replaced, offRoad, rideWithout, otherWay, locating, asking: setting, failure, tooFar } = useRideAsk({
    document, rideDocumentStore, planningSessionStore, geometryStore, plannerUiStore, locateStart, quietFix, markRevisionAttempted, riding, settled: !restoring, leftBehind: incoming === null && longAway && restoreStatus.state === "restored" && restoreStatus.asked !== true,
    // A ride brought back from last time is planned as it was, not asked for again.
    idle: incoming === null && !restoring && bundle === null && !planning && session.error === null && !(restoreStatus.state === "restored" && viewModel.canPlan),
  });

  // "Home after dark" is arithmetic, so every card can say it before any forecast lands.
  const minute = useMinuteClock(rides.length > 0 || document.intent.departure.kind === "future");
  const start = document.intent.start?.coordinate ?? sketchDerivedEndpoints?.start ?? null;
  const later = minute === null ? null : leavesLater(document.intent.departure, Date.parse(minute));
  const leaving = later ?? minute;
  const sunset = useMemo(() => (leaving === null || start === null ? null : sunsetOnDepartureDay(start, leaving)?.sunset ?? null), [leaving, start]);
  // Once the time to leave has gone by the ride leaves now, and is checked for now.
  const missed = document.intent.departure.kind === "future" && minute !== null && later === null;
  const exactLine = isExactLineCandidate(selectedCandidate ?? undefined);
  const chosenLine = ride?.line ?? NO_LINE;
  const chosenMeters = ride?.card.distanceMeters;
  useEffect(() => { if (missed && !restoring) void leaveAt(null, exactLine, chosenLine); }, [missed, restoring, exactLine, leaveAt, chosenLine]);
  // A ride that starts far away has its own clock, from its start.
  const leavesNow = document.intent.departure.kind === "now";
  const toStart = useMemo(() => (leavesNow ? toStartLine(String(rideId)) : null), [leavesNow, rideId]);
  // Back by a time: what is left over on each ride, from its own seconds and the clock. Nothing is planned again for it.
  // A ride whose start is far away has no known time home, so it never says it fits.
  // Leaving now counts from the end of this minute, so the clock never gives a rider time they do not have.
  const leavesMs = leaving === null ? null : Date.parse(leaving) + (later === null ? 60_000 : 0);
  const due = loop && leavesMs !== null && noted !== null && !isOver(noted, leavesMs) ? noted : null;
  const farStart = toStart !== null || (leavesNow && start !== null && riderPosition !== null && needsApproach(distanceToRideStartMeters(riderPosition.coordinate, start)));
  const home = farStart ? null : due;
  const standing = useMemo(() => lingerSeconds(document.intent.stops), [document.intent.stops]);
  const fitOf = (seconds: number | undefined) => (home === null || leavesMs === null ? null : homeFit(home, leavesMs, seconds, standing));
  /** The same said of a ride that is only offered. */
  const backBy: BackBy = (seconds) => {
    const back = fitOf(seconds);
    return back === null || home === null || back.verdict === "fits" ? null : { late: back.verdict === "late", words: fitWords(back, home) };
  };
  const stopped = home === null ? 0 : stoppedMinutes(home, standing);
  const fits = rides.map(({ card }) => fitOf(card.durationSeconds));
  const fit = fits[chosen] ?? null;
  const sunsetFor = useCallback((leaveAt: string | null): string | null => (start === null ? null : sunsetOnDepartureDay(start, leaveAt ?? new Date().toISOString())?.sunset ?? null), [start]);
  const [goingTo, setGoingTo] = useState<PlaceMatch | null>(null);
  const linked = useDestinationLink({
    incoming, setIncoming, settled: !restoring, riding,
    restoring: () => rideDocumentStore.getState().restoreStatus.state === "loading",
    hasPlan: () => { const now = rideDocumentStore.getState().document; return !isBlank(now) || now.title !== null; },
    go: async ({ coordinate, name }) => {
      const place = { id: `link:${coordinate.lat},${coordinate.lon}`, label: name, name, context: "", coordinate, provider: "map" as const };
      setLevel("low");
      setGoingTo(place);
      await goTo(place);
    },
  });
  const shut = loop ? null : shutOnArrival(goingTo, document.intent.finish?.coordinate ?? null, leavesMs, ride?.card.durationSeconds === undefined ? undefined : ride.card.durationSeconds + standing);
  const warningFor = (seconds: number | undefined): string | null => {
    const late = leaving === null ? null : minutesAfterDark(sunset, Date.parse(leaving), seconds);
    const end = loop ? "Home" : "There";
    // How late is not known when getting to the start comes first, only that it is.
    if (toStart !== null) return late === null ? toStart : `${toStart} · ${end} after dark`;
    // Hours past sunset says nothing to a rider who leaves in the dark.
    if (late !== null && seconds !== undefined && late * 60 >= seconds) return "Dark all the way";
    return late === null ? null : `${end} ${formatDuration(late * 60)} after sunset`;
  };

  const select = useCallback((id: RouteCandidateId): void => planningSessionStore.getState().selectRoute(id), [planningSessionStore]);

  // --- the sheet and the map share one screen -------------------------------
  const onRest = useCallback((covered: number, at: SheetLevel, element: HTMLElement): void => {
    const wide = hasSidePanel();
    const box = element.getBoundingClientRect();
    element.parentElement?.style.setProperty("--og-next-covered", wide ? "44px" : `${covered}px`);
    if (at === "full" && !wide) return;
    plannerUiStore.getState().setInsets(wide
      // A phone on its side has pills along the top and the weather at the bottom: the ride is drawn between them, whole.
      ? { ...(window.innerHeight <= 500 ? { top: 68, bottom: 100 } : { top: 32, bottom: 40 }), right: 72, left: Math.round(box.right + 28) }
      : { top: at === "mid" ? 28 : 76, right: 30, bottom: Math.round(Math.min(covered + ABOVE_SHEET_PX, window.innerHeight - 140)), left: 30 });
  }, []);
  const { sheetRef, headRef, bodyRef, level, setLevel, step, onPointerDown, justDragged } = useRideSheet(onRest);
  const wide = useSidePanel();
  const open = (level !== "low" || wide) && ride !== undefined;

  // Reading about a ride, or saving it, is choosing it: the search still running
  // may add rides beside it, but no longer puts another one in its place.
  const readingId = level !== "low" ? ride?.card.routeId ?? null : null;
  const held = session.selectionSource === "rider";
  useEffect(() => { if (readingId !== null && !held) select(readingId); }, [readingId, held, select]);

  // So is putting a finger on the rides or moving the map to look at one: what is being
  // looked at, or pressed, is not swapped for a late answer.
  const shownId = ride?.card.routeId ?? null;
  const keepShown = useRef<() => void>(() => undefined);
  useEffect(() => { keepShown.current = () => { if (planning && !held && shownId !== null) select(shownId); }; }, [planning, held, shownId, select]);

  /** No ride on the screen: not planned yet, or closed with its X. */
  const bare = start === null && !restoring && isBlank(document);
  /** A road to ride and no ride yet: one opened from the rider's own best miles, or from a friend's link. */
  const road = !restoring && rides.length === 0 && isBlank(document) && kept !== null ? kept : null;
  const noRide = bare && road === null;
  // Low: the set the cards show. Pulled up: only the one being read about.
  const only = level !== "low" && ride !== undefined ? ride.card.routeId : null;
  // Where the chosen ride's gravel is, said on the line itself.
  const note = useMemo(() => {
    const stretch = ride === undefined ? null : longestUnpaved(ride.card.surfaceRuns, ride.card.distanceMeters);
    // A kept road has its own mark there, and is mostly the same road.
    if (kept !== null || ride === undefined || stretch === null || ride.line.length < 2 || stretch.toMeters - stretch.fromMeters < NOTED_METERS) return undefined;
    const chain = chainage(ride.line);
    return { text: `${milesWords(stretch.toMeters - stretch.fromMeters)} mi unpaved`, at: pointAlong(ride.line, chain, ((stretch.fromMeters + stretch.toMeters) / 2) * onLine(chain.at(-1) ?? 0, ride.card.distanceMeters)).coordinate };
  }, [ride, kept]);
  const drawn = useMemo(() => ({
    ...scene, quietChoices: true, roadSpans: noRide ? [] : [...scene.roadSpans.filter(({ id }) => id !== keptScene?.id), ...(keptScene === null ? [] : [keptScene])], points: scene.points.filter((point) => !farEnds.has(point.id)),
    routes: (bare ? [] : scene.routes).filter((route) => (only === null ? order.length === 0 || (order as readonly string[]).includes(route.id) : route.id === only))
      // Each line wears its own letter and time, the same ones its choice below shows.
      .map((route) => {
        const at = rides.findIndex((entry) => entry.card.routeId === route.id);
        const seconds = rides[at]?.card.durationSeconds;
        const time = seconds === undefined ? null : clockLength(seconds);
        const meters = rides[at]?.card.distanceMeters;
        const text = time === null ? "" : `${rideLetter(at)}  ${time.value} ${time.unit}${meters === undefined ? "" : `\n${tripMiles(meters)} mi`}`;
        // A ride on its own has nothing to keep clear of: its name stands halfway round.
        const spot = route.label?.at ?? (route.geometry.length < 2 ? undefined : route.geometry[Math.floor(route.geometry.length / 2)]);
        return { ...route, label: !lettered || spot === undefined || time === null ? undefined : { text, at: spot }, ...(note === undefined || route.id !== shownId ? {} : { note }) };
      }),
  }), [scene, bare, noRide, only, order, rides, farEnds, note, shownId, lettered, keptScene]);
  // Nothing of the rider's own yet: the region's best rides stand on the map, each one a tap from its page.
  const here = riderPosition?.coordinate ?? null;
  const catalogue = useOpeningRides(noRide && order.length === 0, here);
  const drawnKey = useMemo(() => drawnRoutesKey(drawn), [drawn]);
  // A start with nothing else yet is shown with the country a ride from it covers: not its street, only to be thrown away when the rides land.
  const alone = drawnKey === null && drawn.points.length < 2;
  const roadLine = road === null ? undefined : keptScene?.geometry;
  const fitExtent = useMemo(() => {
    const around = roadLine === undefined || roadLine.length < 2 ? null : stretchExtent(roadLine, 0, Infinity);
    if (around !== null) return around;
    const middle = alone ? start ?? here : null;
    return middle !== null ? aroundExtent(middle) : alone ? OPENING_EXTENT : sceneExtent(drawn);
  }, [drawn, alone, start, here, roadLine]);
  // One stretch of the ride, asked for in its details; the button that shows all the rides ends it.
  const [look, setLook] = useState<{ readonly routeId: string; readonly extent: MapExtent; readonly token: number } | null>(null);
  const findRef = useRef<HTMLButtonElement | null>(null);
  const looking = look !== null && look.routeId === shownId ? look : null;
  // "Show where I am" (#513): the fix that lands after the press frames the rider, even
  // after the map was moved. It gives way to the rides as soon as they change.
  const [aim, setAim] = useState<{ readonly token: number; readonly before: typeof riderPosition; readonly drawn: string | null } | null>(null);
  const aimed = aim !== null && looking === null && riderPosition !== null && riderPosition !== aim.before && aim.drawn === drawnKey
    ? { token: aim.token, extent: locateExtent(riderPosition.coordinate) } : null;
  // Why the press found no one: shown until the next press or a tap on it.
  const [locateSeen, setLocateSeen] = useState(0);
  const locateNote = aim !== null && locateMe?.failure != null && locateSeen !== aim.token ? locateMe.failure : null;
  const showStretch = useCallback(({ fromMeters, toMeters }: Stretch): void => {
    const extent = shownId === null ? null : stretchExtent(chosenLine, fromMeters, toMeters, chosenMeters);
    if (extent === null || shownId === null) return;
    plannerUiStore.getState().setCameraUserOwned(false);
    setLook((last) => ({ routeId: shownId, extent, token: (last?.token ?? 0) + 1 }));
    setLevel("low");
    // The row that was pressed goes away with the details; the way back to all the rides takes its place.
    findRef.current?.focus({ preventScroll: true });
  }, [shownId, chosenLine, chosenMeters, setLevel]);
  // While its ends move, the kept road has the map to itself; the view follows when a finger comes off.
  const showEnds = useCallback((ends: MovingEnds | null): void => {
    const extent = ends === null ? null : stretchExtent(ends.line, ends.fromMeters, ends.toMeters);
    if (extent === null || shownId === null) return;
    // Room around it, so neither end lands under a button.
    const [x, y] = [(extent.maxLon - extent.minLon) * 0.15, (extent.maxLat - extent.minLat) * 0.15];
    plannerUiStore.getState().setCameraUserOwned(false);
    setLook((last) => ({ routeId: shownId, extent: { minLon: extent.minLon - x, maxLon: extent.maxLon + x, minLat: extent.minLat - y, maxLat: extent.maxLat + y }, token: (last?.token ?? 0) + 1 }));
  }, [shownId]);
  const fitKey = cameraUserOwned ? null : aimed !== null ? `aim:${aimed.token}|${insets.bottom}|${insets.left}` : roadLine !== undefined ? `road:${road?.id ?? ""}:${roadLine.length}|${insets.bottom}|${insets.left}` : looking !== null ? `look:${looking.token}|${insets.bottom}|${insets.left}` : `${drawnKey ?? `start:${start?.lat ?? ""},${start?.lon ?? ""}${here === null ? "" : ":here"}`}|${only ?? "all"}|${insets.bottom}|${insets.left}`;

  /** The map shows something else than all the rides. */
  const away = (cameraUserOwned || looking !== null || aimed !== null) && drawnKey !== null;

  const onIntent = useCallback((intent: MapIntent): void => {
    if (intent.type === "camera-changed") { plannerUiStore.getState().setCameraUserOwned(true); keepShown.current(); return; }
    const refs: readonly MapObjectRef[] = intent.type === "object-click" ? [intent.ref] : intent.type === "overlap-click" ? intent.candidates : [];
    const best = refs.find((ref) => ref.kind === "route" && catalogue.some((ride) => ride.id === ref.routeId));
    if (best?.kind === "route") { router.push(`/explore/${encodeURIComponent(best.routeId)}`); return; }
    const current = planningSessionStore.getState().snapshot.selectedRouteId;
    const tapped = refs.find((ref) => ref.kind === "route" && ref.routeId !== current);
    if (tapped?.kind === "route") select(tapped.routeId);
    else if (isMapTap(intent)) keepShown.current();
    // A tap on the map wants the map: the details make room for it.
    if (isMapTap(intent)) setLevel("low");
  }, [planningSessionStore, select, catalogue, router, setLevel]);

  // --- the map's own things: its layers, and a finger held on it -------------
  const mapLayers = preparationProviders?.mapLayers;
  const air = start ?? riderPosition?.coordinate ?? null;
  const joinStop = useCallback((at: Coordinate, name?: string): void => { setLevel("low"); void addStop(at, chosenLine, name); }, [addStop, chosenLine, setLevel]);
  const joinRoad = useCallback((entry: Coordinate, exit: Coordinate, name: string): void => { setLevel("low"); void rideRoad(entry, exit, name, chosenLine); }, [rideRoad, chosenLine, setLevel]);
  const layers = useMemo(() => (mapLayers === undefined ? undefined : {
    source: mapLayers,
    ...(ride === undefined ? {} : {
      onAddStop: joinStop, rideRoadReference: start,
      onRideRoad: joinRoad,
    }),
    onRideThisRoute: (id: string) => { router.push(`/explore/${encodeURIComponent(id)}`); },
  }), [mapLayers, ride, joinStop, joinRoad, start, router]);
  const spotFrom = riderPosition?.coordinate ?? start ?? undefined;
  const placeSearch = composerSearch?.port;
  const spotNames = useMemo(() => (placeSearch === undefined ? undefined : { reverse: placeSearch.reverse, ...(spotFrom === undefined ? {} : { from: spotFrom }) }), [placeSearch, spotFrom]);
  // The rider's own roads: saved, or never again.
  const lines = useMemo(() => rides.map(({ line }) => line), [rides]);
  const rideMarks = useRoadMarks({ lines, without: exactLine || ride === undefined ? undefined : (road, undo) => { setLevel("low"); void rideWithout(road, chosenLine, undo); } });
  const { marks, mark } = rideMarks;
  const neverOn = useMemo(() => neverWarning(marks, chosenLine), [marks, chosenLine]);
  const stillOn = useMemo(() => offRoad !== null && heldOff(marks, chosenLine).on.some(({ name }) => offRoad.includes(name)), [offRoad, marks, chosenLine]);
  const instructions = ride?.instructions;
  /** The ride's road under a finger, near enough on this zoom to be the one meant. */
  const heldRoad = useCallback((at: Coordinate): RideRoad | null => {
    const view = seen.current;
    const within = view === null ? HELD_LEAST_METERS : Math.min(HELD_MOST_METERS, Math.max(HELD_LEAST_METERS, ((view.maxLat - view.minLat) * 111_320 * FINGER_PX) / Math.max(1, window.innerHeight)));
    return roadAt(chosenLine, instructions, at, within);
  }, [chosenLine, instructions]);
  const rowsAt = useCallback((at: Coordinate, named: boolean) => {
    const rows = ride === undefined ? HOLD_ROWS : HOLD_ROWS_ON_A_RIDE;
    if (named) return rows;
    const held = heldRoad(at);
    return held === null ? { ...rows, never: "Stay away from this spot" } : { ...rows, like: `Save ${held.name ?? "this road"}`, never: `Never ride ${held.name ?? "this road"} again` };
  }, [ride, heldRoad]);
  const onHold = useCallback((action: MapPointAction, at: Coordinate, name?: string): void => {
    setLevel("low");
    if (action === "like" || action === "never") {
      const held = heldRoad(at);
      mark(action, held?.name ?? null, held === null ? [at] : lineOfRoad(chosenLine, held));
      return;
    }
    if (action === "finish") void goTo(name === undefined ? at : { id: `map:${name}`, label: name, name, context: "", coordinate: at, provider: "map" });
    else if (action === "loop") void ask(askAgain(document), "any", at);
    else if (action === "stop") joinStop(at, name);
  }, [goTo, ask, joinStop, document, setLevel, heldRoad, mark, chosenLine]);

  // --- start ----------------------------------------------------------------
  const rideHandoff = useMemo(() => buildRideHandoff({
    document, bundle, selectedCandidate, hasRouteLine: activeRoute !== null, sketchPreview: showingSketchPreview, sketchDerivedEndpoints,
  }), [document, bundle, selectedCandidate, activeRoute, showingSketchPreview, sketchDerivedEndpoints]);
  const offlineRoute = useMemo(() => selectedOfflineRoute(document, session, geometry), [document, session, geometry]);
  const [rideOpen, setRideOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void inProgress?.().then((yes) => { if (live) setRideOpen(yes); }, () => undefined);
    return () => { live = false; };
  }, [inProgress]);
  const [startError, setStartError] = useState<string | null>(null);
  // Starting over a ride that is still open would strand its recording.
  // A line somebody made was never planned on today's roads. A ride under way is only gone back to.
  const gate = useRoadGate(exactLine && !rideOpen ? activeRoute?.geometry ?? null : null, useCallback(() => document.intent, [document.intent]));
  const askRoads = gate.ask;
  const mayStart = useCallback(async (): Promise<GateAnswer> => {
    const open = (await inProgress?.().catch(() => false)) === true;
    setRideOpen(open);
    const refused = open && !(await riding());
    setStartError(refused ? ANOTHER_RIDE_OPEN : null);
    const answer = refused ? false : open || (await askRoads());
    // Asked to start by itself from its own page: from here on it waits for the rider's Start.
    if (answer === false) settleAutoStart(String(rideDocumentStore.getState().document.rideId));
    return answer;
  }, [askRoads, inProgress, riding, rideDocumentStore, setStartError]);
  const { rideStart, handleStartPressed } = usePlannerStartRide({ rideActions, rideHandoff, sketchPanelProps: NO_SKETCH, sketchError: null, session, document, mayStart });
  const freeRide = rideActions?.freeRide;

  // Started on its own page: this screen only hands the ride over, so it looks like the ride already.
  const [libraryLine] = useState(() => startingLine());
  const [handingOver, setHandingOver] = useState(() => startingFor() > 0);
  // The server cannot know a ride is starting: its picture is matched first, then swapped before the paint.
  const mounted = useSyncExternalStore(subscribeNothing, () => true, () => false);
  useEffect(() => {
    if (!handingOver) return;
    const timer = window.setTimeout(() => setHandingOver(false), startingFor());
    return () => window.clearTimeout(timer);
  }, [handingOver]);

  const [asking, setAsking] = useState(false);
  /** The search is open: for somewhere to go, or for a stop on the ride. */
  const [searching, setFinding] = useState<"trip" | "stop" | null>(null);
  /** "Add a stop" on a ride's own page: the search opens by itself, as soon as that ride's line is here. */
  const [stopNext, setStopNext] = useState(stopAskedFor);
  const finding = searching ?? (stopNext && chosenLine.length > 1 && !restoring ? "stop" : null);
  const closeFinding = (): void => { stopAskDone(); setStopNext(false); setFinding(null); setWantedTo(null); setPickedVia([]); };
  /** Stops said with the ride ("gas, then coffee halfway"), each until its place is picked. */
  const [wantedStops, setWantedStops] = useState<readonly SaidStop[]>([]);
  const wantedStop = wantedStops[0];
  const nextWanted = (): void => setWantedStops((left) => left.slice(1));
  /** Somewhere to go, said by name, until the real one is picked. */
  const [wantedTo, setWantedTo] = useState<Pick<RideAsk, "leaveAt" | "noTolls"> & NonNullable<RideAsk["to"]> | null>(null);
  /** The places before it that are picked already ("to Hawk Mountain, then Jim Thorpe"). */
  const [pickedVia, setPickedVia] = useState<readonly PlaceMatch[]>([]);
  const wantedNames = wantedTo === null ? [] : [...(wantedTo.via ?? []), wantedTo.name];
  const wantedName = wantedNames[pickedVia.length];
  /** What each picked stop is for: "skip the coffee" has to know which one that is. */
  const kinds = useRef(new Map<string, string>());
  const dropStop = (kind: string): void => {
    const own = document.intent.stops.filter(({ id }) => !farEnds.has(id));
    const named = own.filter(({ label }) => label !== undefined && (kinds.current.get(label) === kind || isStopKind(kind, label) || isStopKind(kind, kinds.current.get(label) ?? "")));
    const leaving = kind === "all" ? own : named.length > 0 ? named.slice(-1) : kind === "stop" || own.length === 1 ? own.slice(-1) : [];
    // More than one it could be, or none: the rider sees the stops there are and picks.
    if (leaving[0] === undefined) { setLevel("full"); return; }
    void removeStop(leaving[0].id, chosenLine, leaving.slice(1).map(({ id }) => id));
  };
  const [sharing, setSharing] = useState<"panel" | "phone" | null>(null);
  useBackCloses([
    ...(moving !== null ? [() => { setLook(null); stopMoving(); }] : []),
    ...(sharing !== null ? [() => setSharing(null)] : []), ...(finding !== null ? [() => closeFinding()] : []), ...(asking ? [() => setAsking(false)] : []),
    ...(level !== "low" && !wide ? [() => setLevel("low")] : []),
  ]);
  // A trip of the rider's own takes the road in; loops are asked for again, along it.
  const joinsRoads = ride !== undefined && (!loop || document.title !== null);
  const rideSaved: SavedRoadsAsk["onRide"] = ({ name, line }) => {
    closeFinding();
    setLevel("low");
    const ends = joinsRoads && start !== null ? rideRoadViaPoints(line.map(({ lon, lat }) => [lon, lat] as const), [start.lon, start.lat]) : null;
    if (ends !== null) { joinRoad({ lon: ends[0][0], lat: ends[0][1] }, { lon: ends[1][0], lat: ends[1][1] }, name ?? NO_NAME); return; }
    void ask(currentAsk, "any", undefined, undefined, { name: name ?? NO_NAME, line });
  };
  const inRide = useMemo(() => document.intent.stops.flatMap(({ label }) => label ?? []), [document.intent.stops]);
  const shareName = fullName(words[chosen]);
  const shareSource = useMemo(() => (activeRoute === null || shareName === "" ? null : {
    ...shareSourceFromRide(document, { segments: [activeRoute.geometry] }, { distanceMeters: activeRoute.distanceMeters, durationSeconds: activeRoute.durationSeconds }, null),
    title: shareName,
  }), [activeRoute, document, shareName]);
  const currentAsk: RideAsk = (loop || bare) && document.intent.time.kind === "budget" ? askOf(document) : firstAsk(document);
  // A named ride says its name on its card; the pill then only offers others.
  const askWords = askLabel(minute === null ? { ...currentAsk, leaveAt: null } : currentAsk, Date.parse(minute ?? ""));
  const via = viewModel.itinerary.find((row) => row.kind === "stop")?.label;
  const title = document.title !== null || document.intent.sketch !== null ? "Find other rides" : loop && via !== undefined ? viaWords(via) : loop || document.intent.start === null ? askWords : viewModel.finishLabel;
  const waiting = restoring || opening || locating || setting || planning || (bundle !== null && stale && session.error === null && viewModel.canPlan);
  // A ride with its own places is planned as it is, never swapped for a loop.
  const ownRide = !isBlank(document);
  // The road the rider keeps is why nothing came back: say so, and offer the way out.
  const keptInTheWay = kept !== null && viewModel.failed && !bare && (session.error?.code === "constraint-conflict" || session.error?.code === "no-route");
  const problem = startError ?? rideStart.message ?? (keptInTheWay ? `No ride like that goes along ${kept.name}. Ask for a longer one, or let that road go.` : null) ?? (viewModel.failed && !bare ? viewModel.errorMessage ?? "No rides came back." : failure);
  // Opened from your Library, this line is already saved: Save must not keep a second copy.
  const savedFrom = isSavedLineCandidate(selectedCandidate ?? undefined) && document.provenance.type === "derived" ? (document.provenance.sourceId as RideId | undefined) ?? null : null;
  const ridePacks = useRidePacks();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [keptAs, setKeptAs] = useState<string | null>(null);
  // A loop's time is on the pill, with the rest of its question; any other ride says it above its cards.
  const leaveLine = later !== null && minute !== null && !(loop && document.title === null) ? `Leaves ${leaveWords(later, Date.parse(minute)).replace(/^To/, "to")}` : null;
  // Asking again changes nothing here, so the rider gets rides we do have.
  const outside = viewModel.failed && startError === null && session.error?.code === "outside-coverage";
  const showFilters = noRide && catalogue.length > 0 && !waiting && problem === null && !outside;
  const [preferred, setFilter] = useState<"All" | "Road" | "Gravel">("All");
  const available = (kind: typeof preferred) => kind === "All" || catalogue.some(ride => (ride.tint === 1) === (kind === "Gravel"));
  const filter = showFilters && available(preferred) ? preferred : "All";
  const openingRides = useMemo(() => filter === "All" ? catalogue :
    catalogue.filter(ride => (ride.tint === 1) === (filter === "Gravel")), [catalogue, filter]);
  const shown = useMemo(() => (openingRides.length === 0 ? drawn : { ...drawn, showcase: true, routes: openingRides }), [drawn, openingRides]);
  const refusal = rideHandoff.outcome === "refused" && !rideStart.resuming ? rideHandoff.message : null;
  // Leaving now, from here: when it is over. A later or faraway start has a clock of its own.
  const seconds = ride?.card.durationSeconds;
  const endsAt = minute === null || toStart !== null || rideStart.resuming || seconds === undefined ? null
    : fit !== null ? `Home ~${clockWords(new Date(fit.homeMs).toISOString())}`
      : later !== null ? null : endWords(loop, Date.parse(minute) + (seconds + standing) * 1000);
  // Some of these rides leave the kept road out: the next step is rides that do not, before anything about the clock.
  const findWith = kept !== null && !allKeep && !planning;
  // Anything to say brings the home back; a ride still being read is not refused yet.
  const handing = mounted && handingOver && problem === null && gate.question === null && (refusal === null || rides.length === 0);

  const [asked, ...kind] = title.split(" · ");
  // What sets the ride apart stands in large type above; its reason does not say it again.
  const said = (words[chosen]?.reason ?? "").split(" · ").filter((part) => part.toLowerCase().replace(" mi of ", " mi ") !== words[chosen]?.trait.toLowerCase()).join(" · ");
  return (
    <main id="main" className="og-next og-next--home" data-testid="next-planner" data-sheet={wide ? "low" : level} data-ready={rides.length > 0}>
      <h1 className="og-visually-hidden">OpenGravel</h1>
      <div className="og-next__map">
        {handing ? null : <LayeredMap layers={layers} mapStyleInSheet scene={shown} onIntent={onIntent} hostFactory={mapHostFactory} activeTool="pan" basemap={basemap}
          onPointAction={onHold} pointRows={rowsAt} {...(spotNames === undefined ? {} : { spotNames })}
          insets={insets} fitKey={fitKey} fitExtent={looking?.extent ?? aimed?.extent ?? fitExtent} onViewport={(extent) => { seen.current = extent; }} rideRevision={document.revision} retryToken={mapRetryToken}
          onLoadStatus={(status) => plannerUiStore.getState().setMapLoadStatus(status)}
          {...(assetBasePath === undefined ? {} : { assetBasePath })} />}
      </div>
      {handing ? <div className="og-ride og-next__starting" data-layout="next" data-testid="next-starting"><RideOpening line={libraryLine ?? activeRoute?.geometry} /></div> : null}

      <header className="og-next__top">
        <button type="button" className="og-next__pill" data-testid="next-ask-open" aria-haspopup="dialog" onClick={() => setAsking(true)}>
          <span className="og-next__asked">{asked}{kind.length === 0 ? null : <><span className="og-next__sep"> · </span><small>{kind.join(" · ")}</small></>}</span><Icon name="down" /></button>
        <div className="og-next__tools">
          {composerSearch === undefined ? null : <button type="button" className="og-next__pill og-next__to" data-testid="next-where-open" aria-haspopup="dialog" onClick={() => setFinding("trip")}><Icon name="search" /><span>Where to?</span></button>}
          <nav aria-label="Main"><Link className="og-next__pill" href="/explore"><Icon name="library" /><span>Library</span></Link></nav>
          <Link className="og-next__round" href="/settings" aria-label="Settings"><Icon name="gear" /></Link>
        </div>
      </header>
      {/* The open ride's own Resume stands on its card; with no card (no signal, nothing planned) this is the way back. */}
      {linked.offer !== null ? <PassingNote key="linked" role="status" data-testid="next-linked" onGone={linked.dismiss}><button type="button" className="og-next__back" onClick={linked.accept}><span>Ride there: {linked.offer.name}</span></button></PassingNote>
        : rideMarks.told !== null ? <div className="og-next__resume og-next__said" role="status" data-testid="next-road-told"><span>{rideMarks.told.text}</span>{rideMarks.told.undo === null ? null : <button type="button" onClick={rideMarks.told.undo}>Undo</button>}</div>
        : rideOpen && (!rideStart.resuming || (ride === undefined && !restoring)) ? <Link className="og-next__resume" href="/ride" data-testid="next-resume">You have a ride open. Go back to it</Link>
        : offRoad !== null ? <PassingNote key={`off:${offRoad}`} role="status" data-testid="next-road-told" waiting={waiting} onGone={dropBack}><span>{waiting ? `Finding rides without ${offRoad}` : !stillOn ? `${capital(offRoad)} is off your rides` : `Some of ${offRoad} is still on this ride`}</span><button type="button" onClick={() => { setLevel("low"); goBack(); }}>Undo</button></PassingNote>
        : replaced !== null && !waiting ? <PassingNote key={`back:${document.revision}`} onGone={dropBack}><button type="button" className="og-next__back" data-testid="next-go-back" onClick={() => { setLevel("low"); goBack(); }}><span>Go back to {replaced}</span></button></PassingNote> : null}

      <section ref={sheetRef} className="og-next__sheet" data-side={wide || undefined} aria-label="Rides" onPointerDownCapture={() => keepShown.current()}
        onClickCapture={(event) => { if (justDragged()) { event.stopPropagation(); event.preventDefault(); } }}>
        <button ref={findRef} type="button" className="og-next__round og-next__find" data-testid="next-find"
          aria-label={away ? "Show all the rides" : "Show where I am"} disabled={locateMe?.locating === true}
          onClick={() => {
            setLook(null);
            if (away) { setAim(null); plannerUiStore.getState().setCameraUserOwned(false); return; }
            plannerUiStore.getState().setCameraUserOwned(false);
            setAim((last) => ({ token: (last?.token ?? 0) + 1, before: riderPosition, drawn: drawnKey }));
            locateMe?.onLocate();
          }}>
          <Icon name={away ? "frame" : "here"} />
        </button>
        {air === null ? null : <div className="og-next__air"><ConditionsPill at={air} /></div>}
        <div ref={headRef} onPointerDown={onPointerDown}>
          <button type="button" className="og-next__grip" data-testid="next-grip" aria-expanded={level !== "low"} disabled={ride === undefined} onClick={step}
            aria-label={level === "low" ? "More about this ride" : level === "mid" ? "Everything about this ride" : "Back to the map"}>{ride === undefined ? null : <i />}</button>
          {moving !== null && kept !== null ? <KeptEnds ends={moving} name={kept.name} unsaved={endsUnsaved} onMove={move} onSettle={() => showEnds(moving)} onDone={() => { setLook(null); void keepEnds(); }} onLetGo={() => { setLook(null); letGo(); }} /> : <>
          {noRide || restoring || opening ? null : <button type="button" className="og-next__x" data-testid="next-close" aria-label={road === null ? "Close this ride" : `Let ${road.name} go`}
            onClick={() => { setLevel("low"); setStartError(null); setWantedStops([]); void close(road !== null ? road.name : shareName === "" && kept !== null ? "the last rides" : shareName); }}><Icon name="remove" /></button>}
          {rides.length === 0 || !(planning || loop) ? null : planning
            ? <span className="og-next__x og-next__x--second" role="status" data-testid="next-checking"><span className="og-visually-hidden">Checking more roads</span><i className="og-next__spin" /></span>
            : <button type="button" className="og-next__x og-next__x--second" data-testid="next-other" aria-label="Show other rides" onClick={otherWay}><Icon name="other" /></button>}
          {rides.length > 0 ? (
            <>
              {ride === undefined ? null : <button type="button" className="og-next__lead" data-testid="next-ride-lead" aria-expanded={level !== "low"} onClick={wide ? undefined : step}>
                <strong data-letter={lettered ? rideLetter(chosen) : undefined}>{words[chosen]!.name}</strong>
                <span className="og-next__big" data-compare={lettered || undefined}>
                  {ride.card.durationSeconds === undefined ? null : <span><b>{clockLength(ride.card.durationSeconds).value}</b> {clockLength(ride.card.durationSeconds).unit}</span>}
                  {ride.card.distanceMeters === undefined ? null : <span><b>{tripMiles(ride.card.distanceMeters)}</b> mi</span>}
                  {words[chosen]!.trait === "" ? null : <em>{words[chosen]!.trait}</em>}
                </span>
                <span className="og-next__facts">
                  {leaveLine === null ? null : <span>{leaveLine}</span>}
                  {words[chosen]!.via === null ? null : <span>{words[chosen]!.via}</span>}
                  <span>{surfaceLine(ride.card).replace(/^[a-z]/, (letter) => letter.toUpperCase())}</span>
                  {fit === null || home === null || fit.verdict === "fits" ? null : <span data-testid="next-fit" data-tone="warn">{fitWords(fit, home)}</span>}
                  {kept === null || keptWarning(verdicts[chosen], kept.name) === null ? null : <span data-testid="next-kept-warning" data-tone="warn">{keptWarning(verdicts[chosen], kept.name)}</span>}
                  {shut === null ? null : <span data-testid="next-shut" data-tone="warn">{shut}</span>}
                  {neverOn === null ? null : <span data-testid="next-never-warning" data-tone="warn">{neverOn}</span>}
                  {warningFor(ride.card.durationSeconds) === null ? said === "" ? null : <span>{said}</span> : <span data-tone="warn">{warningFor(ride.card.durationSeconds)}</span>}
                  {ride.card.notices?.map((notice) => <span key={notice} data-testid="next-notice">{notice}</span>)}
                </span>
              </button>}
              {none !== null ? <p className="og-next__none" data-testid="next-no-gravel"><span>{none}</span>
                {more === null ? null : <button type="button" data-testid="next-more-gravel" onClick={() => { setLevel("low"); void ask({ ...currentAsk, minutes: more.minutes, taste: "dirt", homeBy: null }, document.intent.loopHeading); }}>{`${more.minutes / 60} h: ${milesWords(more.unpavedMeters)} mi unpaved`}</button>}</p> : null}
              <div className="og-next__pager" role="group" aria-label="Rides to choose from" data-testid="next-rides">
                {rides.map(({ card, line }, index) => (
                  <RideCard outline={rides.length > 1 ? line : undefined} key={card.routeId} card={card} letter={lettered ? rideLetter(index) : null} fact={facts[index]!} best={index === best} alike={alike} fit={fits[index] ?? null} kept={kept === null || allKeep ? null : verdicts[index]?.verdict ?? null} words={words[index]!} warning={warningFor(card.durationSeconds)} chosen={index === chosen}
                    onChoose={() => { if (index !== chosen) select(card.routeId); else if (!wide) step(); }} />
                ))}
                {planning && rides.length < MAX_ROUTE_CARDS ? <span className="og-next__card og-next__card--wait" aria-hidden="true">Checking more roads</span> : null}
              </div>
              {level !== "low" || wide || ride === undefined || activeRoute?.routeId !== ride.card.routeId || preparationProviders?.elevationProfile === undefined ? null
                : <RideProfile card={ride.card} line={activeRoute.geometry} source={preparationProviders.elevationProfile} />}
            </>
          ) : showFilters ? (
            <div data-testid="next-empty">
              <div className="og-next__lead"><strong>{openingRides.length} {openingRides.length === 1 ? "ride" : "rides"} to explore</strong></div>
              <div className="og-next__pager" role="group" aria-label="Rides on the map">
                {(["All", "Road", "Gravel"] as const).map(kind => (
                  <button key={kind} type="button" className="og-next__card" aria-pressed={filter === kind}
                    disabled={!available(kind)}
                    onClick={() => setFilter(kind)}>
                    <span className="og-next__key" data-line={kind}>{kind}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : waiting ? (
            <div className="og-next__blank" role="status" data-testid="next-waiting"><strong>{locating || (opening && !restoring) ? "Finding where you are…" : restoring && bundle !== null ? "Opening the ride…" : road !== null ? `Finding loops along ${road.name}…` : "Finding good rides…"}</strong><i /><i /></div>
          ) : (
            <div className="og-next__blank" data-testid="next-empty"><strong>{road !== null && !outside ? `${road.name} · ${milesWords(road.meters)} mi` : outside ? "No loops here yet" : problem !== null ? "No rides yet" : ownRide ? "Your ride" : "Rides from where you are"}</strong>
              <p role={problem !== null && !outside ? "alert" : undefined}>{outside ? "We make them in the Mid-Atlantic, New York to northern Virginia. Good rides near you:" : problem ?? (road !== null ? "Loops from where you are, with this road in every one." : ownRide ? "Not planned yet." : "Up to three loops, ready to ride. We only need to know where you start.")}</p>
              {outside && start !== null ? <NearbyRides from={start} /> : null}</div>
          )}
          {rides.length === 0 || (due === null && kept === null && suggested === null && wantedStop === undefined) || (exactLine && due === null) || rideStart.resuming ? null : <div className="og-next__clock">
            {wantedStop !== undefined ? planning ? null : <>
              <button type="button" data-ask="" data-testid="next-wanted-stop" onClick={() => setFinding("stop")}><Icon name={wantedStop.icon} />Pick your {wantedStop.label} stop</button>
              <button type="button" onClick={nextWanted}>No stop</button>
            </> : <>
            {due === null || findWith ? null : <button type="button" data-testid="next-clock" aria-label={`Back by ${clockWords(due.at)}. Change it`} onClick={() => setAsking(true)}>{stopped === 0 || home === null ? <>Back by <b>{clockWords(due.at)}</b></> : <><b>{stopped}</b>{"\u00a0min\u00a0stopped"}</>}{leaving === null || dayWords(due.at, Date.parse(leaving)) === "Today" ? "" : ` ${dayWords(due.at, Date.parse(leaving)).toLowerCase()}`}{home === null ? ". The ride to its start is not counted" : ""}</button>}
            {home === null || findWith ? null : fits.every((each) => each?.verdict === "late")
              ? <button type="button" data-testid="next-clock-shorter" onClick={() => { setLevel("low"); void ask(currentAsk, document.intent.loopHeading); }}>Shorter rides</button>
              : <button type="button" data-testid="next-clock-stop" aria-label={`Add a ${ONE_STOP_MINUTES} minute stop`} onClick={() => setHomeBy(String(rideId), { ...home, stopMinutes: stopped + ONE_STOP_MINUTES })}>+{ONE_STOP_MINUTES} min{kept === null && suggested === null ? " stop" : ""}</button>}
            <KeepChip kept={kept} suggested={suggested} focused={endsClosed} onKeep={() => void keep()} onOpen={() => { setLevel("low"); setEndsClosed(true); showEnds(adjust()); }} />
            {findWith ? <button type="button" data-testid="next-with-it" onClick={() => { setLevel("low"); void ask(currentAsk, document.intent.loopHeading); }}>Find more with it</button> : null}
            </>}
          </div>}
          {rides.length > 0 && (problem !== null || refusal !== null) ? <p className="og-next__problem" role="alert">{problem ?? refusal}</p> : null}
          {trouble ? <button type="button" className="og-next__problem" onClick={onEdit}>This ride could not be saved on this phone. Open it to fix that</button> : null}
          {locateNote === null ? null : <button type="button" className="og-next__problem" role="status" data-testid="next-locate-failure" onClick={() => setLocateSeen(aim?.token ?? 0)}>{locateNote}</button>}
          <MapFailure status={mapLoad} retry={() => plannerUiStore.getState().requestMapRetry()} />
          {ride === undefined || waiting || exactLine || rideStart.resuming ? null : <TollLine intent={document.intent} hasToll={selectedCandidate?.warnings.some(({ code }) => code === "toll-on-route") === true}
            onChange={(avoid) => { setLevel("low"); void avoidTolls(avoid); }} />}
          {ride === undefined || waiting || exactLine || rideStart.resuming ? null : <LongerLine intent={document.intent} offer={selectedCandidate?.warnings.find(({ code }) => code === "longer-ride")?.message ?? null}
            onChange={(longer) => { setLevel("low"); void takeLonger(longer); }} />}
          <div className="og-next__act">
            {ride !== undefined ? <>
              <SaveButton onError={setSaveError} key={ride.card.routeId} document={document} libraryService={libraryService} route={offlineRoute} savedFrom={savedFrom} name={shareName} onKeep={() => select(ride.card.routeId)} onSaved={setKeptAs} />
              {shareService === undefined ? null : <button type="button" className="og-next__square" data-testid="next-share" aria-label="Share this ride" aria-haspopup="dialog"
                disabled={shareSource === null} onClick={() => { select(ride.card.routeId); setSharing("panel"); }}><Icon name="share" /></button>}
              <StartButton disabled={refusal !== null || rideStart.state === "starting"} onPress={handleStartPressed}>
                <span><Icon name="here" />{rideStart.state === "starting" ? "Starting…" : rideStart.resuming ? "Resume" : "Start"}</span>
                {endsAt === null || rideStart.state === "starting" ? null : <small data-testid="next-ends-at">{endsAt}</small>}</StartButton>
            </> : tooFar && road !== null && keptScene?.geometry[0] !== undefined ? <button type="button" className="og-next__go" data-testid="next-from-road" disabled={waiting} onClick={() => void ask(currentAsk, "any", keptScene.geometry[0]!)}>{waiting ? "One moment…" : "Loops that start there"}</button>
              : keptInTheWay ? <button type="button" className="og-next__go" data-testid="next-let-go" onClick={() => void ask(currentAsk, document.intent.loopHeading, undefined, kept.id)}>Let {kept.name} go</button>
              : outside ? <Link className="og-next__go" data-testid="next-library-near" href="/explore">More in the Library</Link> : <>
              <button type="button" className="og-next__go" data-testid="next-find-rides" disabled={waiting}
                onClick={() => { if (ownRide && !viewModel.canPlan) onEdit(); else if (ownRide || (viewModel.failed && document.intent.start !== null)) plan(); else void ask(currentAsk); }}>
                {waiting ? "One moment…" : problem !== null ? "Try again" : ownRide ? (viewModel.canPlan ? "Plan this ride" : "Finish setting it up") : road !== null ? "Find loops along it" : "Find rides near me"}</button>
              {problem !== null && start === null ? <button type="button" className="og-next__second" data-testid="next-pick-start" onClick={onEdit}>Pick a start</button> : null}
            </>}
          </div>
          {saveError === null ? null : <p role="alert" className="og-next__problem">{saveError}</p>}
          {keptAs !== null && ridePacks !== undefined ? <div className="og-next__kept"><KeepForNoSignal rideId={keptAs} service={ridePacks} /></div> : null}
          </>}
        </div>
        <div ref={bodyRef} className="og-next__more" inert={!open} data-testid="next-details">
          {open && activeRoute !== null ? <RideDetails card={ride.card} route={activeRoute} document={document} providers={preparationProviders} libraryService={libraryService} leavesAt={later} asksWhen={!loop || document.title !== null}
            onLeave={rideStart.resuming ? undefined : (at) => { if (!exactLine) setLevel("low"); void leaveAt(at, exactLine, chosenLine); }} onEdit={onEdit} onDraw={() => onDraw("new")} onKeepDrawing={() => onDraw("extend")} onShowStretch={showStretch} roads={rideMarks}
            onTurnRound={rideStart.resuming || exactLine || planning || !canTurnRound(document.intent) ? undefined : (line) => { setLevel("low"); void turnRound(line, activeRoute.geometry); }}
            readRides={readRides} backBy={backBy} onTakeHome={rideStart.resuming || exactLine || planning ? undefined : (line) => { setLevel("low"); void takeHome(line, activeRoute.geometry); }}
            onAddStop={joinStop} onFindStop={composerSearch === undefined ? undefined : () => setFinding("stop")} stops={viewModel.itinerary.filter((row) => row.ref.kind !== "stop" || !farEnds.has(row.ref.stopId))} onRemoveStop={(id) => { setLevel("low"); void removeStop(id, chosenLine); }} /> : null}
        </div>
      </section>

      {sharing !== null && shareSource !== null && shareService !== undefined ? (sharing === "panel"
        ? <SharePanel service={shareService} source={shareSource} waypoints={waypointsFromIntent(document.intent)} onClose={() => setSharing(null)} onPhone={wide ? () => setSharing("phone") : undefined} />
        : <SendToPhone service={shareService} source={shareSource} onClose={() => setSharing(null)} />) : null}
      {finding !== null && composerSearch !== undefined ? <WhereTo key={pickedVia.length} search={composerSearch} from={spotFrom} onClose={() => closeFinding()} wanted={wantedName !== undefined ? { words: wantedName, ...(wantedNames.length < 2 ? {} : { step: `Place ${pickedVia.length + 1} of ${wantedNames.length}${pickedVia.length + 1 === wantedNames.length ? "" : `, then ${wantedNames.slice(pickedVia.length + 1).join(", ")}`}` }) } : finding === "stop" ? wantedStop : undefined} saved={{ marks, joins: joinsRoads, onRide: rideSaved }}
        roads={mapLayers === undefined || ride === undefined || start === null ? undefined : { source: mapLayers, from: start, minutes: currentAsk.minutes, inRide, onRide: (entry, exit, name) => { closeFinding(); joinRoad(entry, exit, name); } }}
        ride={ride === undefined || chosenLine.length < 2 ? undefined : { line: chosenLine, first: finding === "stop", onTheWay: !loop || document.title !== null,
          onJoin: (place) => { if (place.provider !== "home") places?.memory?.record(place); closeFinding(); const kind = place.kind ?? (finding === "stop" ? wantedStop?.label : undefined); if (kind !== undefined) kinds.current.set(place.name, kind); if (finding === "stop") nextWanted(); joinStop(place.coordinate, place.name); } }}
        onGo={(place) => { if (place.provider !== "home") places?.memory?.record(place); if (pickedVia.length + 1 < wantedNames.length) { setPickedVia([...pickedVia, place]); return; } const said = wantedTo; const via = pickedVia; closeFinding(); if (said === null) setWantedStops([]); setLevel("low"); setGoingTo(place); void goTo(place, said ?? undefined, via); }} /> : null}
      {gate.question === null ? null : <RoadGate question={gate.question} around={gate.around} />}
      {asking ? <AskPanel ask={currentAsk} sunsetFor={sunsetFor} onClose={() => setAsking(false)} onDraw={() => { setAsking(false); onDraw("new", cameraUserOwned && seen.current !== null ? aboveSheet(seen.current, insets.bottom / window.innerHeight) : undefined); }}
        changing={ride !== undefined} trip={ride !== undefined && !loop && !exactLine && document.intent.finish !== null ? viewModel.finishLabel : undefined}
        onAsk={(wanted) => {
          setAsking(false); setWantedStops(wanted.stops ?? []); setLevel("low");
          if (wanted.to !== undefined && composerSearch !== undefined) { setWantedTo({ ...wanted.to, leaveAt: wanted.leaveAt, noTolls: wanted.noTolls }); setPickedVia([]); setFinding("trip"); return; }
          if (wanted.sameTrip !== undefined) { void changeRoads(wanted.sameTrip, wanted.noTolls === true); return; }
          // Only said of the ride there is: it stays, and loses a stop, keeps off tolls or takes a new stop in.
          if (chosenLine.length > 1 && (["minutes", "taste", "leaveAt", "homeBy"] as const).every((each) => wanted[each] === currentAsk[each])) {
            if (wanted.drop !== undefined) { dropStop(wanted.drop); return; }
            if (wanted.noTolls === true) { void avoidTolls(true); return; }
            if (wanted.stops !== undefined) { setFinding("stop"); return; }
          }
          void ask(wanted);
        }}
        onFreeRide={freeRide === undefined ? undefined : () => {
          setAsking(false);
          void freeRide(document).then((outcome) => { if (outcome.outcome === "rejected") setStartError(outcome.message); }, () => setStartError("Free ride could not start. Try again."));
        }} /> : null}
    </main>
  );
}
