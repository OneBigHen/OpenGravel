"use client";

import { RidePacksProvider } from "@/ui/offline/ride-packs-context";
import { createBrowserRidePackService } from "@/app/ride-pack-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlanningTelemetry } from "@/app/use-planning-telemetry";
import dynamic from "next/dynamic";
import { onDemand } from "@/ui/on-demand";
import { useRouter, useSearchParams } from "next/navigation";

// The renderer's own stylesheet (canvas positioning, attribution controls). It is
// vendored with the dependency rather than forked, so MapLibre's control layout
// keeps working across versions; OpenGravel's cartography lives in map layers and
// is unaffected by it.
//
// It is imported *here*, at the composition root, and not in `PlannerMap`: the UI
// layer may not know which renderer it is drawing with (02-ARCHITECTURE-CONTRACT
// §7, 4.0 review finding 8), and a stylesheet import is that same knowledge.
import "maplibre-gl/dist/maplibre-gl.css";

import type { BasemapMode, MapHostFactory } from "@/application/map/map-host";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { RideDocument } from "@/domain/ride/types";
import { createClientPlanningService } from "@/application/planner/client-planning-service";
import { createPlaceNameCache } from "@/application/geocoding/place-names";
import { nativeWords } from "@/infrastructure/native/native-words";
import { placeDriveTime } from "@/infrastructure/geocoding/place-drive-time";
import { createHttpPlaceSearch } from "@/application/geocoding/place-search";
import {
  prepareRecordingFromPlanner,
  RIDE_FOCUS_PATH,
  routeLineOrNull,
  startFreeRideFromPlanner,
  startBreadcrumbFromPlanner,
  ANOTHER_RIDE_OPEN,
  startRideFromHandoff,
  requestAround,
  type RideAround,
  type RideHandoffRequest,
  type RideStartOutcome,
} from "@/application/ride-session/ride-focus-handoff";
import { settleAutoStart } from "@/application/ride-session/approach-request";
import { createRideRecordingWorkflow } from "@/application/ride-session/recording-workflow";
import { createRecordingRepository } from "@/infrastructure/storage/recording-repository";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import { markRideHandoff } from "@/infrastructure/storage/ride-handoff-marker";
import { createMapLibreHost, fetchMapEngine } from "@/infrastructure/map/maplibre/host";
import { createAppPreparationProviders } from "@/app/preparation-providers";
import { createHttpPlacesSource } from "@/infrastructure/places/http-places-source";
import { createBrowserPositionSource } from "@/infrastructure/ride/browser-position-source";
import { inNativeShell, nativeShellPositionSource } from "@/infrastructure/ride/native-shell";
import { createLocalStorageBootstrapPointer } from "@/infrastructure/storage/bootstrap-pointer";
import { createLocalStoragePlaceNames } from "@/infrastructure/storage/place-name-storage";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createRideRepository } from "@/infrastructure/storage/ride-repository";
import { createRideSessionRepository } from "@/infrastructure/storage/ride-session-repository";
import { createLocalStorageRideFocusPointer } from "@/infrastructure/storage/ride-focus-pointer";
import { createLibraryService } from "@/application/library/library-service";
import type { BootstrapPointerPort } from "@/application/persistence/ride-repository";
import { forgetKeptRoute, keepPlannedRoute, takePreparedRouteOnce, takeRideToRestoreRequestOnce, withPreparedRoute } from "@/application/explore/ride-this";
import { createShareService } from "@/application/sharing/share-commands";
import { createShareRepository } from "@/infrastructure/storage/share-repository";
import { createPublishedShareRepository } from "@/infrastructure/storage/published-share-repository";
import type { AdvisorProposalClient } from "@/application/advisor/ports/advisor-proposal-client";
import { useActivityMode } from "@/ui/stores/activity-mode";
import { useDrawFromHome } from "@/ui/next/useDrawFromHome";
import { RideAdvisorProvider, type AdvisorAppliedNext } from "@/ui/planner/RideAdvisor";
import { isPlanningInFlight, nextPlacementTarget } from "@/application/planner/planner-view-model";
import { askOncePerLine, createStartWithTurns, fetchLineFacts } from "@/application/planner/start-with-turns";
import { createPlanningSessionStore } from "@/ui/stores/planning-session-store";
import { createRideDocumentStore } from "@/ui/stores/ride-document-store";
import { activeBike, createGarage, snapshotOf } from "@/application/garage/garage-model";
import { createLocalStorageGarageStorage } from "@/infrastructure/storage/garage-storage";
import type { Garage } from "@/application/garage/garage-model";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { createHomeLocationStorage } from "@/infrastructure/storage/home-location-storage";
import { createPlaceMemoryStore } from "@/infrastructure/storage/place-memory-storage";
import { OfflineAreaStore } from "@/infrastructure/offline/offline-area-store";
import { InstalledOfflineAreasProvider } from "@/ui/planner/installed-offline-areas";
import { publishTelemetryIntent } from "@/infrastructure/telemetry/browser-event-bridge";

