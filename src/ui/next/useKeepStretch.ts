import { useCallback, useMemo, useState } from "react";

import type { GeometryStore } from "@/application/geometry/geometry-store";
import { cutLine, heldAgainst, keptIn, MIN_KEPT_METERS, placesAlong, stretchName, stretchOn, stretchWorthKeeping, UNNAMED_STRETCH, type KeptVerdict } from "@/application/planner/keep-stretch";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import type { RoadTaste } from "@/application/planner/ride-set";
import { authorRoadSpan, moveRoadSpan, removeRoadSpanCommand } from "@/application/planner/road-span-authoring";
import { MAX_PROVIDER_SPAN_ANCHORS } from "@/application/planner/route-provider";
import { chainage } from "@/application/ride-session/rejoin-splice";
import type { RoadSpanScene } from "@/application/map/types";
import type { GeometryPayload } from "@/domain/geometry/types";
import type { RideCommand, RideCommandResult } from "@/domain/ride/commands";
import type { GeometryRef } from "@/domain/ride/ids";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";
import type { RideDocumentStore } from "@/ui/stores/ride-document-store";

interface ShownRide { readonly card: RouteCardVm; readonly line: readonly Coordinate[]; readonly instructions?: readonly RouteInstruction[] | undefined }

/** The ends of the kept stretch as the rider is moving them, in metres along `line`. */
export interface MovingEnds {
  readonly line: readonly Coordinate[];
  readonly fromMeters: number;
  readonly toMeters: number;
  /** How far either end may go. */
  readonly least: number;
  readonly most: number;
  /** Where they stood when the rider opened this. */
  readonly was: readonly [number, number];
  readonly instructions?: readonly RouteInstruction[] | undefined;
}

/** Either end can go this much farther than where it was. */
const REACH_METERS = 8_000;
const HELD_LINE = (payload: GeometryPayload | null): readonly Coordinate[] | null => (payload?.kind === "line" ? payload.coordinates : null);

/**
 * "Keep this stretch": the one road the rider rides for. Marking it changes no
 * ride on screen and plans nothing; from then on new rides go along it, and
 * each ride says whether it does.
 */
