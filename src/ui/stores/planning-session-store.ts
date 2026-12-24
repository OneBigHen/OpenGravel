/**
 * The `PlanningSession` container (02-ARCHITECTURE-CONTRACT §8–§9, §17).
 *
 * It hosts the Task 2.3 controller through the client composition root and
 * republishes its snapshots. Two jobs, both thin:
 *
 * - **Mirror the session.** Every `onUpdate` notification replaces the store's
 *   snapshot, so React re-renders on phase changes, arriving alternatives and
 *   selection changes alike (OGV-D-175).
 * - **Cache candidate geometry.** A bundle holds `GeometryRef`s; the map needs
 *   coordinates. Each candidate's line is read once from the geometry store, before
 *   the answer it belongs to is shown, and kept in a plain record the projection can read synchronously, so
 *   `buildMapScene` stays a pure function (02 §17).
 *
 * It never decides anything: phases, selection, eligibility and errors all come
 * from the session, and geometry comes from the store the pipeline wrote to.
 */

import { getActivityMode, subscribeActivityMode } from "@/ui/stores/activity-mode";
import { createStore, type StoreApi } from "zustand/vanilla";

import type {
  ClientPlanningBeginInput,
  ClientPlanningService,
} from "@/application/planner/client-planning-service";
import { createClientPlanningService } from "@/application/planner/client-planning-service";
import type { PlanningSessionSnapshot } from "@/application/planner/planning-session";
import type { GeometryPayload } from "@/domain/geometry/types";
import type { GeometryRef } from "@/domain/ride/ids";
import type { RouteCandidateId } from "@/domain/route/ids";

export interface PlanningSessionState {
  readonly snapshot: PlanningSessionSnapshot;
  /** Candidate geometry by handle; `undefined` means "not read yet". */
  readonly geometry: Readonly<Record<string, GeometryPayload>>;
  readonly begin: (input: ClientPlanningBeginInput) => Promise<void>;
  readonly cancel: () => void;
  readonly selectRoute: (routeId: RouteCandidateId) => void;
}

/** Read-only store surface: no `setState`, no second write path. */
export type PlanningSessionStore = Pick<
  StoreApi<PlanningSessionState>,
  "getState" | "getInitialState" | "subscribe"
>;

export interface PlanningSessionStoreOptions {
  /** Injected service (tests, SSR); the client composition root by default. */
  readonly service?: ClientPlanningService;
}

/** An answer whose lines are not read by then is shown without them. */
const LINES_WAIT_MS = 1_500;

/** Creates one planning-session container around one service. */
export function createPlanningSessionStore(
  options: PlanningSessionStoreOptions = {},
): PlanningSessionStore {
  const service = options.service ?? createClientPlanningService();
  const store = createStore<PlanningSessionState>((set, get) => {
    let latest = 0;
    let settling: Promise<void> = Promise.resolve();
    const unreadable = new Set<GeometryRef>();
    /** One read per line, however many updates ask for it while it is on its way. */
    const reading = new Map<GeometryRef, Promise<void>>();
    /** Lines read but not shown yet: they wait for the rides they belong to. */
    let read: Record<string, GeometryPayload> = {};
    /** Lines that took too long: the rides stand without them, and each joins its ride when it comes. */
    const late = new Set<GeometryRef>();
    const withRead = (): Pick<PlanningSessionState, "geometry"> => {
      if (Object.keys(read).length === 0) return { geometry: get().geometry };
      const geometry = { ...read, ...get().geometry };
      read = {};
      return { geometry };
    };
    const readLine = (ref: GeometryRef): Promise<void> => {
      const already = reading.get(ref);
      if (already !== undefined) return already;
      const line = service.readGeometry(ref).catch(() => null).then((payload) => {
        reading.delete(ref);
        // A handle that resolves to nothing stays missing: the projection
        // draws an empty line rather than a fabricated one.
        if (payload === null) unreadable.add(ref);
        else read[ref] = payload;
        if (late.delete(ref)) set(withRead());
      });
      reading.set(ref, line);
      return line;
    };
    const refresh = (): void => {
      const raw = service.snapshot();
      const matches = (bundle: typeof raw.committedBundle) => bundle === null || bundle.candidates.every(c => (c.provider.profile === "hike") === (getActivityMode() === "hike"));
      const snapshot = { ...raw, committedBundle: matches(raw.committedBundle) ? raw.committedBundle : null, lastGoodBundle: matches(raw.lastGoodBundle) ? raw.lastGoodBundle : null };
      const turn = ++latest;
      const bundle = snapshot.committedBundle ?? snapshot.lastGoodBundle;
      const missing = (bundle?.candidates ?? [])
        .map((candidate) => candidate.geometryRef)
        .filter((ref) => get().geometry[ref] === undefined && read[ref] === undefined && !unreadable.has(ref) && !late.has(ref));
      if (missing.length === 0) { set({ snapshot, ...withRead() }); settling = Promise.resolve(); return; }
      // Rides and their lines appear together: a new answer waits for its lines, and
      // what was on the screen stays whole until then. A store that never answers
      // must not hold the ride back, so the wait has an end.
      settling = new Promise((settled) => {
        const publish = (): void => {
          clearTimeout(patience);
          if (turn === latest) set({ snapshot, ...withRead() });
          settled();
        };
        const patience = setTimeout(() => {
          for (const ref of missing) if (reading.has(ref)) late.add(ref);
          publish();
        }, LINES_WAIT_MS);
        void Promise.all(missing.map(readLine)).then(publish);
      });
    };

    service.subscribe(refresh);
    subscribeActivityMode(() => { service.cancel(); refresh(); });

    return {
      snapshot: service.snapshot(),
      geometry: {},
      begin: async (input: ClientPlanningBeginInput): Promise<void> => {
        // Freehand hiking drawings remain offline until explicitly handed to routing.
        if (getActivityMode() === "hike" && input.intent.sketch !== null) return;
        await service.begin(input);
        await settling;
      },
      cancel: (): void => {
        service.cancel();
      },
      selectRoute: (routeId: RouteCandidateId): void => {
        service.selectRoute(routeId);
      },
    };
  });

  // React reads the initial state as the server's: the page's first render must
  // match HTML made without this phone's storage. A kept route is already in
  // `getState()` at that moment, and showing it a frame early made React throw
  // the whole server page away on every reopen (QA 2026-12-22).
  const created = store.getInitialState();
  const serverState: PlanningSessionState = {
    ...created,
    snapshot: { ...created.snapshot, phase: "idle", committedBundle: null, lastGoodBundle: null, selectedRouteId: null },
  };

  return {
    getState: store.getState,
    getInitialState: () => serverState,
    subscribe: store.subscribe,
  };
}

/** The process-wide planner session container. */
export const planningSessionStore: PlanningSessionStore = createPlanningSessionStore();
