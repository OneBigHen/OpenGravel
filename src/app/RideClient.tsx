"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
// The renderer's own stylesheet, imported at the composition root exactly as the
// planner does: the UI layer may not know which renderer it draws with
// (02-ARCHITECTURE-CONTRACT §7, 4.0 review finding 8).
import "maplibre-gl/dist/maplibre-gl.css";

import type { BasemapMode, MapHostFactory } from "@/application/map/map-host";
import type { LaneApproach } from "@/application/water/lanes";
import { createHttpPlaceSearch } from "@/application/geocoding/place-search";
import { createRideSessionController } from "@/application/ride-session/ride-session-controller";
import { createClientRouteCandidateProvider } from "@/application/planner/client-planning-service";
import { createRideNavigationEngine, type ResolvedNavigationRoute } from "@/application/ride-session/navigation-engine";
import { guidedNativeNavigationPayload } from "@/application/ride-session/native-navigation-contract";
import type { PositionSource } from "@/application/ride-session/position-pipeline";
import { nativeNavigationBridge } from "@/infrastructure/native/ferrostar-bridge";
import { nativeListen } from "@/infrastructure/native/native-listen";
import { createFerrostarPositionSource } from "@/infrastructure/native/ferrostar-position-source";
import { buildGuidedNavigationRoute } from "@/application/ride-session/navigation-route";
import { saveBacktrack } from "@/application/breadcrumb/backtrack";
import { createBrowserMiles } from "@/app/miles-client";
import { cachedTown, recapRoads } from "@/application/ride-metrics/recap-evidence";
import { createLocalStoragePlaceNames } from "@/infrastructure/storage/place-name-storage";
import { createRideRecordingWorkflow } from "@/application/ride-session/recording-workflow";
import { createFreeRideTelemetry, recordingPositionFromFix } from "@/application/ride-session/free-ride-telemetry";
import { createGuidedReroutePlanner } from "@/application/ride-session/guided-reroute";
import { createWaysOff } from "@/application/ride-session/ways-off";
import { createLiveActivitySync, type LiveActivityInput } from "@/application/native/live-activity";
import { followingManeuverOf, liveManeuverOf } from "@/application/ride-session/ride-focus-view-model";
import { haptic } from "@/infrastructure/native/native-feel";
import { createClientFreeRideServices } from "@/application/free-ride/client-services";
import { createGoodRoadsAround } from "@/application/free-ride/good-roads-around";
import { parseOfferCatalog } from "@/application/free-ride/ride-offers";
import {
  deriveLiveSuggestionWorkload,
  evaluateLiveSuggestion,
} from "@/application/free-ride/live-suggestions";
import { personalRideHistory } from "@/application/roads/personal-road-history";
import { createLibraryService } from "@/application/library/library-service";
import { createBrowserPositionSource } from "@/infrastructure/ride/browser-position-source";
import { createBrowserSpeech } from "@/infrastructure/ride/browser-speech";
import { createCurveVoiceCache } from "@/application/ride-session/curves-ahead";
import { readRideHidden } from "@/application/ride-session/ride-shown";
import type { RideVoices } from "@/application/ride-session/voice-choice";
import { createSkyMemory } from "@/application/ride-ahead/sky";
import { loadDeviceVoices } from "@/infrastructure/ride/device-voices";
import { createGlareVoiceCache } from "@/application/ride-session/glare-ahead";
import { createSurfaceVoiceCache, type SurfaceVoice } from "@/application/ride-session/surface-ahead";
import { isVoiceMuted, speechOnScreen, mutableSpeech, subscribeVoiceMuted } from "@/application/ride-session/voice-mute";
import { readNavScreen } from "@/ui/navigation/nav-screen";
import { LIVE_ACTIVITY_CHANGE_EVENT, readLiveActivityEnabled } from "@/ui/navigation/live-activity-setting";
import { getActivityMode } from "@/application/map/activity-mode";
import { nativeShellLiveActivity } from "@/infrastructure/native/live-activity-bridge";
import {
  inNativeShell,
  nativeShellPositionSource,
  nativeShellSpeech,
  withTurnAlerts,
} from "@/infrastructure/ride/native-shell";
import { createBrowserRideEnvironment } from "@/infrastructure/ride/browser-ride-environment";
import { createBrowserLeanMotion } from "@/infrastructure/motion/browser-lean-motion";
import { createBrowserRideSafety } from "@/infrastructure/live/browser-ride-safety";
import { createFixturePositionSource } from "@/infrastructure/ride/fixture-position-source";
import { createRideProgressStorage } from "@/infrastructure/storage/ride-progress-storage";
import { consumeRideHandoff, peekRideHandoff, rideHandoffPreview } from "@/infrastructure/storage/ride-handoff-marker";
import { createMapLibreHost } from "@/infrastructure/map/maplibre/host";
import { createHttpPlacesSource } from "@/infrastructure/places/http-places-source";
import { createHttpMapLayersSource } from "@/infrastructure/map-layers/http-map-layers-source";
import { createRoadHistoryMapLayersSource } from "@/application/map-layers/road-history";
import { createHttpDiscoverSource } from "@/infrastructure/discover/http-discover-source";
import { createKeptRoadReader } from "@/ui/ride/useKeptRoad";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createRideSessionRepository } from "@/infrastructure/storage/ride-session-repository";
import { createRecordingRepository } from "@/infrastructure/storage/recording-repository";
import { createRideRepository } from "@/infrastructure/storage/ride-repository";
import { createHomeLocationStorage } from "@/infrastructure/storage/home-location-storage";
import { unknownEvidence } from "@/domain/evidence/types";
import { speedLimitAt } from "@/domain/route/types";
import { createLocalStorageRideFocusPointer } from "@/infrastructure/storage/ride-focus-pointer";
import { createLocalStorageFreeRideTelemetry, GUIDED_RIDE_TELEMETRY_STORAGE_KEY } from "@/infrastructure/storage/free-ride-telemetry-storage";
import { createLocalStorageRiderSettings } from "@/infrastructure/storage/rider-settings-storage";
import { createLocalStorageGarageStorage } from "@/infrastructure/storage/garage-storage";
import { activeBike } from "@/application/garage/garage-model";
import { usableRangeMiles } from "@/application/ride-session/fuel-ahead";
import { createRideFocusStore } from "@/ui/stores/ride-focus-store";
import type { RideId } from "@/domain/ride/ids";
import { RideFocus } from "@/ui/ride/RideFocus";
import { nativeSpotifyPlayer } from "@/infrastructure/native/spotify-bridge";
import { RideInstallHint } from "@/ui/ride/RideInstallHint";
import { createBrowserRidePackService } from "@/app/ride-pack-client";
import { createWebSpotifyPlayer } from "@/infrastructure/spotify/web-spotify-player";