export function useKeepStretch(input: {
  readonly document: RideDocument;
  readonly rides: readonly ShownRide[];
  readonly chosen: number;
  readonly taste: RoadTaste;
  /** These rides are loops this screen made, with nothing more on its way. */
  readonly offers: boolean;
  readonly geometryStore: GeometryStore | undefined;
  readonly readGeometry: (ref: GeometryRef) => GeometryPayload | null;
  readonly rideDocumentStore: RideDocumentStore;
  readonly planningSessionStore: PlanningSessionStore;
  readonly markRevisionAttempted: (revision: number) => void;
}) {
  const { document, rides, chosen, taste, offers, geometryStore, readGeometry, rideDocumentStore, planningSessionStore, markRevisionAttempted } = input;
  const span = keptIn(document.intent);
  const line = span === null ? null : HELD_LINE(readGeometry(span.geometryRef));
  const ride = rides[chosen];
  const name = span?.label ?? UNNAMED_STRETCH;
  const meters = useMemo(() => (line === null ? 0 : chainage(line).at(-1) ?? 0), [line]);
  const verdicts = useMemo<readonly KeptVerdict[]>(() => (span === null ? [] : rides.map((each) => heldAgainst(span, line, each.line))), [span, line, rides]);
  const suggested = useMemo(() => (span !== null || !offers || ride === undefined || geometryStore === undefined ? null
    : stretchWorthKeeping({ line: ride.line, instructions: ride.instructions, surfaceRuns: ride.card.surfaceRuns, taste })), [span, offers, ride, geometryStore, taste]);

  const [moving, setMoving] = useState<MovingEnds | null>(null);
  // Another ride, or no kept road any more: there is nothing to move.
  const ends = span === null || moving === null ? null : moving;
  const movingLine = useMemo(() => (ends === null ? null : cutLine(ends.line, chainage(ends.line), ends.fromMeters, ends.toMeters)), [ends]);

  /** Dispatches a change that leaves every ride as it is, so its answer goes along with it. */
  const quietly = useCallback((command: RideCommand): RideCommandResult => {
    const before = rideDocumentStore.getState().document.revision;
    const result = rideDocumentStore.getState().dispatch(command);
    if (result.outcome === "applied") {
      const { rideId, revision, intent } = result.document;
      markRevisionAttempted(revision);
      void planningSessionStore.getState().begin({ rideId, rideRevision: revision, intent, backTo: before });
    }
    return result;
  }, [rideDocumentStore, planningSessionStore, markRevisionAttempted]);

  const keep = useCallback(async (): Promise<void> => {
    if (suggested === null || ride === undefined || geometryStore === undefined) return;
    const stretch = cutLine(ride.line, chainage(ride.line), suggested.fromMeters, suggested.toMeters);
    await authorRoadSpan({ document: rideDocumentStore.getState().document, geometry: stretch, anchors: placesAlong(stretch, MAX_PROVIDER_SPAN_ANCHORS), direction: "forward", mode: "must", geometryStore, dispatch: quietly, name: suggested.name });
  }, [suggested, ride, geometryStore, rideDocumentStore, quietly]);

  const letGo = useCallback((): void => {
    setMoving(null);
    const { document: current } = rideDocumentStore.getState();
    const held = keptIn(current.intent);
    if (held !== null) quietly(removeRoadSpanCommand(current, held.id));
  }, [rideDocumentStore, quietly]);

  const adjust = useCallback((): MovingEnds | null => {
    if (line === null || line.length < 2) return null;
    // The ride being looked at says what comes before and after; one that leaves the road out can only have it cut shorter.
    const on = ride === undefined ? null : stretchOn(ride.line, line);
    const base = on === null || ride === undefined ? line : ride.line;
    const total = chainage(base).at(-1) ?? 0;
    const { fromMeters, toMeters } = on ?? { fromMeters: 0, toMeters: total };
    const opened: MovingEnds = { line: base, fromMeters, toMeters, least: Math.max(0, fromMeters - REACH_METERS), most: Math.min(total, toMeters + REACH_METERS), was: [fromMeters, toMeters], instructions: on === null ? undefined : ride?.instructions };
    setMoving(opened);
    return opened;
  }, [line, ride]);

  const move = useCallback((end: "from" | "to", at: number): void => {
    setMoving((last) => (last === null ? null : end === "from" ? { ...last, fromMeters: Math.max(last.least, Math.min(at, last.toMeters - MIN_KEPT_METERS)) } : { ...last, toMeters: Math.min(last.most, Math.max(at, last.fromMeters + MIN_KEPT_METERS)) }));
  }, []);

  const done = useCallback(async (): Promise<void> => {
    const { document: current } = rideDocumentStore.getState();
    const held = keptIn(current.intent);
    setMoving(null);
    if (ends === null || movingLine === null || held === null || geometryStore === undefined || (ends.fromMeters === ends.was[0] && ends.toMeters === ends.was[1])) return;
    const called = ends.instructions === undefined ? null : stretchName(chainage(ends.line), ends.instructions, ends.fromMeters, ends.toMeters);
    await moveRoadSpan({ document: current, spanId: held.id, geometry: movingLine, anchors: placesAlong(movingLine, MAX_PROVIDER_SPAN_ANCHORS), geometryStore, dispatch: quietly, ...(called === null ? {} : { name: called }) });
  }, [ends, movingLine, geometryStore, rideDocumentStore, quietly]);

  /** The kept road as the map draws it: where the rider is moving it to, or where it is. */
  const drawn = useMemo<readonly RoadSpanScene[] | null>(() => (span === null ? null
    : [{ id: span.id, mode: "must", direction: span.direction, geometry: movingLine ?? line ?? [] }]), [span, movingLine, line]);

  const stop = useCallback((): void => setMoving(null), []);

  return { kept: span === null ? null : { name, meters }, verdicts, suggested, moving: ends, drawn, keep, letGo, adjust, move, done, stop };
}