/** Drops the on-screen keyboard before a ride opens: a focused box makes iOS keep a dead viewport over the ride. */
function blurFocusedField(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) active.blur();
}

/**
 * The browser composition root.
 *
 * This is the one place where the layers actually meet, which is why it is the
 * only module that imports concrete infrastructure into the UI: the IndexedDB ride
 * repository, the IndexedDB GeometryStore, the localStorage bootstrap pointer, the
 * MapLibre renderer factory and the renderer's stylesheet. Everything below it
 * depends on ports — the workspace on
 * `RideDocumentStore`/`PlanningSessionStore`/`GeometryStore`/`MapHostFactory`, the
 * map surface on `MapHost` — so `src/ui` can be scanned for a renderer import and
 * found clean (4.0 review findings 2 and 8).
 *
 * **One GeometryStore, two writers.** The planner writes candidate lines into it
 * and the workspace writes avoid-area polygons into it, and both must see the same
 * table: `buildProviderRequest` resolves an avoid area's handle through the very
 * same store the authoring path wrote to, which is what keeps an avoid area from
 * silently dropping out of a provider request (02 §4). The persisted adapter means
 * a reload finds the polygon the document still references.
 */
export interface PlannerClientProps {
  readonly basemap: BasemapMode;
  /** Safe, key-free runtime capability; the server never serializes credentials. */
  readonly advisorEnabled?: boolean;
  /**
   * The deployment prefix the vendored MapLibre assets are served under (4.0
   * review finding 2), resolved per request by the page.
   */
  readonly assetBasePath?: string;
  /** Injected host factory for tests; the MapLibre renderer by default. */
  readonly mapHostFactory?: MapHostFactory;
  /** The public Mapbox token the `mapbox` basemap draws with (OGV-D-265). */
  readonly mapboxToken?: string;
}

const askLineFacts = askOncePerLine((line) => fetchLineFacts(line));

// Each look is its own bundle, so nobody waits for the one they are not looking at.
// The map is the screen: its engine is on its way while the page wakes up.
fetchMapEngine();
const loadWorkspace = () => import("@/ui/planner/PlannerWorkspace").then((mod) => mod.PlannerWorkspace);
const PlannerWorkspace = dynamic(onDemand(loadWorkspace, "This screen needs a signal to open."));
const NextPlanner = dynamic(onDemand(() => import("@/ui/next/NextPlanner").then((mod) => mod.NextPlanner), "This screen needs a signal to open."));

/**
 * The planner's local history and candidate geometry must share one store. The
 * small helper keeps that requirement at the composition boundary, where it can
 * be tested with a real recorded-library round trip.
 */
export function createPlannerLibraryService(
  repository: Parameters<typeof createLibraryService>[0],
  geometryStore: GeometryStore,
) {
  return createLibraryService(repository, { geometryStore });
}