/**
 * The Ride Focus composition root (02-ARCHITECTURE-CONTRACT §7, §17;
 * 08-RIDE-NAVIGATION-AND-FREE-RIDE §2, §13).
 *
 * This is the one place where the surface, the session controller, the durable
 * journal, the persisted geometry and the browser's device APIs actually meet.
 * Everything below it depends on ports, so `src/ui` stays free of IndexedDB,
 * MapLibre and `navigator` (the architecture scanner enforces the renderer half).
 *
 * The store is built once per mounted surface and its lifecycle is the effect's:
 * `start()` owns the clock, the wake lock and the environment adapter, `stop()`
 * releases them. React's StrictMode mounts, unmounts and remounts effects, so
 * both halves have to be re-entrant rather than one-way — see the store's own
 * note. Nothing is set into React state from the effect: an effect that both
 * creates the store and renders it would cascade a second render before the
 * first had painted.
 */

export interface RideClientProps {
  readonly basemap: BasemapMode;
  /** The deployment prefix the vendored renderer assets are served under. */
  readonly assetBasePath?: string;
  /** Injected host factory for tests; the MapLibre renderer by default. */
  readonly mapHostFactory?: MapHostFactory;
  /** The public Mapbox token the `mapbox` basemap draws with (OGV-D-265). */
  readonly mapboxToken?: string;
  /**
   * Feeds fixture position fixes into the session. Set only by a deployment that
   * asked for it (`NEXT_PUBLIC_OGV_RIDE_FIXTURE=1`), because the real position
   * pipeline is the navigation engine's and this adapter exists so the browser
   * gate and the QA capture can exercise controls that require a fix.
   */
  readonly fixturePosition?: boolean;
}

/**
 * Screenshot tests ask the fixture rider to hold still after a few fixes, and
 * wait for `data-ride-fixture="held"` on the page before they take the picture.
 */
function fixtureHold(): { readonly maxFixes?: number; readonly onHold?: () => void } {
  try {
    const value = Number(window.localStorage.getItem("og.rideFixture.maxFixes"));
    if (!Number.isInteger(value) || value <= 0) return {};
    return {
      maxFixes: value,
      onHold: () => {
        document.documentElement.dataset.rideFixture = "held";
      },
    };
  } catch {
    return {};
  }
}

function clearRecordingStartIntentFromUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("record");
  url.searchParams.delete("rideId");
  url.searchParams.delete("revision");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/** The app is what the rider is looking at: not locked, not behind another app. */
const onScreen = (): boolean => document.visibilityState !== "hidden";

export function RideClient({
  basemap,
  assetBasePath,
  mapHostFactory = createMapLibreHost,
  mapboxToken,
  fixturePosition = false,
}: RideClientProps) {
  const hostFactory = useMemo<MapHostFactory>(
    () =>
      mapboxToken === undefined
        ? mapHostFactory
        : (container, options) => mapHostFactory(container, { ...options, mapboxToken }),
    [mapHostFactory, mapboxToken],
  );
  const placesSource = useMemo(
    () => createHttpPlacesSource({ basePath: assetBasePath }),
    [assetBasePath],
  );
  // The ride sheet's "search along this ride" is the app's own place search, the
  // same HTTP client the planner calls: which upstream answers is a server
  // concern, and an unavailable one is one quiet line in the sheet.
  const placeSearch = useMemo(() => createHttpPlaceSearch(), []);
  const listen = useMemo(() => nativeListen(), []);
  const discoverSource = useMemo(
    () => createHttpDiscoverSource({ basePath: assetBasePath }),
    [assetBasePath],
  );
  // Native plugins are intentionally discovered after hydration. A native
  // Capacitor global exists in the client shell but not in the server render;
  // creating the player during render would make the first trees differ.
  const [spotifyPlayer, setSpotifyPlayer] = useState<ReturnType<typeof nativeSpotifyPlayer>>();
  useEffect(() => {
    let cancelled = false;
    let player: ReturnType<typeof nativeSpotifyPlayer>;
    const initialize = async (): Promise<void> => {
      // Let hydration finish before discovering the native Capacitor global.
      await Promise.resolve();
      if (cancelled) return;
      player = nativeSpotifyPlayer() ?? createWebSpotifyPlayer();
      if (cancelled) {
        player?.dispose();
        return;
      }
      setSpotifyPlayer(player);
    };
    void initialize();
    return () => {
      cancelled = true;
      player?.dispose();
    };
  }, []);
  const crashMotion = useMemo(() => createBrowserLeanMotion(), []);
  const syncMotionRef = useRef<() => void>(() => undefined);
  // The ride screen finds the lanes; the voice says them. Kept with the route they are along, so a new one never gets the old lanes.
  const lanesRef = useRef<{ readonly routeId: string; readonly lanes: readonly LaneApproach[] } | null>(null);
  const keepLanes = useCallback((routeId: string, lanes: readonly LaneApproach[]): void => { lanesRef.current = { routeId, lanes }; }, []);
  const sky = useMemo(() => createSkyMemory(), []);
  const voices = useMemo((): RideVoices => ({
    list: () => loadDeviceVoices(),
    hear: () => { void Promise.resolve((nativeShellSpeech() ?? createBrowserSpeech())?.speakText?.("In half a mile, turn left onto Ridge Road.")).catch(() => undefined); },
    onPhone: inNativeShell(),
  }), []);
  // The best voice on the device is found before the first turn, and again after a trip to the phone's settings.
  useEffect(() => {
    const load = (): void => { if (onScreen()) void loadDeviceVoices(); };
    load();
    document.addEventListener("visibilitychange", load);
    window.speechSynthesis?.addEventListener?.("voiceschanged", load);
    return () => {
      document.removeEventListener("visibilitychange", load);
      window.speechSynthesis?.removeEventListener?.("voiceschanged", load);
    };
  }, []);
  const requestMotion = useCallback(async () => {
    const answer = await crashMotion.requestPermission();
    // Permission can arrive after the share started: subscribe now.
    syncMotionRef.current();
    return answer;
  }, [crashMotion]);
  const pointer = useMemo(() => createLocalStorageRideFocusPointer(), []);
  const [openingLine, setOpeningLine] = useState(() => {
    const hint = pointer.read();
    return hint.status === "found" ? rideHandoffPreview(hint.pointer.sessionId) : null;
  });
  const homeLocation = useMemo(() => createHomeLocationStorage(), []);
  const localRoads = useMemo(() => recapRoads(), []);
  const { store, rides, library, milesFor, activitySync, safety } = useMemo(() => {
    // The ride on the Lock Screen and Dynamic Island, inside the iOS app only.
    const rideActivity = nativeShellLiveActivity();
    const activitySync = rideActivity === undefined ? null : createLiveActivitySync(rideActivity, { enabled: readLiveActivityEnabled });
    const geometry = createIndexedDbGeometryStore();
    const rides = createRideRepository();
    const sessions = createRideSessionController({
      repository: createRideSessionRepository(),
    });
    const routePresentation = () => {
      const live = sessions.routePresentation();
      if (live !== undefined) return live;
      const hint = pointer.read();
      return hint.status === "found" && hint.pointer.sessionId === sessions.snapshot()?.sessionId ? hint.pointer : undefined;
    };
    const library = createLibraryService(rides, { geometryStore: geometry });
    const recording = createRideRecordingWorkflow({
      localHighlights: trace => ({
        road: localRoads.best(trace),
        town: trace[0] ? cachedTown(trace[0], createLocalStoragePlaceNames().load()) : null,
        endTown: trace.length > 1 ? cachedTown(trace.at(-1)!, createLocalStoragePlaceNames().load()) : null,
      }),
      plannedLine: () => store.getState().routeLine,
      session: sessions,
      pointer,
      recordings: createRecordingRepository(),
      library,
    });
    // Moving time and max speed for a Free Ride that records nothing, kept with the session across a reload.
    const freeRideTelemetry = createFreeRideTelemetry({ storage: createLocalStorageFreeRideTelemetry() });
    const guidedRideTelemetry = createFreeRideTelemetry({ starts: "any-ride", storage: createLocalStorageFreeRideTelemetry(undefined, GUIDED_RIDE_TELEMETRY_STORAGE_KEY) });
    const { suggestionQuery, returnPlanner } = createClientFreeRideServices({
      rides,
      geometry,
      providerFactory: createClientRouteCandidateProvider,
      rideHistory: async () => {
        const entries = await library.listExploreRides?.() ?? [];
        return personalRideHistory(entries);
      },
      goodRoads: createGoodRoadsAround(createHttpMapLayersSource(assetBasePath === undefined ? {} : { basePath: assetBasePath })),
    });
    // Its own planner: measuring the way home must never cancel one the rider asked for.
    const { returnPlanner: wayHomePlanner } = createClientFreeRideServices({ rides, geometry, providerFactory: createClientRouteCandidateProvider });
    const evaluateSuggestion = (
      navigation: NonNullable<ReturnType<typeof sessions.navigationState>>,
      lastSuggestionAt: string | null,
      signal: AbortSignal,
    ) => evaluateLiveSuggestion({
      navigation,
      workload: deriveLiveSuggestionWorkload(navigation),
      now: new Date().toISOString(),
      lastSuggestionAt,
    }, {
      port: {
        propose: (_input, requestSignal) => suggestionQuery.propose(navigation, requestSignal),
      },
      evidence: {
        assess: async (candidate) => candidate.evidence ?? {
          roadCharacterFit: unknownEvidence<number>("Road character evidence is unknown."),
          surfaceFit: unknownEvidence<number>("Surface evidence is unknown."),
          novelty: unknownEvidence<number>("Ride history evidence is unknown."),
        },
      },
      policy: { minimumMovingSpeedMps: 2, maximumAheadDeltaDegrees: 115, cooldownMs: 45_000 },
    }, signal);
    // Free Ride opportunities speak through the same voice as turns, and fall
    // silent with it when the rider mutes (COPILOT §6).
    const opportunityVoice = (() => {
      const port = nativeShellSpeech() ?? createBrowserSpeech();
      return port === undefined ? undefined : mutableSpeech(port);
    })();
    // A phone with no working voice stays quiet: the card still says it (QA 2026-12-22).
    const sayAside = (text: string): void => { void Promise.resolve(opportunityVoice?.speakText?.(text)).catch(() => undefined); };
    // Live location sharing and crash detection (Follow my ride). The saved
    // link is restored after mount (the server render cannot see it).
    const safety = createBrowserRideSafety((text) => {
      sayAside(text);
      haptic("heavy");
    });
    const riderSettings = createLocalStorageRiderSettings();
    const surfaceVoiceFor = createSurfaceVoiceCache(() => riderSettings.read().units);
    const curveVoiceFor = createCurveVoiceCache(() => riderSettings.read().units);
    const glareVoiceFor = createGlareVoiceCache();
    const progressMemory = createRideProgressStorage();
    const store = createRideFocusStore({
      progressMemory,
      controller: sessions,
      announceOpportunity: sayAside,
      feelOpportunity: (kind) => haptic(kind === "opportunity" ? "medium" : "success"),
      environment: () => createBrowserRideEnvironment({ nativeLocation: nativeShellPositionSource() !== undefined }),
      motion: () => createBrowserLeanMotion(),
      pointer,
      riderSettings,
      freeRideTelemetry,
      guidedRideTelemetry,
      recording,
      saveBacktrack: (input) => saveBacktrack({ ...input, rides, geometry }),
      saveSuggestionLine: async (line) => (await geometry.put({ kind: "line", coordinates: [...line] }, { kind: "route" })).geometryRef,
      saveFreeRideSummary: async ({ state, telemetry, acceptedGeometryRefs }) => {
        const loaded = await rides.loadRide(state.plan.rideId);
        if (loaded === null || !loaded.ok) throw new Error("The ride document is unavailable.");
        return library.saveFreeRideSummary({ document: loaded.document, sessionId: state.sessionId, telemetry, acceptedGeometryRefs });
      },
      evaluateLiveSuggestion: evaluateSuggestion,
      returnPlanner,
      estimateWayHome: (input) => getActivityMode() === "hike" ? Promise.resolve(null) : wayHomePlanner.estimate(input),
      reroutePlanner: createGuidedReroutePlanner({
        rides,
        geometry,
        provider: createClientRouteCandidateProvider(),
      }),
      readRideStops: async (rideId) => {
        const loaded = await rides.loadRide(rideId);
        return loaded !== null && loaded.ok ? loaded.document.intent.stops : null;
      },
      // Its own provider: looking ahead must never cancel a reroute.
      waysOff: createWaysOff({ rides, geometry, provider: createClientRouteCandidateProvider() }),
      // Free Ride offers (#14): shared routes within a ride of here.
      rideOffers: true,
      loadOfferCatalog: async (near, signal) => {
        const response = await fetch(
          `/api/catalog?near=${near.lat.toFixed(4)},${near.lon.toFixed(4)}&radiusMiles=25`,
          { signal },
        );
        return response.ok ? parseOfferCatalog(await response.json()) : [];
      },
      readSavedHome: () => {
        const saved = homeLocation.read();
        return saved.status === "found" ? saved.coordinate : null;
      },
      readRouteLine: async (ref) => {
        const record = await geometry.get(ref);
        return record?.payload.kind === "line" ? record.payload.coordinates : null;
      },
      createNavigationEngine: (state, routeLine, routeStartsHere) => {
        const activity = state.activity === "paused" ? state.resumeActivity : state.activity;
        let route: ResolvedNavigationRoute | null = null;
        let announceSurface: SurfaceVoice | undefined;
        const routeFacts = routePresentation();
        if (activity === "guided" && state.plan.route !== null && routeLine.length >= 2) {
          route = buildGuidedNavigationRoute(state.plan.route, routeLine, routeFacts?.instructions ?? []);
          const runs = routeFacts?.surfaceRuns;
          if (runs !== undefined) {
            const { routeId, planningGeneration } = state.plan.route;
            announceSurface = surfaceVoiceFor(JSON.stringify([state.sessionId, routeId, planningGeneration]), runs);
          }
          // "Tight right in 300 feet": bends measured from the route's own line,
          // spoken through the same queue as the surface (turns still come first).
          const { routeId, planningGeneration } = state.plan.route;
          const curves = curveVoiceFor(
            JSON.stringify([state.sessionId, routeId, planningGeneration]),
            routeLine,
            // The same turns the card leaves bends to: not "continue" or the finish.
            (route.maneuvers ?? []).filter((maneuver) => maneuver.kind !== "continue" && maneuver.kind !== "arrive")
              .map((maneuver) => maneuver.atDistanceMeters),
          );
          // "Low sun in your eyes in about a minute": the real sun against the
          // road ahead, at the route's own pace.
          const duration = routeFacts?.routeDurationSeconds;
          const glare = duration === undefined || !(duration > 0)
            ? undefined
            : glareVoiceFor(JSON.stringify([state.sessionId, routeId, planningGeneration]), routeLine, duration, sky.sunShows);
          const surface = announceSurface;
          // One sentence slot: a bend (nearer, and time-critical) goes first,
          // then the low sun; the surface line waits for the next fix rather
          // than evicting either.
          announceSurface = async (progress, speech) => {
            const hidden = readRideHidden();
            if (!hidden.has("say-bends") && await curves(progress, speech)) return;
            if (glare !== undefined && !hidden.has("say-sun") && await glare(progress, speech)) return;
            if (!hidden.has("say-surface")) await surface?.(progress, speech);
          };
        } else if (activity === "track" && routeLine.length >= 2) {
          route = { mode: "track", geometry: routeLine };
        }
        // In the app, Ferrostar navigates a guided ride natively (F2): it owns
        // GPS, turn timing and the voice; its fixes still feed this session,
        // its progress and the recording through the one position pipeline.
        const nativeNavigation = route?.mode === "guided" ? nativeNavigationBridge() : undefined;
        let nativeSource: PositionSource | null = null;
        // On our own ride screen our voice reads the turns, with the lanes, the
        // bends and the turn after; Ferrostar's takes over while the phone is
        // locked or another app is in front, where a page may be put to sleep.
        const port = nativeShellSpeech() ?? createBrowserSpeech();
        let nativeRuns = true;
        const nativeScreen = readNavScreen() === "native";
        const oursSpeaks = (): boolean => !nativeRuns || (!nativeScreen && port !== undefined && onScreen());
        if (nativeNavigation !== undefined && route !== null) {
          try {
            nativeSource = createFerrostarPositionSource({
              bridge: nativeNavigation,
              payload: guidedNativeNavigationPayload(
                route,
                routeFacts?.routeDurationSeconds,
              ),
              simulate: fixturePosition,
              presentation: nativeScreen ? "native" : "headless",
              voiceMute: {
                read: () => isVoiceMuted() || oursSpeaks(),
                subscribe: (listener) => {
                  const stop = subscribeVoiceMuted(listener);
                  document.addEventListener("visibilitychange", listener);
                  return () => { stop(); document.removeEventListener("visibilitychange", listener); };
                },
              },
              onRefused: () => { nativeRuns = false; },
              fallback: nativeShellPositionSource() ?? createBrowserPositionSource(),
              // Closing the native screen pauses the ride; Resume reopens it.
              onNativeEnded: (reason) => {
                if (reason === "exit") void store.getState().pause();
              },
            });
          } catch {
            // A route the native contract refuses rides on the web engine.
            nativeSource = null;
          }
        }
        const spoken = port === undefined || nativeSource === null ? port : speechOnScreen(port, oursSpeaks);
        const voice = spoken === undefined ? undefined : mutableSpeech(spoken);
        // In the app, a spoken turn is also felt (a firm tap) and lights the
        // Lock Screen, as Apple Maps does.
        const speech = !inNativeShell()
          ? voice
          : withTurnAlerts(voice, (title, body) => {
              haptic("heavy");
              activitySync?.alert({ title, body });
            });
        const navigationEngine = createRideNavigationEngine({
          session: sessions,
          routeStartsHere,
          progressMemory,
          ...(speech === undefined ? {} : { speech }),
          ...(announceSurface === undefined ? {} : { surfaceVoice: announceSurface }),
          lanesOf: (routeId) => (lanesRef.current?.routeId === routeId && !readRideHidden().has("lanes") ? lanesRef.current.lanes : undefined),
          route,
          positionSource: nativeSource ?? (fixturePosition
            ? createFixturePositionSource({
                browserSource: createBrowserPositionSource(),
                routeLine: () => routeLine,
                ...fixtureHold(),
              })
            : nativeShellPositionSource() ?? createBrowserPositionSource()),
          onSessionFix: (fix, appliedState) => {
            freeRideTelemetry.accept(fix, appliedState);
            guidedRideTelemetry.accept(fix, appliedState);
            safety.acceptFix({
              atMs: Date.parse(fix.observedAt),
              lat: fix.coordinate.lat,
              lon: fix.coordinate.lon,
              speedMps: fix.speedMps,
              headingDeg: fix.headingDegrees,
              accuracyM: fix.accuracyMeters,
            });
          },
          onAcceptedFix: async (fix, appliedState) => {
            if (appliedState.recordingId === null) return;
            // Raw device values only: a derived speed is recomputed by the
            // recording's own filter, never stored as if the device said it.
            const result = await recording.append(recordingPositionFromFix(fix, appliedState.pausedDurationMs));
            if (result.outcome === "accepted") store.getState().acceptRecordedPoint(fix.coordinate);
          },
        });
        return navigationEngine;
      },
      telemetryFromEngine: (engine, instant) => {
        const frame = engine.snapshot().frame;
        if (frame === null) return null;
        const routeFacts = routePresentation();
        const routeDurationSeconds = routeFacts?.routeDurationSeconds;
        const speedLimitKmh = speedLimitAt(routeFacts?.speedLimits, frame.segmentIndex);
        const remainingDurationSeconds =
          routeDurationSeconds === undefined
            ? null
            : Math.max(0, Math.round(routeDurationSeconds * (1 - frame.routeProgress)));
        return {
          routeProgress: frame.routeProgress,
          remainingDistanceMeters: frame.distanceRemainingMeters,
          remainingDurationSeconds,
          etaIso:
            remainingDurationSeconds === null
              ? null
              : new Date(Date.parse(instant) + remainingDurationSeconds * 1_000).toISOString(),
          speedLimitKmh,
          liveManeuver: liveManeuverOf(frame),
          distanceFromRouteMeters: frame.distanceFromRouteMeters,
          ridingBackMeters: frame.ridingBackMeters,
          followingManeuver: followingManeuverOf(frame),
        };
      },
    });
    return { rides, store, library, milesFor: createBrowserMiles(library, geometry), activitySync, safety };
  }, [assetBasePath, fixturePosition, homeLocation, pointer, localRoads]);

  useEffect(() => {
    safety.restore();
    // Motion feeds crash detection only while a live link is shared.
    let stopMotion: (() => void) | null = null;
    const syncMotion = (): void => {
      const sharing = safety.snapshot().live.status === "sharing";
      if (sharing && stopMotion === null && crashMotion.permission() === "granted") {
        stopMotion = crashMotion.subscribe((g, atMs) => safety.acceptMotion({ atMs, x: g.x, y: g.y, z: g.z }));
      } else if (!sharing && stopMotion !== null) {
        stopMotion();
        stopMotion = null;
      }
    };
    syncMotionRef.current = syncMotion;
    syncMotion();
    const unsubscribe = safety.subscribe(syncMotion);
    return () => {
      unsubscribe();
      stopMotion?.();
      syncMotionRef.current = () => undefined;
      safety.suspend();
    };
  }, [crashMotion, safety]);

  const mapLayersSource = useMemo(
    () => localRoads.observe(createRoadHistoryMapLayersSource(
      createHttpMapLayersSource(assetBasePath === undefined ? {} : { basePath: assetBasePath }),
      { historyReader: () => library.listExploreRides() },
    )),
    [assetBasePath, library, localRoads],
  );

  /*
    The active bike's usable range for the ride sheet's "next gas" line. The
    garage is device storage, so it is read after mount: the first render has no
    range (and says nothing it cannot measure) instead of a value that differs
    between the server and the phone.
  */
  const garageStorage = useMemo(() => createLocalStorageGarageStorage(), []);
  // Kept rides (R3-7): read only here, to say "No signal, kept ride" truthfully.
  const ridePacks = useMemo(() => createBrowserRidePackService(), []);
  const readKeptRoad = useMemo(() => createKeptRoadReader(rides, createIndexedDbGeometryStore()), [rides]);
  const [usableFuelRange, setUsableFuelRange] = useState<number | null>(null);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const bike = activeBike(garageStorage.read());
      setUsableFuelRange(usableRangeMiles(bike.fuelRangeMiles, bike.reserveMiles));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [garageStorage]);

  useEffect(() => {
    if (activitySync === null) return;
    const input = (state: ReturnType<typeof store.getState>): LiveActivityInput => ({
      viewModel: state.viewModel,
      navigation: state.navigation,
      breadcrumbWaypoints: state.breadcrumbWaypoints,
      hiking: getActivityMode() === "hike",
    });
    activitySync.sync(input(store.getState()));
    const unsubscribe = store.subscribe((state) => activitySync.sync(input(state)));
    // The rider turning the switch off ends it now, not at the next fix.
    const onSetting = (): void => activitySync.sync(input(store.getState()));
    window.addEventListener(LIVE_ACTIVITY_CHANGE_EVENT, onSetting);
    return () => {
      unsubscribe();
      window.removeEventListener(LIVE_ACTIVITY_CHANGE_EVENT, onSetting);
      activitySync.dispose();
    };
  }, [store, activitySync]);

  /*
    The home-screen hint is a first-visit aside, not part of a ride. It used to
    open over the live map for the ride's first 10 s, where it covered the strip
    a mounted phone is read through; it is only offered while no ride is open.
  */
  const rideOpen = useStore(store, (state) => state.status === "ready");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (typeof window === "undefined") return;
      const parameters = new URLSearchParams(window.location.search);
      // Just handed off from Start ride: start guiding now. A reload finds no
      // fresh mark and stays paused (8 §13).
      await store.getState().start(parameters.get("record") !== "1" && peekRideHandoff());
      if (cancelled) return;
      consumeRideHandoff();
      setOpeningLine(null);
      if (parameters.get("record") !== "1") return;
      const rideIdValue = parameters.get("rideId");
      const revisionText = parameters.get("revision");
      const revision = revisionText === null ? Number.NaN : Number(revisionText);
      if (
        rideIdValue === null ||
        !rideIdValue.startsWith("ride_") ||
        !Number.isSafeInteger(revision) ||
        revision < 0
      ) {
        store.getState().reportStartError("Return to Plan and start recording from the current ride.");
        return;
      }
      const loaded = await rides.loadRide(rideIdValue as RideId);
      if (cancelled) return;
      if (loaded === null || !loaded.ok || loaded.document.revision !== revision) {
        store.getState().reportStartError("The planned ride changed before recording started. Return to Plan and try again.");
        return;
      }
      if (store.getState().status === "absent") {
        await store.getState().startRecording(loaded.document.rideId, loaded.document.revision);
        if (cancelled) return;
        const started = store.getState();
        if (
          started.status === "ready" &&
          started.navigation !== null &&
          started.navigation.recordingId !== null
        ) {
          clearRecordingStartIntentFromUrl();
        }
      }
    })();
    return (): void => {
      cancelled = true;
      store.getState().stop();
    };
  }, [rides, store]);

  return (
    <>
    <RideFocus
      openingLine={openingLine}
      store={store}
      mapHostFactory={hostFactory}
      basemap={basemap}
      placesSource={placesSource}
      mapLayersSource={mapLayersSource}
      placeSearch={placeSearch}
      listen={listen}
      usableRangeMiles={usableFuelRange}
      ridePacks={ridePacks}
      onLanes={keepLanes}
      onSky={sky.keep}
      voices={voices}
      readKeptRoad={readKeptRoad}
      milesFor={milesFor}
      discoverSource={discoverSource}
      spotifyPlayer={spotifyPlayer}
      safety={safety}
      requestMotion={requestMotion}
      {...(assetBasePath === undefined ? {} : { assetBasePath })}
    />
    {rideOpen ? null : <RideInstallHint />}
    </>
  );
}