export function PlannerClient({
  basemap,
  advisorEnabled = false,
  assetBasePath,
  mapHostFactory = createMapLibreHost,
  mapboxToken,
}: PlannerClientProps) {
  const [garage, setGarage] = useState<Garage>(createGarage);
  const garageStorage = useMemo(() => createLocalStorageGarageStorage(), []);
  // What the rider downloaded, so the briefing describes this phone instead of
  // a build-time assumption. Absent where the browser has no local storage.
  const offlineRegions = useMemo(
    () => (typeof indexedDB === "undefined" ? undefined : new OfflineAreaStore()),
    [],
  );
  useEffect(() => () => offlineRegions?.close(), [offlineRegions]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setGarage(garageStorage.read());
    });
    return () => window.cancelAnimationFrame(frame);
  }, [garageStorage]);
  // The token rides into the host's creation options here, so the workspace
  // never carries it (OGV-D-265).
  const hostFactory = useMemo<MapHostFactory>(
    () =>
      mapboxToken === undefined
        ? mapHostFactory
        : (container, options) => mapHostFactory(container, { ...options, mapboxToken }),
    [mapHostFactory, mapboxToken],
  );
  const bootstrapPointer = useMemo(() => createLocalStorageBootstrapPointer(), []);
  const rideFocusPointer = useMemo(() => createLocalStorageRideFocusPointer(), []);
  const advisorClient = useMemo<AdvisorProposalClient>(() => ({
    request: (...args) => import("@/infrastructure/advisor/advisor-api-client")
      .then(({ createAdvisorApiClient }) => createAdvisorApiClient().request(...args)),
  }), []);
  const advisorPlacesSource = useMemo(
    () => createHttpPlacesSource(assetBasePath === undefined ? {} : { basePath: assetBasePath }),
    [assetBasePath],
  );
  // The repository owns the hint cache too, so deleting a ride drops a hint that
  // names it and a deleted ride cannot be recovered on the next boot.
  const repository = useMemo(
    () => createRideRepository({ bootstrapPointer }),
    [bootstrapPointer],
  );
  const geometryStore = useMemo(() => createIndexedDbGeometryStore(), []);
  const libraryService = useMemo(
    () => createPlannerLibraryService(repository, geometryStore),
    [repository, geometryStore],
  );
  const ridePacks = useMemo(() => createBrowserRidePackService(libraryService, { rides: repository, geometry: geometryStore }), [libraryService, repository, geometryStore]);
  // Weather (NWS), live traffic and local recorded-road layers for the route briefing.
  const preparationProviders = useMemo(
    () => createAppPreparationProviders(assetBasePath, {
      roadHistory: { historyReader: () => libraryService.listExploreRides() },
    }),
    [assetBasePath, libraryService],
  );
  /**
   * The share service (11.1): one bound repository and the origin the opaque
   * links are minted under, read once here — the UI never assembles either.
   */
  const shareService = useMemo(
    () =>
      createShareService({
        repository: createPublishedShareRepository(createShareRepository()),
        linkBase: typeof window === "undefined" ? "" : window.location.origin,
      }),
    [],
  );
  /**
   * Place search, dropped-pin names and "Current location" (M1). The HTTP client
   * talks to OpenGravel's own `/api/geocode`; which upstream answers is a server
   * concern. Names persist in localStorage so a reload keeps them.
   */
  const places = useMemo(() => {
    const search = createHttpPlaceSearch();
    const homeStorage = createHomeLocationStorage();
    return {
      search,
      driveTime: placeDriveTime,
      names: createPlaceNameCache({ port: search, storage: createLocalStoragePlaceNames() }),
      // In the app, the native watcher: the web view's geolocation asks a
      // second, per-site question ("localhost would like to use
      // your location") on top of the app's own grant.
      // "While Using" only: asking for "Always" at first launch, before any
      // ride, is the wrong moment (QA 2026-12-15); the ride asks when it starts.
      position: nativeShellPositionSource(globalThis, Date.now, { background: false }) ?? createBrowserPositionSource(),
      autoLocate: inNativeShell() ? ("ask" as const) : ("when-granted" as const),
      memory: createPlaceMemoryStore(),
      home: (): PlaceMatch | null => {
        const saved = homeStorage.read();
        if (saved.status !== "found") return null;
        return {
          id: "home",
          label: saved.label ?? "Home",
          name: "Home",
          context: saved.label ?? "",
          coordinate: saved.coordinate,
          provider: "home",
        };
      },
    };
  }, []);
  // A GPX or a ready-made ride is a bare line: ask for its turns and surface while it is on screen.
  const startTurns = useMemo(() => createStartWithTurns({ geometry: geometryStore, fetchFacts: askLineFacts, kept: ridePacks }), [geometryStore, ridePacks]);
  const planningSessionStore = useMemo(
    () => createPlanningSessionStore({
      // A route the rider just opened from Explore arrives as the answer it was
      // read with, so this ride starts ready instead of planning again.
      service: withPreparedRoute(
        createClientPlanningService({
          geometryStore,
          reuseRecentAnswers: true,
          localHistoryReader: () => libraryService.listExploreRides(),
        }),
        takePreparedRouteOnce(activeRideHint(bootstrapPointer)),
        { onDiverged: () => forgetKeptRoute(), measure: startTurns.measure },
      ),
    }),
    [geometryStore, libraryService, bootstrapPointer, startTurns],
  );
  usePlanningTelemetry(planningSessionStore);
  // The settled ride is kept, so reopening the app shows it again instead of
  // planning a different one.
  useEffect(() => planningSessionStore.subscribe((state) => keepPlannedRoute(state.snapshot)), [planningSessionStore]);
  useEffect(() => {
    startTurns.look(planningSessionStore.getState().snapshot);
    return planningSessionStore.subscribe((state) => startTurns.look(state.snapshot));
  }, [planningSessionStore, startTurns]);
  // A curated ride opened from the map asks for exactly one boot on that ride
  // (first-minute wow, W5); the marker is consumed here, once.
  const restoreRequest = useMemo(() => takeRideToRestoreRequestOnce(), []);
  const rideDocumentStore = useMemo(
    () =>
      createRideDocumentStore({
        repository,
        bootstrapPointer,
        restoreRideId: restoreRequest?.rideId ?? null,
        restoreMessage: restoreRequest?.message ?? null,
        openRideId: () => { const read = rideFocusPointer.read(); return read.status === "found" ? read.pointer.rideId : null; },
        newRideBike: () => snapshotOf(activeBike(garageStorage.read())),
      }),
    [repository, bootstrapPointer, restoreRequest, garageStorage, rideFocusPointer],
  );

  /**
   * The §28 handoff, composed here because it touches two things the UI layer
   * may not: durable storage (the session journal and the bootstrap pointer) and
   * the URL. The planner workspace asks for the typed `rideActions`; guided-route
   * decisions remain in `buildRideHandoff`, which is pure and tested on its own.
   */
  const router = useRouter();
  const rideSessions = useMemo(
    () => {
      const sessions = createRideSessionRepository();
      return { controller: createRideSessionController({ repository: sessions }), sessions, pointer: rideFocusPointer };
    },
    [rideFocusPointer],
  );
  /**
   * Recording is on from Start for every ride (R3-2), so the trace begins with
   * the ride itself: the Start handoff opens it here, before Ride Focus loads,
   * and the surface finds it already attached when it recovers the session.
   */
  const recordingWorkflow = useMemo(
    () => createRideRecordingWorkflow({
      session: rideSessions.controller,
      pointer: rideFocusPointer,
      recordings: createRecordingRepository(),
      library: libraryService,
    }),
    [rideSessions, rideFocusPointer, libraryService],
  );
  /**
   * An applied advisor proposal plans the ride. Once a route is drawn, the
   * answer lifecycle replans every revision itself, so this only asks for the
   * first answer, and only when the ride has the points it needs.
   */
  const planAfterAdvice = useCallback((): AdvisorAppliedNext => {
    const document = rideDocumentStore.getState().document;
    const missing = document.intent.sketch === null ? nextPlacementTarget(document) : null;
    if (missing !== null) return { kind: "needs-point", point: missing };
    const planning = planningSessionStore.getState();
    const session = planning.snapshot;
    if ((session.committedBundle ?? session.lastGoodBundle) === null && !isPlanningInFlight(session.phase)) {
      void planning.begin({ rideId: document.rideId, rideRevision: document.revision, intent: document.intent });
    }
    return { kind: "planning" };
  }, [rideDocumentStore, planningSessionStore]);

  // The pointer can outlive a finished ride; the journal's own end time decides.
  const rideInProgress = useCallback(async (rideId?: string): Promise<boolean> => {
    const read = rideSessions.pointer.read();
    if (read.status !== "found") return false;
    if (rideId !== undefined && String(read.pointer.rideId) !== rideId) return false;
    try {
      const open = (await rideSessions.sessions.listSessions()).find((row) => row.sessionId === read.pointer.sessionId);
      return open !== undefined && open.endedAt === null;
    } catch {
      return false;
    }
  }, [rideSessions]);

  const startRide = useCallback(
    async (request: RideHandoffRequest, around?: RideAround): Promise<RideStartOutcome> => {
      // The route being ridden is the one on screen: a better one that is still
      // on its way must not swap it afterwards.
      const shownRoute = planningSessionStore.getState().snapshot.selectedRouteId;
      if (shownRoute !== null) planningSessionStore.getState().selectRoute(shownRoute);
      // A session for *this* ride is resumed rather than duplicated (8 §1: one
      // physical activity). Another ride that is still open comes first: the
      // pointer holds one ride, so starting over it would strand its recording.
      const read = rideSessions.pointer.read();
      if (read.status === "found" && read.pointer.rideId !== request.rideId && (await rideInProgress())) {
        // Asked to start by itself: from here on it waits for the rider's Start.
        settleAutoStart(String(request.rideId));
        return { outcome: "rejected", sessionId: read.pointer.sessionId, message: ANOTHER_RIDE_OPEN };
      }
      const existingSessionId =
        read.status === "found" && read.pointer.rideId === request.rideId
          ? read.pointer.sessionId
          : null;
      // Never in the way of Start: it goes on while the phone checks.
      if (rideDocumentStore.getState().document.rideId === request.rideId) void rideDocumentStore.getState().ensureSaved();
      const outcome = await startRideFromHandoff({
        controller: rideSessions.controller,
        pointer: rideSessions.pointer,
        request: await startTurns.join(around === undefined ? request : requestAround(request, around,
          (await geometryStore.put({ kind: "line", coordinates: [...around.line] }, { kind: "route", now: new Date().toISOString() })).geometryRef)),
        now: new Date().toISOString(),
        existingSessionId,
        recording: recordingWorkflow,
      });
      if (outcome.outcome !== "rejected") {
        // The rider's own Start: the ride page resumes it instead of opening
        // paused as it does after a reload (ride-handoff-marker.ts).
        settleAutoStart(String(request.rideId));
        blurFocusedField();
        // A resumed session may have rerouted since this plan was drawn.
        const line = outcome.outcome === "resumed" ? null : around?.line ??
          (request.routeGeometryRef === null ? null : routeLineOrNull(planningSessionStore.getState().geometry, request.routeGeometryRef));
        markRideHandoff(Date.now(), line === null ? null : { sessionId: outcome.sessionId, line });
        publishTelemetryIntent(existingSessionId === null ? "ride_started" : "ride_resumed", existingSessionId === null ? { source: "rider" } : {});
        router.push(RIDE_FOCUS_PATH);
      }
      return outcome;
    },
    [geometryStore, planningSessionStore, recordingWorkflow, rideDocumentStore, rideInProgress, rideSessions, router, startTurns],
  );
  const recordRide = useCallback(
    async (document: RideDocument) => {
      const outcome = await prepareRecordingFromPlanner({
        document,
        rides: repository,
        writerToken: globalThis.crypto.randomUUID(),
      });
      if (outcome.outcome === "ready") {
        publishTelemetryIntent("ride_started", { source: "rider" });
        router.push(
          `${RIDE_FOCUS_PATH}?record=1&rideId=${encodeURIComponent(document.rideId)}&revision=${document.revision}`,
        );
      }
      return outcome;
    },
    [repository, router],
  );
  const startFreeRide = useCallback(
    async (document: RideDocument): Promise<RideStartOutcome> => {
      const outcome = await startFreeRideFromPlanner({
        controller: rideSessions.controller,
        pointer: rideSessions.pointer,
        document,
        rides: repository,
        writerToken: globalThis.crypto.randomUUID(),
        now: new Date().toISOString(),
        recording: createRideRecordingWorkflow({
          session: rideSessions.controller,
          pointer: rideSessions.pointer,
          recordings: createRecordingRepository(),
          library: libraryService,
        }),
      });
      if (outcome.outcome !== "rejected") {
        blurFocusedField();
        markRideHandoff();
        publishTelemetryIntent("ride_started", { source: "system-location" });
        router.push(RIDE_FOCUS_PATH);
      } else if (outcome.sessionId !== null) {
        // A ride that is still recording: Free Ride means "keep riding", so
        // open that ride and resume it rather than showing a refusal.
        blurFocusedField();
        markRideHandoff();
        router.push(RIDE_FOCUS_PATH);
      }
      return outcome;
    },
    [repository, rideSessions, router, libraryService],
  );
  const startBreadcrumb = useCallback(async (document: RideDocument): Promise<RideStartOutcome> => {
    const outcome = await startBreadcrumbFromPlanner({ document, rides: repository, geometry: geometryStore, controller: rideSessions.controller, pointer: rideSessions.pointer, now: new Date().toISOString(), recording: recordingWorkflow });
    if (outcome.outcome !== "rejected") { blurFocusedField(); markRideHandoff(); router.push(RIDE_FOCUS_PATH); }
    return outcome;
  }, [repository, geometryStore, rideSessions, router, recordingWorkflow]);

  const backToRide = useCallback((): void => {
    blurFocusedField();
    markRideHandoff();
    router.push(RIDE_FOCUS_PATH);
  }, [router]);

  const rideActions = useMemo(
    () => ({ start: startRide, backToRide, record: recordRide, freeRide: startFreeRide, startBreadcrumb, inProgress: rideInProgress }),
    [startRide, backToRide, recordRide, startFreeRide, startBreadcrumb, rideInProgress],
  );
  const rideWords = useMemo(() => nativeWords(), []);
  // The home. Hikes stay on the planner before it, and so
  // does anything the new home hands over (stops, drawing) until the rider is done.
  const hiking = useActivityMode() === "hike";
  const next = !hiking;
  const [editing, setPlannerUp] = useState(false);
  // The home stays up until the planner is really here: with no signal on a first visit it may not come.
  const [noPlanner, setNoPlanner] = useState(false);
  const setEditing = useCallback((on: boolean): void => { setPlannerUp(on); if (!on) keepPlannerAddress(false); }, []);
  // The planner has an address, so a page the phone closed or reloaded mid-change comes back to the same place.
  const edit = useCallback((): void => {
    setNoPlanner(false);
    loadWorkspace().then(() => { setPlannerUp(true); keepPlannerAddress(true); }, () => setNoPlanner(true));
  }, []);
  // Ride in the menu, or Back, changes the address on the same page: what is on screen follows it.
  const addressed = useSearchParams().has(EDIT_PARAM);
  const wasAddressed = useRef(false);
  useEffect(() => {
    if (addressed === wasAddressed.current) return;
    wasAddressed.current = addressed;
    queueMicrotask(() => { if (addressed) edit(); else setPlannerUp(false); });
  }, [addressed, edit]);
  const { draw, penOut } = useDrawFromHome({ rideDocumentStore, planningSessionStore, riding: rideInProgress, open: loadWorkspace, setEditing, onNoPlanner: setNoPlanner });
  // The old planner is a second away, not in everyone's first download; fetched once the home is up, so it is there with no signal too.
  useEffect(() => { const timer = window.setTimeout(() => { loadWorkspace().catch(() => undefined); }, 4_000); return () => window.clearTimeout(timer); }, []);
  // One set of props for both faces of the planner: they draw the same ride.
  const planner = {
    ...(mapboxToken === undefined ? {} : { mapboxToken }),
    rideDocumentStore,
    planningSessionStore,
    geometryStore,
    places,
    preparationProviders,
    bikes: garage.bikes,
    libraryService,
    shareService,
    basemap,
    mapHostFactory: hostFactory,
    rideActions,
    ...(assetBasePath === undefined ? {} : { assetBasePath }),
  };

  return (
    <RideAdvisorProvider
      enabled={advisorEnabled}
      store={rideDocumentStore}
      client={advisorClient}
      planningStore={planningSessionStore}
      placesSource={advisorPlacesSource}
      onApplied={planAfterAdvice}
    >
      <InstalledOfflineAreasProvider regions={offlineRegions}>
        <RidePacksProvider value={ridePacks}>
          {next && !editing ? (
            <NextPlanner {...planner} rideWords={rideWords} onEdit={edit} onDraw={draw} />
          ) : (
            <PlannerWorkspace {...planner} />
          )}
          {next && !editing && noPlanner ? <button type="button" className="og-next-return" role="alert" onClick={edit}>That needs a signal the first time. Try again</button> : null}
          {next && editing && !penOut ? <button type="button" className="og-next-return" data-testid="next-return" onClick={() => setEditing(false)}>Done, show my ride</button> : null}
        </RidePacksProvider>
      </InstalledOfflineAreasProvider>
    </RideAdvisorProvider>
  );
}

/** `/?edit` opens the planner itself: stops, drawing, every setting. */
const EDIT_PARAM = "edit";

/** Puts the planner's address on this page, or takes it off, leaving the rest of the link alone. */
function keepPlannerAddress(on: boolean): void {
  const url = new URL(window.location.href);
  if (url.pathname !== "/" || url.searchParams.has(EDIT_PARAM) === on) return;
  if (on) url.searchParams.set(EDIT_PARAM, ""); else url.searchParams.delete(EDIT_PARAM);
  // `null`: Next keeps its own state and hears about the change.
  window.history.replaceState(null, "", url);
}

/** The ride the planner is about to restore, from the cached pointer, if any. */
function activeRideHint(pointer: BootstrapPointerPort): string | null {
  const read = pointer.read();
  return read.status === "found" ? read.hint.rideId : null;
}
