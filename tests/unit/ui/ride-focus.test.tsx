/**
 * The Ride Focus surface (08-RIDE-NAVIGATION-AND-FREE-RIDE §2–§8, §13, §28;
 * 12-DESIGN-SYSTEM-RESPONSIVE-ACCESSIBILITY §3, §10, §15–§17;
 * 17-IMPLEMENTATION-PLAN Task 8.5).
 *
 * The surface renders a view model the store derives, so these tests drive the
 * **whole path** where it matters: a real session controller with the real
 * Dexie journal on `fake-indexeddb`, the store's real recovery, and the real
 * component. What they assert is what a rider can see and press:
 *
 * - the dark chrome shows the §4 freshness label, and a stale fix loses its
 *   speed and heading on screen;
 * - a reload (a fresh store over the same journal and pointer) comes back paused
 *   and requires an explicit Resume;
 * - a blocked location keeps Retry / Stop / Finish / Discard reachable;
 * - a wake-lock or speech failure is visible and blocks nothing;
 * - `Stop ride` is two steps, and Finish and Discard are distinguishable;
 * - every primary control carries the 56 px hit-area class, and `globals.css`
 *   really gives it that height (12 §10).
 */

import "fake-indexeddb/auto";
import { appCss, cssRule, cssRuleRaw, tokensCss } from "../../helpers/app-css";


import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { saveRiderReport } from "@/application/persistence/rider-report-repository";
import { newRiderReport } from "@/application/roads/rider-reports";

import type {
  RideFocusEnvironmentPort,
  RideFocusEnvironmentSnapshot,
} from "@/application/ride-session/ports/ride-focus-environment";
import type { MapHostFactory } from "@/application/map/map-host";
import type { MapLayersSource } from "@/application/map-layers";
import { isVoiceMuted, setVoiceMuted } from "@/application/ride-session/voice-mute";
import type { RideListenPort } from "@/application/ride-session/ride-voice";
import type { PlaceSearchPort } from "@/application/geocoding/place-search";
import { asPlaceId, type NearbyPlace, type PlacesSource } from "@/application/places";
import type {
  GeometryRef,
  RideId,
  StopId,
} from "@/domain/ride/ids";
import { newRideId, newStopId } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { RideNavigationEngineState } from "@/application/ride-session/navigation-engine";
import type { RideSessionId, SessionInstructionId } from "@/domain/ride-session/ids";
import { asSessionInstructionId } from "@/domain/ride-session/ids";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import {
  instructionIssuedEvent,
  modeChangedEvent,
  offRouteChangedEvent,
  positionUpdatedEvent,
} from "@/domain/ride-session/create";
import { asRouteCandidateId } from "@/domain/route/ids";
import { asRecordingId } from "@/domain/recording/ids";
import {
  EMPTY_RECORDING_TELEMETRY,
  type RecordingTelemetry,
} from "@/domain/recording/telemetry";
import type { GuidedReroutePlanner, GuidedRerouteResult } from "@/application/ride-session/guided-reroute";
import { clearApproach, requestApproach } from "@/application/ride-session/approach-request";
import type { SpotifyPlayerPort, SpotifyPlayerSnapshot } from "@/application/ride-session/ports/spotify-player";
import { buildRideFocusViewModel } from "@/application/ride-session/ride-focus-view-model";
import { rideCardFromTelemetry } from "@/application/ride-metrics/ride-card";
import type { RideSafety, RideSafetySnapshot } from "@/application/safety/ride-safety";
import {
  createRideSessionController,
  type RideSessionController,
} from "@/application/ride-session/ride-session-controller";
import type { RideFocusPointerPort } from "@/application/persistence/ride-focus-pointer";
import { createRideSessionRepository } from "@/infrastructure/storage/ride-session-repository";
import { createRideFocusStore, type RideFocusStoreOptions } from "@/ui/stores/ride-focus-store";
import {
  createRiderSettings,
  type RiderSettings,
  type RiderSettingsStoragePort,
} from "@/application/ride-metrics/rider-settings";
import type {
  RideFocusTelemetryInput,
  RideFocusTelemetryProvider,
} from "@/application/ride-session/ride-focus-view-model";
import { RideFocus } from "@/ui/ride/RideFocus";
import type { RidePackLookup } from "@/ui/ride/useNoSignalRide";

import { createStubMapHostFactory } from "../support/stub-map-host";

const NOW = "2026-09-21T14:00:00.000Z";
const RIDE_ID: RideId = newRideId();
const GEOMETRY_REF = "geo_ride_line" as GeometryRef;
const ROUTE = { planningGeneration: 3, routeId: asRouteCandidateId("route_best") };
const LINE: readonly Coordinate[] = [
  { lon: -75.44, lat: 40.13 },
  { lon: -75.43, lat: 40.12 },
  { lon: -75.42, lat: 40.11 },
];

/** The same ride, passing about 220 ft ahead of where the harness's rider stands. */
const NEAR_LINE: readonly Coordinate[] = [{ lon: -75.43892, lat: 40.13799 }, ...LINE.slice(1)];

let databaseSequence = 0;

function freshDatabaseName(): string {
  databaseSequence += 1;
  return `opengravel-vnext-ride-focus-${databaseSequence}`;
}

interface EnvironmentDouble {
  readonly port: RideFocusEnvironmentPort;
  set(next: Partial<RideFocusEnvironmentSnapshot>): void;
  readonly rideActiveCalls: readonly boolean[];
  readonly permissionRequests: number;
  readonly disposed: boolean;
}

function environmentDouble(
  initial: Partial<RideFocusEnvironmentSnapshot> = {},
): EnvironmentDouble {
  const listeners = new Set<(snapshot: RideFocusEnvironmentSnapshot) => void>();
  let snapshot: RideFocusEnvironmentSnapshot = {
    locationPermission: "granted",
    wakeLock: "active",
    speech: "ready",
    ...initial,
  };
  let permissionRequests = 0;
  let disposed = false;
  const rideActiveCalls: boolean[] = [];
  const notify = (): void => {
    for (const listener of listeners) listener(snapshot);
  };
  return {
    port: {
      snapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        listener(snapshot);
        return () => listeners.delete(listener);
      },
      setRideActive: (active): void => {
        rideActiveCalls.push(active);
      },
      requestLocationPermission: async () => {
        permissionRequests += 1;
        snapshot = { ...snapshot, locationPermission: "granted" };
        notify();
        return "granted";
      },
      dispose: (): void => {
        disposed = true;
      },
    },
    set(next): void {
      snapshot = { ...snapshot, ...next };
      notify();
    },
    get rideActiveCalls(): readonly boolean[] {
      return rideActiveCalls;
    },
    get permissionRequests(): number {
      return permissionRequests;
    },
    get disposed(): boolean {
      return disposed;
    },
  };
}

interface PointerDouble extends RideFocusPointerPort {
  readonly writes: unknown[];
  readonly clears: number;
}

function pointerDouble(target: { sessionId: RideSessionId | null }): PointerDouble {
  const writes: unknown[] = [];
  let clears = 0;
  return {
    get writes() {
      return writes;
    },
    get clears() {
      return clears;
    },
    read: () =>
      target.sessionId === null
        ? { status: "absent" }
        : {
            status: "found",
            pointer: {
              version: 1,
              sessionId: target.sessionId,
              rideId: RIDE_ID,
              routeGeometryRef: GEOMETRY_REF,
              updatedAt: NOW,
            },
          },
    write: (value): void => {
      writes.push(value);
    },
    clear: (): void => {
      clears += 1;
      target.sessionId = null;
    },
  };
}

interface Harness {
  readonly store: ReturnType<typeof createRideFocusStore>;
  readonly controller: RideSessionController;
  readonly environment: EnvironmentDouble;
  readonly pointer: PointerDouble;
  readonly hosts: ReturnType<typeof createStubMapHostFactory>;
  readonly sessionId: RideSessionId;
  readonly databaseName: string;
  /** The store's own 1 Hz refresh, as the ride screen runs it on a mounted phone. */
  readonly tick: () => void;
  /** The identity of the issued maneuver, when the fixture issued one. */
  readonly instructionId: SessionInstructionId | null;
  /** What the map was told to draw, when the stub advertises a night look. */
  readonly nightLooks: readonly ("map" | "night")[];
}

/** A deterministic identity per issued fixture maneuver (the journal validates the prefix). */
let instructionSequence = 0;
function nextInstructionId(): SessionInstructionId {
  instructionSequence += 1;
  return asSessionInstructionId(`instr_ride_focus_${instructionSequence}`);
}

const RIDE_FOCUS_PLACE: NearbyPlace = {
  id: asPlaceId("hh:ride-focus-test"),
  kind: "happy_hour",
  name: "Ride Focus Taproom",
  coordinate: { lon: -75.4, lat: 40.1 },
  category: "Bar",
  label: "Til 10 PM",
  status: "now",
  city: "Bridgeport",
  address: "12 Main Street",
  specials: ["$3 drafts"],
  schedule: null,
  rating: null,
  popular: false,
  dogFriendly: null,
  patio: null,
  url: "https://places.example/ride-focus",
  mapsUrl: null,
  offRouteMiles: null,
  routeMile: null,
};

/**
 * A started, moving session over the real journal, a store recovered from the
 * pointer, and the surface rendered — the state `/ride` is in after a normal
 * handoff and resume.
 *
 * Passing `databaseName` + `sessionId` reproduces the **reload**: the journal and
 * the pointer already name a session, so nothing is started and recovery is what
 * puts the ride back (8 §13).
 */
async function harness(options: {
  readonly position?: "fresh" | "poor" | "stale" | "none";
  readonly instruction?: "turn" | "nameless" | "roundabout" | "roundabout-known-exit";
  readonly environment?: Partial<RideFocusEnvironmentSnapshot>;
  readonly pointerAt?: "session" | "nothing";
  readonly databaseName?: string;
  readonly sessionId?: RideSessionId;
  readonly placesSource?: PlacesSource;
  readonly autoResume?: boolean;
  readonly riderSettings?: RiderSettingsStoragePort;
  readonly reroutePlanner?: GuidedReroutePlanner;
  /** The engine's telemetry provider: lateral offset, live maneuver distance and the "then" pair. */
  readonly telemetry?: RideFocusTelemetryProvider;
  /** A fixed identity for the issued maneuver, so telemetry can name it. */
  readonly instructionId?: SessionInstructionId;
  /** The matcher's continuity verdict for a positioned ride; defaults to "on-route". */
  readonly offRoute?: Parameters<typeof offRouteChangedEvent>[0];
  /** Advertise a night look on the stub renderer and record what the map asks it for. */
  readonly nightLook?: boolean;
  /** The instant this whole fixture lives at; the shared NOW unless a test needs dusk. */
  readonly at?: string;
  /** The rider's map layers: gas along the route, and the Free Ride's nearby search. */
  readonly mapLayersSource?: MapLayersSource;
  /** The app's own place search, for "search along this ride". */
  readonly placeSearch?: PlaceSearchPort;
  /** The phone's own ears, in an app build that has them. */
  readonly listen?: RideListenPort;
  /** The active bike's usable range, for the ride sheet's "next gas" line. */
  readonly usableRangeMiles?: number | null;
  /** The optional music port: absent in browsers, present on a device. */
  readonly spotifyPlayer?: SpotifyPlayerPort;
  /** Live location sharing and crash detection, composed in on a real ride. */
  readonly safety?: RideSafety;
  /** Kept rides (R3-7). */
  readonly ridePacks?: RidePackLookup;
  /** The rider pressed Start on the last screen (8 §13), and every state on the way in. */
  readonly handedOff?: boolean;
  readonly earlyMap?: boolean;
  /** A clock the test moves by hand, for the store only. */
  readonly clock?: () => string;
  readonly onState?: (state: ReturnType<ReturnType<typeof createRideFocusStore>["getState"]>) => void;
  readonly readRouteLine?: RideFocusStoreOptions["readRouteLine"];
  readonly readRideStops?: RideFocusStoreOptions["readRideStops"];
  readonly itinerary?: readonly StopId[];
  readonly createNavigationEngine?: RideFocusStoreOptions["createNavigationEngine"];
  readonly telemetryFromEngine?: RideFocusStoreOptions["telemetryFromEngine"];
  readonly progressMemory?: RideFocusStoreOptions["progressMemory"];
} = {}): Promise<Harness> {
  const instant = options.at ?? NOW;
  const databaseName = options.databaseName ?? freshDatabaseName();
  const repository = createRideSessionRepository({ databaseName });
  const controller = createRideSessionController({ repository, now: () => instant });
  const fresh = options.sessionId === undefined;
  const started = fresh
    ? await controller.start({
        activity: "guided",
        rideId: RIDE_ID,
        rideRevision: 7,
        route: ROUTE,
        itinerary: options.itinerary ?? [newStopId() as StopId],
        at: instant,
      })
    : null;
  if (fresh && started?.state === null) throw new Error("the fixture session did not start");
  const sessionId = options.sessionId ?? started?.state?.sessionId;
  if (sessionId === undefined) throw new Error("the fixture session has no identity");

  const target: { sessionId: RideSessionId | null } = {
    sessionId: options.pointerAt === "nothing" ? null : sessionId,
  };
  const environment = environmentDouble(options.environment);
  const pointer = pointerDouble(target);
  let tickHandler: (() => void) | null = null;
  const store = createRideFocusStore({
    controller,
    environment: () => environment.port,
    pointer,
    readRouteLine: options.readRouteLine ?? (async () => LINE),
    ...(options.readRideStops === undefined ? {} : { readRideStops: options.readRideStops }),
    ...(options.createNavigationEngine === undefined ? {} : { createNavigationEngine: options.createNavigationEngine }),
    ...(options.telemetryFromEngine === undefined ? {} : { telemetryFromEngine: options.telemetryFromEngine }),
    ...(options.progressMemory === undefined ? {} : { progressMemory: options.progressMemory }),
    now: options.clock ?? ((): string => instant),
    ...(options.riderSettings === undefined ? {} : { riderSettings: options.riderSettings }),
    ...(options.reroutePlanner === undefined ? {} : { reroutePlanner: options.reroutePlanner }),
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
    // The store's own clock is the surface's freshness, not the test's business.
    setInterval: (handler) => {
      tickHandler = handler;
      return 1;
    },
    clearInterval: () => undefined,
  });
  if (options.onState !== undefined) store.subscribe(options.onState);
  if (options.earlyMap) store.setState({ mapReady: true });
  await store.getState().start(options.handedOff);
  // Recovery restores a moving session paused (8 §13); on a fresh visit this is
  // the explicit Resume a rider performs, and on a reload the test performs it
  // through the surface itself.
  if (fresh && options.autoResume !== false && store.getState().status === "ready") await store.getState().resume();

  if (options.position === "fresh") {
    await controller.dispatch(
      positionUpdatedEvent(
        {
          coordinate: { lon: -75.4385, lat: 40.1385 },
          observedAt: instant,
          accuracyMeters: 6,
          headingDegrees: 212,
          speedMps: 14.2,
        },
        instant,
      ),
    );
  }
  if (options.position === "poor") {
    // A current fix the device measured badly: usable, but not fresh-good.
    await controller.dispatch(
      positionUpdatedEvent(
        {
          coordinate: { lon: -75.4385, lat: 40.1385 },
          observedAt: instant,
          accuracyMeters: 120,
          headingDegrees: 212,
          speedMps: 14.2,
        },
        instant,
      ),
    );
  }
  if (options.position === "stale") {
    // Observed 42 s before now, *arriving* now: the event instant is current, the
    // fix is not. Conflating the two would be a timestamp regression the reducer
    // rightly refuses.
    await controller.dispatch(
      positionUpdatedEvent(
        {
          coordinate: { lon: -75.4385, lat: 40.1385 },
          observedAt: new Date(Date.parse(instant) - 42_000).toISOString(),
          accuracyMeters: 6,
          headingDegrees: 212,
          speedMps: 14.2,
        },
        instant,
      ),
    );
  }
  if (options.position === "fresh" || options.position === "poor" || options.position === "stale") {
    await controller.dispatch(offRouteChangedEvent(options.offRoute ?? "on-route", instant));
  }
  if (options.instruction !== undefined) {
    const roundabout = options.instruction.startsWith("roundabout");
    const instructionId = options.instructionId ?? nextInstructionId();
    await controller.dispatch(
      instructionIssuedEvent(
        roundabout
          ? {
              instructionId,
              kind: "roundabout",
              maneuver: null,
              roadName: options.instruction === "roundabout" ? null : "PA-23",
              distanceMeters: 120,
              targetStopId: null,
              ...(options.instruction === "roundabout-known-exit" ? { exitNumber: 2 } : {}),
            }
          : {
              instructionId,
              kind: "turn",
              maneuver: "left",
              roadName: options.instruction === "turn" ? "Gravel Pike" : "  ",
              distanceMeters: 120,
              targetStopId: null,
            },
        instant,
      ),
    );
  }
  const issuedInstructionId = controller.navigationState()?.instruction?.instructionId ?? null;
  await store.getState().setMapReady(true);

  const hosts = createStubMapHostFactory();
  const nightLooks: ("map" | "night")[] = [];
  const mapHostFactory: MapHostFactory = options.nightLook === true
    ? (container, hostOptions) =>
        Object.assign(hosts.factory(container, hostOptions), {
          supportsNightLook: true,
          setBasemapLook: (look: "map" | "night"): void => {
            nightLooks.push(look);
          },
        })
    : hosts.factory;
  render(
    <RideFocus
      store={store}
      mapHostFactory={mapHostFactory}
      basemap="empty"
      {...(options.placesSource === undefined ? {} : { placesSource: options.placesSource })}
      {...(options.mapLayersSource === undefined ? {} : { mapLayersSource: options.mapLayersSource })}
      {...(options.placeSearch === undefined ? {} : { placeSearch: options.placeSearch })}
      {...(options.listen === undefined ? {} : { listen: options.listen })}
      {...(options.usableRangeMiles === undefined ? {} : { usableRangeMiles: options.usableRangeMiles })}
      {...(options.spotifyPlayer === undefined ? {} : { spotifyPlayer: options.spotifyPlayer })}
      {...(options.safety === undefined ? {} : { safety: options.safety })}
      {...(options.ridePacks === undefined ? {} : { ridePacks: options.ridePacks })}
    />,
  );
  await act(async () => {
    hosts.hosts[0]?.reportStatus({ state: "ready", reason: null });
  });

  return {
    store, controller, environment, pointer, hosts, sessionId, databaseName, nightLooks,
    tick: () => tickHandler?.(),
    instructionId: issuedInstructionId,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("dark chrome and honest states", () => {
  it("keeps the route visible while opening and while a ready map still waits for paint", async () => {
    const { store, hosts } = await harness();
    const line = [{ lat: 40, lon: -75 }, { lat: 41, lon: -76 }];
    act(() => store.setState({ status: "loading", routeLine: line, routeLineAvailable: true }));
    // The map's own buttons stay away until the ride is up, as they do behind a closed menu.
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
    expect(screen.getByTestId("ride-route-outline")).toBeInTheDocument();
    expect(screen.getByTestId("planner-map")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Ride readouts" })).toBeNull();
    act(() => store.setState({ status: "ready", mapReady: true }));
    expect(hosts.hosts).toHaveLength(1);
    expect(screen.getByTestId("ride-route-outline")).toBeInTheDocument();
  });

  it("shows the ride, not a far-off default map, until the first fix takes over", async () => {
    const { store, controller, hosts, tick } = await harness({ position: "none", handedOff: true });
    const extent = store.getState().cameraExtent;
    expect(extent).not.toBeNull();
    for (const point of store.getState().routeLine) {
      expect(point.lon).toBeGreaterThanOrEqual(extent!.minLon);
      expect(point.lon).toBeLessThanOrEqual(extent!.maxLon);
      expect(point.lat).toBeGreaterThanOrEqual(extent!.minLat);
      expect(point.lat).toBeLessThanOrEqual(extent!.maxLat);
    }
    expect(store.getState().rideCamera).toBeNull();
    await waitFor(() => expect(hosts.hosts[0]?.fits.length).toBeGreaterThan(0));
    await act(async () => {
      await controller.dispatch(positionUpdatedEvent({ coordinate: { lon: -75.4385, lat: 40.1385 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: 212, speedMps: 0 }, NOW));
      tick();
    });
    await waitFor(() => expect(store.getState().rideCamera).not.toBeNull());
  });

  it("opens on the map when the start-of-ride pause ends by itself", async () => {
    const { store } = await harness({ autoResume: false });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");

    // The planner's handoff resumes the ride; nobody touched the sheet.
    await act(async () => { await store.getState().resume(); });

    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
  });

  it("shows the journal warning even when ride controls are closed", async () => {
    const { store } = await harness({ position: "fresh" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // One failed write that the next one makes good (iOS, back from the background) is not news.
    act(() => store.setState({ journalWriteFailed: true, statusMessage: "Recording is off." }));
    act(() => vi.advanceTimersByTime(5_000));
    act(() => store.setState({ journalWriteFailed: false }));
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.queryByTestId("ride-journal-warning")).not.toBeInTheDocument();
    act(() => store.setState({ journalWriteFailed: true }));
    act(() => vi.advanceTimersByTime(15_000));

    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
    expect(screen.getByTestId("ride-journal-warning")).toBeVisible();
    expect(screen.getByTestId("ride-journal-warning")).toHaveTextContent("Keep the app open");
    expect(screen.getByTestId("ride-journal-warning")).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("ride-status")).toHaveTextContent("Recording is off.");

    act(() => store.setState({ journalWriteFailed: false }));
    expect(screen.queryByTestId("ride-journal-warning")).not.toBeInTheDocument();
    expect(screen.getByTestId("ride-status")).toHaveTextContent("Recording is off.");
  });

  it("puts the unavailable GPS warning in the top card once", async () => {
    await harness({ position: "none" });
    expect(screen.getByTestId("ride-warning-gps-unavailable")).toBeInTheDocument();
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("No GPS fix");
    expect(screen.getByTestId("ride-gps")).not.toHaveTextContent("No GPS fix");
    expect(screen.getByTestId("ride-gps")).toHaveTextContent("Finding GPS");
    expect(screen.getAllByText(/No GPS fix/)).toHaveLength(1);
  });

  it("reopens a ride with what is left of it, not all of it again, while GPS is still out", async () => {
    const left = (store: Awaited<ReturnType<typeof harness>>["store"]) => store.getState().viewModel!.secondary.remainingDistanceMeters!;
    const whole = left((await harness({ position: "none" })).store);
    cleanup();
    const reopened = await harness({ position: "none", databaseName: "reopened-part-way", progressMemory: { read: () => whole * 0.75 } });
    expect(left(reopened.store)).toBeCloseTo(whole * 0.25, 3);
  });

  it("renders the ride identity, the freshness label and unknown telemetry", async () => {
    await harness({ position: "fresh" });

    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-activity", "guided");
    expect(screen.getByTestId("ride-activity")).toHaveTextContent("Guided ride");
    expect(screen.getByTestId("ride-gps")).toHaveTextContent("Good GPS fix");
    expect(screen.getByTestId("ride-gps")).toHaveAttribute("data-tone", "good");
    expect(screen.getByTestId("ride-speed")).toHaveTextContent("32 mph");
    expect(screen.getByTestId("ride-heading")).toHaveTextContent("SW");
    // 8 §2/§5: the engine has not answered, so progress and ETA say so.
    expect(screen.getByTestId("ride-eta")).toHaveTextContent("Unknown");
    // Before the first on-route fix the whole route's length is what is left: a
    // number, never "Unknown" while a route exists.
    expect(screen.getByTestId("ride-remaining")).not.toHaveTextContent("Unknown");
    // 8 §5: the matcher has not answered, so the *known* objective is the stop
    // list and the bar stays dashed rather than claiming a fraction.
    expect(screen.getByTestId("ride-progress-text")).toHaveTextContent("Stop 0 of 1");
    expect(screen.getByTestId("ride-progress-track")).toHaveAttribute("data-known", "false");
  });

  it("shows a stale fix as stale, with no speed or heading presented as current", async () => {
    await harness({ position: "stale" });

    expect(screen.getByTestId("ride-gps")).toHaveTextContent("Stale GPS");
    expect(screen.getByTestId("ride-gps")).toHaveAttribute("data-tone", "bad");
    expect(screen.getByTestId("ride-gps")).toHaveTextContent("last fix 42 s ago");
    expect(screen.getByTestId("ride-speed")).toHaveTextContent("—");
    expect(screen.getByTestId("ride-heading")).toHaveTextContent("—");
    expect(screen.getByTestId("ride-warning-gps-stale")).toBeInTheDocument();
  });

  it("suspends ahead guidance and shows no maneuver content while the fix is stale", async () => {
    await harness({ position: "stale", instruction: "turn" });

    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "suspended");
    expect(screen.queryByTestId("ride-maneuver-road")).not.toBeInTheDocument();
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("Waiting for a GPS fix");
  });

  it("shows the issued maneuver, and no road line when the session named no road", async () => {
    await harness({ position: "fresh", instruction: "turn" });
    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "maneuver");
    expect(screen.getByTestId("ride-maneuver-distance")).toHaveTextContent("400 ft");
    expect(screen.getByTestId("ride-maneuver-road")).toHaveTextContent("onto Gravel Pike");

    cleanup();
    await harness({ position: "fresh", instruction: "nameless" });
    expect(screen.queryByTestId("ride-maneuver-road")).not.toBeInTheDocument();
    expect(screen.getByTestId("ride-maneuver")).toHaveTextContent("Turn left");
  });

  it("adds a quiet then row when the following maneuver is within a mile", async () => {
    const instructionId = asSessionInstructionId("instr_then_near");
    await harness({
      position: "fresh",
      instruction: "turn",
      instructionId,
      telemetry: () => ({
        routeProgress: 0.4,
        remainingDistanceMeters: 8_000,
        remainingDurationSeconds: 900,
        etaIso: null,
        followingManeuver: {
          afterInstructionId: instructionId,
          kind: "keep-right",
          maneuver: null,
          roadName: "Ridge Road",
          distanceFromCurrentMeters: 640,
        },
      }),
    });

    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-then", "true");
    const then = screen.getByTestId("ride-maneuver-then");
    expect(then).toHaveTextContent("Then");
    expect(then).toHaveTextContent("Keep right onto Ridge Rd");
    expect(screen.getByTestId("ride-maneuver-then-glyph")).toHaveAttribute(
      "data-glyph",
      "keep-right",
    );
    // A glance, not a second instruction: the row is hidden from assistive tech
    // and creates no second live region inside the 1 Hz card.
    expect(then).toHaveAttribute("aria-hidden", "true");
    expect(then).not.toHaveAttribute("aria-live");
    expect(screen.getByTestId("ride-maneuver-then")).not.toHaveAttribute("role");
  });

  it("keeps the then row out of the card when it is far or unknown", async () => {
    const instructionId = asSessionInstructionId("instr_then_far");
    const telemetry = (gapMeters: number | null): RideFocusTelemetryProvider => () => ({
      routeProgress: 0.4,
      remainingDistanceMeters: 8_000,
      remainingDurationSeconds: 900,
      etaIso: null,
      followingManeuver:
        gapMeters === null
          ? null
          : {
              afterInstructionId: instructionId,
              kind: "turn",
              maneuver: "right",
              roadName: "Ridge Road",
              distanceFromCurrentMeters: gapMeters,
            },
    });

    await harness({ position: "fresh", instruction: "turn", instructionId, telemetry: telemetry(3_000) });
    expect(screen.queryByTestId("ride-maneuver-then")).toBeNull();
    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-then", "false");

    cleanup();
    await harness({ position: "fresh", instruction: "turn", instructionId, telemetry: telemetry(null) });
    expect(screen.queryByTestId("ride-maneuver-then")).toBeNull();
  });

  it("badges a provider-stated roundabout exit and never invents one", async () => {
    await harness({ position: "fresh", instruction: "roundabout-known-exit" });
    expect(screen.getByTestId("ride-maneuver")).toHaveTextContent("Take the 2nd exit");
    expect(screen.getByTestId("ride-maneuver-glyph")).toHaveAttribute("data-glyph", "roundabout");
    expect(screen.getByTestId("ride-maneuver-exit")).toHaveTextContent("2");

    cleanup();
    await harness({ position: "fresh", instruction: "roundabout" });
    expect(screen.getByTestId("ride-maneuver")).toHaveTextContent("Enter the roundabout");
    expect(screen.queryByTestId("ride-maneuver-exit")).toBeNull();
  });

  it("declares the then row and the exit badge in the stylesheet", () => {
    const ruleIn = (_css: string, selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };

    const globals = "";
    const then = ruleIn(globals, ".og-ride__maneuver-then");
    // Third grid row under the action line, spanning the icon column too.
    expect(then).toMatch(/grid-column:\s*1 \/ -1/);
    expect(then).toMatch(/border-top:\s*1px solid/);
    expect(then).toMatch(/padding-top:\s*8px/);
    expect(then).toMatch(/min-height:\s*3[02]px/);
    // v2 §1: the ride's second line is the page's body size, not a sixth size.
    expect(then).toMatch(/font-size:\s*var\(--og-text-body\)/);
    expect(then).toMatch(/font-weight:\s*600/);
    // Reduced motion has nothing to stop: the row appears instantly, always.
    expect(then).not.toMatch(/(animation|transition)[\w-]*\s*:/);
    // OG-19: the street name wraps to a second line; it is never cut with "…".
    const thenAction = ruleIn(globals, ".og-ride__maneuver-then-action");
    expect(thenAction).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(thenAction).not.toMatch(/white-space:\s*nowrap/);
    expect(thenAction).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleIn(globals, '.og-ride__maneuver[data-then="true"]')).toMatch(/min-height:\s*12[68]px/);

    const exit = ruleIn(globals, ".og-ride__maneuver-exit");
    expect(exit).toMatch(/width:\s*24px/);
    expect(exit).toMatch(/height:\s*24px/);
    expect(exit).toMatch(/font-size:\s*var\(--og-text-caption\)/);
    expect(exit).toMatch(/font-weight:\s*700/);
    expect(exit).toMatch(/font-variant-numeric:\s*tabular-nums/);

    // Design v3: one palette per theme. The exit badge is a white disc with a
    // green numeral on the green turn card in both themes, all on tokens.
    expect(exit).toMatch(/background:\s*var\(--og-on-primary\)/);
    expect(exit).toMatch(/color:\s*var\(--og-primary\)/);
  });

  it("keeps a disabled ride action's label readable in the day theme", () => {
    const ruleIn = (_css: string, selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };

    // Design v3: Day and Night share one rule on tokens. A disabled action is
    // secondary ink on the surface, never white on white.
    const disabled = ruleIn("", ".og-ride__action:disabled");
    expect(disabled).toMatch(/color:\s*var\(--og-ink-2\)/);
    expect(disabled).toMatch(/background:\s*var\(--og-surface\)/);
  });

  it("draws the route line and the rider position into the map scene", async () => {
    const { hosts } = await harness({ position: "fresh" });

    const scene = hosts.hosts[0]?.lastScene();
    expect(scene?.mode).toBe("ride");
    expect(scene?.routes).toHaveLength(1);
    expect(scene?.routes[0]?.state).toBe("selected");
    expect(scene?.riderPosition?.confidence).toBe("good");
    expect(scene?.selectedObject).toBeNull();
  });

  it("draws the whole-ride offer preview even without a segment suggestion", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const preview = [{ lon: -75.4, lat: 40.1 }, { lon: -75.3, lat: 40.2 }];
    act(() => store.setState({
      liveSuggestion: null,
      rideOffer: { id: "loop:45", kind: "loop", shownAt: NOW, lifetimeMs: 30000,
        summary: { title: "Curvy loop", kicker: "From here", minutes: 45, distanceMeters: 30000, chips: [], spoken: "Curvy loop" } },
      suggestionPreviewLine: preview,
    }));
    await waitFor(() => expect(hosts.hosts[0]?.lastScene()?.routes).toHaveLength(2));
    expect(hosts.hosts[0]?.lastScene()?.routes[1]?.geometry).toEqual(preview);
  });

  it("never puts an offer card over the open menu, where Emergency and End ride are", async () => {
    const { store } = await harness({ position: "fresh" });
    act(() => store.setState({
      liveSuggestion: null,
      rideOffer: { id: "loop:45", kind: "loop", shownAt: NOW, lifetimeMs: 30000,
        summary: { title: "Curvy loop", kicker: "From here", minutes: 45, distanceMeters: 30000, chips: [], spoken: "Curvy loop" } },
    }));
    expect(screen.getByTestId("ride-offer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show ride controls" }));
    expect(screen.queryByTestId("ride-offer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide ride controls" }));
    expect(screen.getByTestId("ride-offer")).toBeInTheDocument();
  });

  it("closes ride controls when the rider requests a whole-ride offer", async () => {
    const { store } = await harness({ position: "fresh" });
    const request = vi.fn();
    act(() => store.setState({
      navigation: { ...store.getState().navigation!, activity: "free" },
      suggestions: "on", rideOffersAvailable: true, requestRideOffer: request,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Show ride controls" }));
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    fireEvent.click(screen.getByTestId("ride-offer-request"));
    expect(request).toHaveBeenCalledOnce();
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
  });

  it("starts with no places overlay on a ride, and draws one only when asked", async () => {
    const inExtent = vi.fn(async () => ({
      availability: "available" as const,
      places: [RIDE_FOCUS_PLACE],
      fetchedAt: NOW,
      attribution: "Ride Focus source",
    }));
    const placesSource: PlacesSource = {
      id: "ride-test",
      inExtent,
      alongRoute: async () => ({
        availability: "available",
        places: [],
        fetchedAt: NOW,
        attribution: "Ride Focus source",
      }),
    };
    const { hosts } = await harness({ placesSource });
    vi.useFakeTimers();

    act(() => {
      hosts.hosts[0]?.reportViewport({ minLon: -75.5, minLat: 40, maxLon: -75.3, maxLat: 40.2 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    // A ride is not a happy hour: the map opens on the line and the rider, and
    // no venue pins are fetched or drawn until the rider asks for them.
    const control = screen.getByTestId("places-control");
    expect(within(control).getByRole("button", { name: /places/i })).toHaveAttribute("aria-pressed", "false");
    expect(inExtent).not.toHaveBeenCalled();
    expect(hosts.hosts[0]?.lastScene()?.places ?? []).toHaveLength(0);

    act(() => {
      fireEvent.click(within(control).getByRole("button", { name: /places/i }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(inExtent).toHaveBeenCalledWith(
      expect.any(Object),
      { kinds: ["happy_hour"], window: "now" },
      expect.any(AbortSignal),
    );
    expect(hosts.hosts[0]?.lastScene()?.places?.map((place) => place.id)).toContain(RIDE_FOCUS_PLACE.id);
  });

  it("renders no places UI when a source is absent", async () => {
    const { hosts } = await harness();

    expect(screen.queryByTestId("places-control")).not.toBeInTheDocument();
    expect(screen.queryByTestId("place-card")).not.toBeInTheDocument();
    expect(hosts.hosts[0]?.lastScene()?.places).toBeUndefined();
  });
});

/**
 * Off the line: a guided ride with a real instruction, a fix the device
 * accepted, and the matcher's own lateral offset (67 m ≈ 200 ft).
 */
async function offRouteHarness(options: {
  readonly position?: "fresh" | "poor";
  readonly reroutePlanner?: GuidedReroutePlanner;
  readonly ridePacks?: RidePackLookup;
  readonly readRouteLine?: RideFocusStoreOptions["readRouteLine"];
} = {}): Promise<Harness> {
  const harnessed = await harness({
    position: options.position ?? "fresh",
    instruction: "turn",
    telemetry: () => ({
      routeProgress: null,
      remainingDistanceMeters: null,
      remainingDurationSeconds: null,
      etaIso: null,
      distanceFromRouteMeters: 67,
    }),
    ...(options.reroutePlanner === undefined ? {} : { reroutePlanner: options.reroutePlanner }),
    ...(options.ridePacks === undefined ? {} : { ridePacks: options.ridePacks }),
    readRouteLine: options.readRouteLine ?? (async () => NEAR_LINE),
  });
  await act(async () => {
    await harnessed.controller.dispatch(offRouteChangedEvent("off-route", NOW));
    // The ride screen re-derives its frame once a second (the store's own tick).
    harnessed.tick();
  });
  return harnessed;
}

describe("starting a little way off the line", () => {
  it("says where the route is when the ride starts off the line, with no recovery actions", async () => {
    await harness({ position: "fresh", offRoute: "uncertain", instruction: "turn", readRouteLine: async () => NEAR_LINE, telemetry: () => ({
      routeProgress: null, remainingDistanceMeters: null, remainingDurationSeconds: null, etaIso: null, distanceFromRouteMeters: null,
    }) });
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent(/^Head to the route · \d/);
    // Which way, on the same needle as off the route.
    expect(screen.getByTestId("ride-where-glyph")).toHaveAttribute("data-known", "true");
    expect(screen.queryByText(/Finding you on the route/)).toBeNull();
    expect(screen.queryByTestId("ride-off-route-actions")).toBeNull();
  });

  it("judged off the line before it was ever on it, from the driveway: only says where the route is", async () => {
    const coordinate = { lon: -75.4309, lat: 40.1216 };
    const harnessed = await harness({ position: "none", offRoute: "uncertain", instruction: "turn", telemetry: () => ({
      routeProgress: null, remainingDistanceMeters: null, remainingDurationSeconds: null, etaIso: null, distanceFromRouteMeters: null,
    }), reroutePlanner: { plan: vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const })) } });
    await act(async () => {
      await harnessed.controller.dispatch(positionUpdatedEvent({ coordinate, observedAt: NOW, accuracyMeters: 6, headingDegrees: null, speedMps: 0 }, NOW));
      await harnessed.controller.dispatch(offRouteChangedEvent("off-route", NOW));
      harnessed.tick();
    });
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent(/^Head to the route · \d/);
    expect(screen.queryByTestId("ride-reroute-now")).toBeNull();
  });

  it("says where the route is for a ride reopened off the line, long after its start", async () => {
    const databaseName = freshDatabaseName();
    const first = await harness({ databaseName, position: "none", readRouteLine: async () => NEAR_LINE });
    const sessionId = first.controller.snapshot()!.sessionId;
    cleanup();
    const later = new Date(Date.parse(NOW) + 900_000).toISOString();
    const reopened = await harness({ databaseName, sessionId, position: "none", at: later, readRouteLine: async () => NEAR_LINE });
    await act(async () => {
      await reopened.store.getState().resume();
      await reopened.controller.dispatch(positionUpdatedEvent({ coordinate: { lon: -75.4385, lat: 40.1385 }, observedAt: later, accuracyMeters: 6, headingDegrees: 212, speedMps: 14.2 }, later));
      await reopened.controller.dispatch(offRouteChangedEvent("off-route", later));
      reopened.tick();
    });
    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-reason", "off-route");
    expect(screen.queryByText(/Head to the route/)).toBeNull();
  });

  it("keeps the neutral line for a GPS wobble once the rider was on the route", async () => {
    const harnessed = await harness({ position: "fresh", instruction: "turn", telemetry: () => ({
      routeProgress: null, remainingDistanceMeters: null, remainingDurationSeconds: null, etaIso: null, distanceFromRouteMeters: null,
    }) });
    await act(async () => {
      await harnessed.controller.dispatch(offRouteChangedEvent("on-route", NOW));
      harnessed.tick();
    });
    await act(async () => {
      await harnessed.controller.dispatch(offRouteChangedEvent("uncertain", NOW));
      harnessed.tick();
    });
    expect(screen.queryByText(/Head to the route/)).toBeNull();
  });
});

describe("riding back the way they came", () => {
  it("the card says to turn round instead of counting a turn's distance up", async () => {
    const back = { meters: 60 };
    const { tick } = await harness({ position: "fresh", instruction: "turn", telemetry: () => ({
      routeProgress: 0.5, remainingDistanceMeters: 9_000, remainingDurationSeconds: 600, etaIso: null, distanceFromRouteMeters: 3, ridingBackMeters: back.meters,
    }) });
    expect(screen.getByTestId("ride-maneuver")).not.toHaveTextContent("Turn around");
    await act(async () => { back.meters = 120; tick(); });
    expect(screen.getByTestId("ride-maneuver-distance")).toHaveTextContent("Turn around");
    expect(screen.getByTestId("ride-maneuver")).toHaveTextContent("You're riding back the way you came");
    await act(async () => { back.meters = 0; tick(); });
    expect(screen.getByTestId("ride-maneuver")).not.toHaveTextContent("Turn around");
  });
});

describe("arriving", () => {
  it("stopped at the end is there, even with a last turn a few feet before it", async () => {
    const left = { meters: 900 };
    const { controller, tick } = await harness({ position: "fresh", instruction: "turn", telemetry: () => ({
      routeProgress: 0.5, remainingDistanceMeters: left.meters, remainingDurationSeconds: 60, etaIso: null, distanceFromRouteMeters: 2,
    }) });
    expect(screen.queryByTestId("ride-arrived-finish")).toBeNull();
    await act(async () => {
      left.meters = 12;
      await controller.dispatch(positionUpdatedEvent({ coordinate: { lon: -75.42, lat: 40.11 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: 212, speedMps: 0 }, NOW));
      tick();
    });
    const stopped = (await screen.findByTestId("ride-maneuver-distance")).textContent;
    expect(stopped).toBe("You made it");
    expect(screen.getByTestId("ride-arrived-finish")).toBeInTheDocument();
    expect(screen.getByTestId("ride-maneuver")).not.toHaveTextContent(/turn/i);
  });

  it("offers to finish on the card once the rider has stopped at the end, not while still rolling", async () => {
    const { controller, tick } = await harness({ position: "fresh" });
    const at = async (speedMps: number, distanceMeters: number): Promise<void> => {
      await act(async () => {
        await controller.dispatch(positionUpdatedEvent({ coordinate: { lon: -75.42, lat: 40.11 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: 212, speedMps }, NOW));
        await controller.dispatch(instructionIssuedEvent({
          instructionId: nextInstructionId(), kind: "arrive", maneuver: null, roadName: null, distanceMeters, targetStopId: null,
        }, NOW));
        tick();
      });
    };
    await at(0, 900);
    expect(screen.queryByTestId("ride-arrived-finish")).toBeNull();
    await at(12, 5);
    expect(screen.queryByTestId("ride-arrived-finish")).toBeNull();
    expect(screen.getByTestId("ride-maneuver-distance")).not.toHaveTextContent("You made it");
    await at(0, 5);
    // The card says it is over and what was ridden, not one more instruction.
    expect(screen.getByTestId("ride-maneuver-distance")).toHaveTextContent("You made it");
    fireEvent.click(screen.getByTestId("ride-arrived-finish"));
    await waitFor(() => expect(controller.snapshot()?.endReason).toBe("completed"));
    await waitFor(() => expect(screen.queryByTestId("ride-arrived-finish")).toBeNull());
  });
});

describe("off the route: the recovery is on the card (DV-10)", () => {
  it("says the way back, shows how far off, offers one New route from here, and reroutes once", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const { store } = await offRouteHarness({ reroutePlanner: { plan } });

    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "suspended");
    // The same card says what to do next, in plain words: where the route is,
    // never a turn nobody checked.
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("Route is ahead");
    expect(screen.queryByTestId("ride-maneuver-glyph")).toBeNull();
    // The engine's own measurement, in the maneuver card's feet/mile rule.
    expect(screen.getByTestId("ride-off-route-distance")).toHaveTextContent("200 ft off route");

    const reroute = screen.getByTestId("ride-reroute-now");
    expect(reroute).toHaveTextContent("New route from here");
    expect(reroute).toBeEnabled();
    expect(reroute).toHaveClass("og-ride__action", "og-ride__action--primary");
    // One action: no second button on the card.
    expect(screen.getByTestId("ride-off-route-actions").querySelectorAll("button")).toHaveLength(1);
    expect(screen.queryByTestId("ride-off-route-details")).toBeNull();
    // The sheet is not needed to recover.
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");

    // It already asked once by itself; the tap asks again, once.
    const asked = plan.mock.calls.length;
    expect(asked).toBe(1);
    await act(async () => {
      fireEvent.click(reroute);
    });
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(asked + 1));
    // It is the store's own reroute, so its failure is the store's own copy.
    expect(store.getState().rerouteError).toBe("No new route found yet.");
    // The card carries the failure itself; there is no second banner.
    expect(screen.getByTestId("ride-off-route-distance")).toHaveTextContent("200 ft off route. No new route found yet.");
    expect(screen.queryByTestId("ride-toast")).toBeNull();
  });

  it("never raises the ride-changed-elsewhere banner: it keeps riding and offers the newer version quietly", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "stale-ride" as const }));
    const { store } = await offRouteHarness({ reroutePlanner: { plan } });

    fireEvent.click(screen.getByTestId("ride-reroute-now"));
    await waitFor(() => expect(plan).toHaveBeenCalled());
    await waitFor(() => expect(store.getState().newerVersionReady).toBe(true));

    expect(screen.queryByText(/changed on another screen/i)).toBeNull();
    expect(screen.queryByText(/Return to Plan/i)).toBeNull();
    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "suspended");
    // The sheet has the quiet row.
    const row = screen.getByTestId("ride-newer-version");
    expect(row).toHaveTextContent("A newer version of this ride is ready");
    expect(within(row).getByRole("link", { name: "Switch", hidden: true })).toBeInTheDocument();
  });

  const WAY_BACK: GuidedRerouteResult = {
    status: "planned",
    route: { planningGeneration: 41, routeId: asRouteCandidateId("route_way_back") },
    routeGeometryRef: "geo_way_back" as GeometryRef,
    durationSeconds: 1_800,
    distanceMeters: 16_400,
    rejoin: { connectorMeters: 3_380, backOnRideMeters: 322, routerCalls: 3, closureChecked: true },
  };

  it("keeps the street view on a missed turn: a new line never zooms out to the whole ride", async () => {
    const { store, hosts } = await offRouteHarness({ reroutePlanner: { plan: vi.fn(async () => WAY_BACK) } });
    await act(async () => store.getState().recenter());
    const fits = hosts.hosts[0]?.fits.length ?? 0;
    const token = store.getState().rideCamera?.token ?? 0;
    await act(async () => { await store.getState().reroute(undefined, { automatic: true }); });
    expect(store.getState().follow).toBe(true);
    expect(store.getState().rideCamera?.token).toBeGreaterThan(token);
    expect(hosts.hosts[0]?.fits.length).toBe(fits);
    // The distance to the ride, not to the point 2 miles on where the plans join.
    expect(store.getState().rerouteMessage).toBe("Back on your ride in 0.2 mi");
  });

  it("a slow read of an older line never comes back over the newer route", async () => {
    const newer: readonly Coordinate[] = [{ lon: -75.44, lat: 40.14 }, { lon: -75.41, lat: 40.1 }];
    let slow: (line: readonly Coordinate[]) => void = () => undefined;
    const { store, controller } = await offRouteHarness({
      reroutePlanner: { plan: vi.fn(async () => WAY_BACK) },
      readRouteLine: async (ref) => ref === "geo_way_back" ? new Promise((resolve) => { slow = resolve; }) : ref === "geo_newer" ? newer : LINE,
    });
    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = store.getState().reroute(undefined, { automatic: true });
      await waitFor(() => expect(controller.snapshot()?.plan.route?.routeId).toBe("route_way_back"));
      await controller.dispatch(modeChangedEvent("guided", NOW, { planningGeneration: 42, routeId: asRouteCandidateId("route_newer") }));
      slow(LINE);
      await first;
    });
    expect(store.getState().rerouteBusy).toBe(false);
    expect(store.getState().rerouteMessage).toBeNull();
    expect(controller.snapshot()?.plan.route?.routeId).toBe("route_newer");
  });

  it("leaves a map the rider is reading alone when the ride re-plans by itself", async () => {
    const { store, hosts } = await offRouteHarness({ reroutePlanner: { plan: vi.fn(async () => WAY_BACK) } });
    act(() => hosts.hosts[0]?.emit({ type: "camera-changed" }));
    const fits = hosts.hosts[0]?.fits.length ?? 0;
    await act(async () => { await store.getState().reroute(undefined, { automatic: true }); });
    expect(store.getState()).toMatchObject({ follow: false, cameraHeld: true });
    expect(hosts.hosts[0]?.fits.length).toBe(fits);
  });

  it("refuses the reroute on a fix that is not fresh-good, with the reason on the button", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "gps" as const }));
    await offRouteHarness({ position: "poor", reroutePlanner: { plan } });

    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-gps", "fresh-poor");
    const reroute = screen.getByTestId("ride-reroute-now");
    expect(reroute).toBeDisabled();
    // Disabled is not blank: the label stays, and the day theme paints it (see
    // the stylesheet test below) instead of white on the white disabled pill.
    expect(reroute).toHaveTextContent("New route from here");
    expect(reroute).toHaveAttribute("title", "Rerouting needs a fresh, accurate GPS fix.");

    fireEvent.click(reroute);
    await waitFor(() => expect(reroute).toBeDisabled());
    expect(plan).not.toHaveBeenCalled();
  });

  it("keeps the card in place while a reroute is in flight, and never sends two", async () => {
    let settle: ((result: GuidedRerouteResult) => void) | null = null;
    const plan = vi.fn(() => new Promise<GuidedRerouteResult>((resolve) => {
      settle = resolve;
    }));
    const { store } = await offRouteHarness({ reroutePlanner: { plan } });

    fireEvent.click(screen.getByTestId("ride-reroute-now"));
    await waitFor(() => expect(store.getState().rerouteBusy).toBe(true));

    const reroute = screen.getByTestId("ride-reroute-now");
    expect(reroute).toHaveTextContent("Routing…");
    expect(reroute).toBeDisabled();
    expect(reroute).toHaveAttribute("aria-busy", "true");

    fireEvent.click(reroute);
    expect(plan).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle?.({ status: "unavailable", reason: "no-route" });
    });
    await waitFor(() => expect(screen.getByTestId("ride-reroute-now")).toHaveTextContent("New route from here"));
  });

  it("offers the distance but no recovery controls when the ride cannot reroute at all", async () => {
    await offRouteHarness();

    expect(screen.getByTestId("ride-off-route-distance")).toHaveTextContent("200 ft off route");
    expect(screen.queryByTestId("ride-off-route-actions")).toBeNull();
  });

  it("adds neither the distance nor the controls to a different suspension", async () => {
    await harness({ autoResume: false, telemetry: () => ({
      routeProgress: null,
      remainingDistanceMeters: null,
      remainingDurationSeconds: null,
      etaIso: null,
      distanceFromRouteMeters: 67,
    }) });

    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "suspended");
    expect(screen.queryByTestId("ride-off-route-distance")).toBeNull();
    expect(screen.queryByTestId("ride-off-route-actions")).toBeNull();
  });
});

/** The real projection of a recording session, so the surface sees what the app produces. */
function recordingViewModel(
  store: ReturnType<typeof createRideFocusStore>,
  overrides: Partial<SessionNavigationState> = {},
  input: {
    readonly telemetry?: RideFocusTelemetryInput | null;
    readonly recordingTelemetry?: RecordingTelemetry | null;
  } = {},
) {
  const navigation = {
    ...store.getState().navigation!,
    recordingId: asRecordingId("rec_indicator"),
    ...overrides,
  };
  return {
    navigation,
    viewModel: buildRideFocusViewModel({
      navigation,
      environment: { locationPermission: "granted", wakeLock: "active", speech: "ready" },
      telemetry: input.telemetry ?? null,
      recordingSummary: { distanceMeters: 12_874, elapsedSeconds: 1_872, movingSeconds: 1_440, pointCount: 640 },
      recordingTelemetry: input.recordingTelemetry ?? null,
      now: NOW,
    }),
  };
}

describe("road blocked while riding (#295)", () => {
  it("reroutes the ride in progress at once; a failure says so, keeps the old line and keeps the spot", async () => {
    const plan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const { store } = await harness({ position: "fresh", instruction: "turn", reroutePlanner: { plan } });
    const lineBefore = store.getState().routeLine;
    expect(lineBefore.length).toBeGreaterThan(1);
    const now = Date.now();
    const here = { lon: -75.4385, lat: 40.1385 };
    window.localStorage.removeItem("og-rider-reports");
    await act(async () => {
      expect(saveRiderReport(newRiderReport({ id: "rr_test_here", point: here, headingDegrees: 212, kind: "gate-closed", nowMs: now }), now)).toBe(true);
    });
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(plan.mock.calls[0]![0]).toMatchObject({ reason: "report" });
    await waitFor(() => expect(store.getState().rerouteBusy).toBe(false));
    expect(store.getState().rerouteError).toBe("Couldn't find a way around the spot you marked. Your route is unchanged and the spot is saved.");
    // Never a blank map: the line the rider had is still the line.
    expect(store.getState().routeLine).toBe(lineBefore);
    // The spot is still saved.
    expect(JSON.parse(window.localStorage.getItem("og-rider-reports") ?? "[]")).toHaveLength(1);
  });
});

describe("recording from the map screen", () => {
  it("names the recording on one line above the readouts, and speaks the elapsed time", async () => {
    const { store } = await harness({ position: "fresh" });
    // Record mode: a Free Ride whose mode is recording, where the strip says so
    // (a guided ride records too now, and its Menu row carries the state).
    const { navigation, viewModel } = recordingViewModel(store, { activity: "free" });
    act(() => store.setState({ navigation, viewModel }));

    // The screen itself carries the state, so the strip's size follows it.
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-recording", "true");
    const strip = screen.getByTestId("ride-strip-bar");
    expect(strip).toHaveAttribute("data-recording", "true");

    // One line: a small danger dot and the word. No badge, no second clock.
    const state = screen.getByTestId("ride-recording-state");
    expect(state).toHaveTextContent("Recording");
    expect(state.querySelector(".og-ride__recording-state-dot")).not.toBeNull();
    expect(state).not.toHaveTextContent("REC");
    // The elapsed time is not a second number on screen; it is what a screen
    // reader hears after the word.
    expect(state).toHaveTextContent("31 minutes 12 seconds");
    expect(screen.queryByTestId("ride-rec-time")).toBeNull();

    // The readouts keep their own row, so nothing squeezes a 24 px figure.
    expect(strip.querySelectorAll(".og-ride-metrics__slot")).toHaveLength(3);

    // And the chevron is still the sheet toggle it always was.
    const toggle = screen.getByTestId("ride-menu");
    expect(toggle).toHaveAccessibleName("Show ride controls");
    fireEvent.click(toggle);
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    expect(toggle).toHaveAccessibleName("Hide ride controls");
  });

  it("says nothing about recording when nothing is being recorded", async () => {
    await harness({ position: "fresh" });

    expect(screen.getByTestId("ride-focus")).not.toHaveAttribute("data-recording");
    const strip = screen.getByTestId("ride-strip-bar");
    const toggle = screen.getByTestId("ride-menu");
    expect(strip).not.toHaveAttribute("data-recording");
    expect(toggle).toHaveAccessibleName("Show ride controls");
    expect(screen.queryByTestId("ride-recording-state")).toBeNull();
  });

  it("returns to the finished ride's summary once the ride is terminal", async () => {
    const { store } = await harness({ position: "fresh" });
    const { navigation, viewModel } = recordingViewModel(store, {
      activity: "completed",
      endedAt: NOW,
      endReason: "completed",
    });
    act(() => store.setState({ navigation, viewModel }));

    expect(screen.getByTestId("ride-terminal")).toHaveTextContent("Recorded ride saved");
    // The strip names the surface, not the ride's outcome: "Ride finished" is
    // said once, by the card (R3-2).
    const strip = screen.getByTestId("ride-strip");
    expect(strip).toHaveClass("og-ride__strip-summary");
    expect(strip).toHaveTextContent("Ride summary");
    // The recording is over: the state line goes with the readouts.
    expect(screen.queryByTestId("ride-recording-state")).toBeNull();
  });
});

describe("the post-ride summary (08 §13)", () => {
  const RIDE: RecordingTelemetry = {
    ...EMPTY_RECORDING_TELEMETRY,
    acceptedDistanceMeters: 12_874,
    movingMs: 24 * 60_000,
    maxSpeedMps: 22.352,
    elevation: { currentMeters: 120, sampledAtMs: 0, gainMeters: 300, lossMeters: 280, sampleCount: 200 },
  };

  function finishedRecording(store: ReturnType<typeof createRideFocusStore>, fraction: number | null) {
    return recordingViewModel(
      store,
      { activity: "completed", endedAt: NOW, endReason: "completed" },
      {
        telemetry: {
          routeProgress: fraction,
          remainingDistanceMeters: null,
          remainingDurationSeconds: null,
          etaIso: null,
        },
        recordingTelemetry: RIDE,
      },
    );
  }

  it("keeps the route's shape and the ways on for a ride with no recorded numbers", async () => {
    const { store } = await harness({ position: "fresh" });
    const { navigation, viewModel } = finishedRecording(store, 0.5);
    act(() => store.setState({ navigation, viewModel }));

    const card = screen.getByTestId("ride-terminal");
    const sketch = screen.getByTestId("ride-route-sketch");
    expect(card).toContainElement(sketch);
    expect(sketch).toHaveAttribute("role", "img");
    expect(sketch).toHaveAttribute("data-split", "known");
    // The label says what is known: the ridden distance and how far along the
    // route the engine placed the rider. The route's total is not on this
    // surface, so it is not invented for the sentence.
    expect(sketch).toHaveAccessibleName("Route sketch: 8.0 mi ridden, 50% along the route.");

    // This is the fallback card: a ride whose numbers were never recorded
    // (R3-2 puts the numbers on the ride card itself), so it claims none.
    expect(screen.queryByTestId("ride-summary")).toBeNull();
    expect(screen.getByTestId("ride-terminal")).toHaveTextContent("Recorded ride saved");

    // My rides leads, and the way back to the planner is the surface's own link.
    const rides = screen.getByTestId("ride-summary-rides");
    expect(rides).toHaveAttribute("href", "/rides");
    expect(rides).toHaveClass("og-ride__action");
    expect(rides).toHaveTextContent("Library");
    const exits = screen.getAllByTestId("ride-exit");
    expect(exits).toHaveLength(1);
    expect(exits[0]).toHaveClass("og-ride__action");
    expect(exits[0]).toHaveTextContent("Back to the planner");
  });

  it("draws the route alone when the engine never said how far along the rider got", async () => {
    const { store } = await harness({ position: "fresh" });
    const { navigation, viewModel } = finishedRecording(store, null);
    act(() => store.setState({ navigation, viewModel }));

    const sketch = screen.getByTestId("ride-route-sketch");
    expect(sketch).toHaveAttribute("data-split", "unknown");
    expect(sketch.querySelectorAll(".og-ride__sketch-line--travelled")).toHaveLength(0);
    expect(sketch).toHaveAccessibleName("Route sketch: 8.0 mi ridden.");
  });

  it("omits the sketch, and only the sketch, when there is no route line", async () => {
    const { store } = await harness({ position: "fresh" });
    const { navigation, viewModel } = finishedRecording(store, 0.5);
    act(() => store.setState({ navigation, viewModel, routeLine: [], routeLineAvailable: false }));

    expect(screen.queryByTestId("ride-route-sketch")).not.toBeInTheDocument();
    expect(screen.getByTestId("ride-terminal")).toBeInTheDocument();
    expect(screen.queryByTestId("ride-line-unavailable")).not.toBeInTheDocument();
  });

  it("always offers My rides, and offers GPX only when the ride has a line", async () => {
    // A guided ride finished without a recording: My rides may hold nothing from
    // it, but the library is still the one place a finished ride lives, so the
    // card always offers it.
    await harness({ position: "fresh" });
    fireEvent.click(screen.getByTestId("ride-stop"));
    fireEvent.click(screen.getByTestId("ride-finish"));
    await waitFor(() => expect(screen.getByTestId("ride-terminal")).toHaveTextContent("Ride finished"));

    expect(screen.getByTestId("ride-summary-rides")).toHaveAttribute("href", "/rides");
    expect(screen.getAllByTestId("ride-exit")).toHaveLength(1);
    // The route line is still there, so the shape of the ride is drawn and the
    // line is what the export writes; nothing is claimed about how much of it
    // was covered.
    expect(screen.getByTestId("ride-route-sketch")).toHaveAttribute("data-split", "unknown");
    expect(screen.getByTestId("ride-summary-export")).toBeEnabled();
    expect(screen.queryByTestId("ride-summary")).not.toBeInTheDocument();
  });

  it("exports the finished ride's own line as a GPX track from the card", async () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:ride-gpx");
    const revokeObjectURL = vi.fn();
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const anchors: HTMLAnchorElement[] = [];
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const element = createElement(tag);
      if (tag === "a") anchors.push(element as HTMLAnchorElement);
      return element;
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    try {
      await harness({ position: "fresh" });
      fireEvent.click(screen.getByTestId("ride-stop"));
      fireEvent.click(screen.getByTestId("ride-finish"));
      await waitFor(() => expect(screen.getByTestId("ride-terminal")).toHaveTextContent("Ride finished"));
      expect(screen.queryByTestId("ride-summary-export-error")).toBeNull();

      fireEvent.click(screen.getByTestId("ride-summary-export"));

      expect(anchorClick).toHaveBeenCalledTimes(1);
      // A download the browser understands: one GPX track of the line ridden,
      // under the house name (this surface holds no rider-supplied title).
      const download = anchors.find((anchor) => anchor.download !== "");
      expect(download?.download).toMatch(/^opengravel-.+-planned-track\.gpx$/);
      const blob = createObjectURL.mock.calls[0]?.[0] as Blob;
      expect(blob.type).toBe("application/gpx+xml");
      const xml = await blob.text();
      expect(xml).toContain("<trk>");
      expect(xml).toContain('lat="40.13" lon="-75.44"');
      expect(xml).toContain("OpenGravel");
    } finally {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });

  it("draws the sketch in the ride's own tokens, at the size it was designed, with no motion", () => {
    const css = appCss();
    const rule = (selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };
    expect(rule(".og-ride__sketch")).toMatch(/max-width:\s*320px/);
    expect(rule(".og-ride__sketch-line")).toMatch(/stroke-width:\s*4/);
    expect(rule(".og-ride__sketch-line--travelled")).toMatch(/stroke:\s*var\(--og-record\)/);
    expect(rule(".og-ride__sketch-line--remaining")).toMatch(
      /color-mix\(in srgb, var\(--og-line-strong\) 45%, transparent\)/,
    );
    // The sketch appears with the card and never animates (12 §15).
    expect(css).not.toMatch(/\.og-ride__sketch[^{]*\{[^}]*(animation|transition)/);
  });
});

describe("the ride card (R3-2)", () => {
  const CARD_TELEMETRY: RecordingTelemetry = {
    ...EMPTY_RECORDING_TELEMETRY,
    acceptedDistanceMeters: 12_874,
    movingMs: 24 * 60_000,
    elevation: { currentMeters: 120, sampledAtMs: 0, gainMeters: 300, lossMeters: 280, sampleCount: 200 },
  };

  function finishedCard(store: ReturnType<typeof createRideFocusStore>) {
    const { navigation, viewModel } = recordingViewModel(store, {
      activity: "completed",
      endedAt: NOW,
      endReason: "completed",
    });
    const rideCard = rideCardFromTelemetry({
      telemetry: CARD_TELEMETRY,
      line: LINE,
      units: "imperial",
      title: "Morning loop",
      startedAt: "2026-09-21T13:30:00.000Z",
      endedAt: NOW,
    });
    act(() => store.setState({ navigation, viewModel, rideCard, recordedLine: LINE }));
    return rideCard;
  }

  it("ends the ride once, with the line, the name, the day and four numbers", async () => {
    const { store } = await harness({ position: "fresh" });
    finishedCard(store);

    // Its numbers are said once too: no second totals strip ("Current 0 mph").
    expect(screen.queryByTestId("recording-hud")).toBeNull();
    // "Ride finished" is said once, on the card, never again under it.
    expect(screen.getAllByText("Ride finished")).toHaveLength(1);
    const card = screen.getByTestId("ride-card");
    expect(within(card).getByTestId("ride-card-headline")).toHaveTextContent("Ride finished");
    expect(within(card).getByTestId("ride-card-title")).toHaveTextContent("Morning loop");
    expect(within(card).getByTestId("ride-card-date")).toHaveTextContent(/·/);

    // The line ridden is drawn, in plum, and it is a picture (role img).
    const picture = within(card).getByTestId("ride-card-line");
    expect(picture).toHaveAttribute("role", "img");
    expect(picture.querySelector(".og-ride-card__line")?.getAttribute("points")?.length).toBeGreaterThan(0);

    // Four numbers, in Outfit: 8.0 miles, 24 minutes, dirt unknown, 984 ft.
    expect(within(card).getByTestId("ride-card-miles")).toHaveTextContent("8.0");
    expect(within(card).getByTestId("ride-card-miles")).toHaveTextContent("mi");
    expect(within(card).getByTestId("ride-card-moving")).toHaveTextContent("24");
    expect(within(card).getByTestId("ride-card-moving")).toHaveTextContent("min");
    expect(within(card).getByTestId("ride-card-dirt")).toHaveTextContent("—");
    expect(within(card).getByTestId("ride-card-dirt")).toHaveAttribute("data-unknown", "true");
    expect(within(card).getByTestId("ride-card-climb")).toHaveTextContent("984");
    expect(within(card).getByTestId("ride-card-climb")).toHaveTextContent("ft");

    // Done is the one primary action, and it keeps the ride: My rides, Ridden.
    const done = within(card).getByTestId("ride-summary-rides");
    expect(done).toHaveAttribute("href", "/rides?tab=ridden");
    expect(done).toHaveClass("og-ride__action--primary");
    // The way home is the X beside "Ride summary"; a second one filled a row.
    expect(within(card).queryByTestId("ride-exit")).toBeNull();
    // The line ridden is the one the card exports.
    expect(within(card).getByTestId("ride-summary-export")).toBeEnabled();
  });

  it("says no line was recorded rather than drawing an empty picture", async () => {
    const { store } = await harness({ position: "fresh" });
    const { navigation, viewModel } = recordingViewModel(store, {
      activity: "completed",
      endedAt: NOW,
      endReason: "completed",
    });
    const rideCard = rideCardFromTelemetry({ telemetry: CARD_TELEMETRY, line: [], startedAt: NOW, endedAt: NOW });
    act(() => store.setState({ navigation, viewModel, rideCard, recordedLine: [], routeLine: [], routeLineAvailable: false }));

    expect(screen.getByTestId("ride-card-no-line")).toBeVisible();
    expect(screen.queryByTestId("ride-card-line")).toBeNull();
  });

  it("draws the card as a PNG when the browser cannot share a file", async () => {
    // jsdom has no canvas: a proxy that swallows painting calls and returns a
    // real PNG blob is enough to prove the button's own path.
    const context = new Proxy({}, {
      get: (_target, key) => (key === "canvas" ? undefined : () => undefined),
      set: () => true,
    });
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    HTMLCanvasElement.prototype.toBlob = function toBlob(callback: BlobCallback): void {
      callback(new Blob(["png"], { type: "image/png" }));
    };
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:ride-card");
    const revokeObjectURL = vi.fn();
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const anchors: HTMLAnchorElement[] = [];
    const createElement = document.createElement.bind(document);
    const createElementSpy = vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const element = createElement(tag);
      if (tag === "a") anchors.push(element as HTMLAnchorElement);
      return element;
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    try {
      const { store } = await harness({ position: "fresh" });
      finishedCard(store);
      // No Web Share here, so the button says what it will really do.
      expect(screen.getByTestId("ride-card-share")).toHaveTextContent("Save picture");
      fireEvent.click(screen.getByTestId("ride-card-share"));

      await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));
      const blob = createObjectURL.mock.calls[0]?.[0] as Blob;
      expect(blob.type).toBe("image/png");
      const download = anchors.find((anchor) => anchor.download !== "");
      expect(download?.download).toMatch(/^opengravel-morning-loop\.png$/);
    } finally {
      getContext.mockRestore();
      createElementSpy.mockRestore();
      anchorClick.mockRestore();
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });

  it("draws the card solid, in plum, with ride numbers at the display face", () => {
    expect(cssRule(".og-ride-card__plate")).toMatch(/background:\s*var\(--og-surface\)/);
    expect(cssRule(".og-ride-card__plate")).toMatch(/border:\s*1px solid var\(--og-line\)/);
    expect(cssRule(".og-ride-card__line")).toMatch(/stroke:\s*var\(--og-route\)/);
    expect(cssRule(".og-ride-card__number")).toMatch(/font-family:\s*var\(--og-face-display\)/);
    // Solid, never glass: the card does not blur what is behind it.
    expect(cssRule(".og-ride-card__plate")).not.toMatch(/backdrop-filter/);
  });
});

describe("device failures are visible and non-blocking (08 §3, §7, §8)", () => {
  it("offers Retry location while a fix still reads as good but location is blocked", async () => {
    // The browser can say "blocked" before the last fix has aged out; the rider
    // is told location is blocked, so the way to try again is on the Menu too.
    await harness({
      position: "fresh",
      environment: { locationPermission: "denied" },
    });

    expect(screen.getByTestId("ride-warning-location-denied")).toHaveTextContent("Location is blocked");
    expect(screen.getByTestId("ride-retry-location")).toBeEnabled();
  });

  it("retries blocked location from the map in Free Ride", async () => {
    const { store, environment } = await harness({ position: "none", environment: { locationPermission: "denied" } });
    const current = store.getState().navigation!;
    const navigation = { ...current, activity: "free" as const, plan: { ...current.plan, route: null } };
    const viewModel = buildRideFocusViewModel({
      navigation,
      environment: { locationPermission: "denied", wakeLock: "active", speech: "ready" },
      now: NOW,
    });
    act(() => store.setState({ navigation, viewModel }));
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
    fireEvent.click(screen.getByTestId("ride-card-retry-location"));
    await waitFor(() => expect(environment.permissionRequests).toBe(1));
  });

  it("keeps the session controllable when location is blocked", async () => {
    const { environment, store } = await harness({
      position: "none",
      environment: { locationPermission: "denied" },
    });

    expect(screen.getByTestId("ride-warning-location-denied")).toHaveTextContent(
      "Location is blocked",
    );
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("Location is blocked");
    expect(screen.queryByText(/Looking…/)).not.toBeInTheDocument();
    expect(screen.getByTestId("ride-card-retry-location")).toBeEnabled();
    // 8 §3: Retry / Finish / Discard, and the ride still runs.
    expect(screen.getByTestId("ride-retry-location")).toBeEnabled();
    expect(screen.getByTestId("ride-stop")).toBeEnabled();
    expect(screen.getByTestId("ride-pause")).toBeEnabled();

    fireEvent.click(screen.getByTestId("ride-retry-location"));
    await waitFor(() => expect(environment.permissionRequests).toBe(1));

    fireEvent.click(screen.getByTestId("ride-stop"));
    expect(screen.getByTestId("ride-stop-confirm")).toBeInTheDocument();
    expect(screen.getByTestId("ride-finish")).toBeEnabled();
    expect(screen.getByTestId("ride-discard")).toBeEnabled();
    fireEvent.click(screen.getByTestId("ride-keep-riding"));
    expect(store.getState().stopConfirm).toBe(false);
  });

  it("keeps a failed wake lock to one short dismissible line under the rows", async () => {
    await harness({ position: "fresh", environment: { wakeLock: "failed" } });

    const note = screen.getByTestId("ride-wake-note");
    // One line, in the rider's words, not the view model's paragraph.
    expect(note).toHaveTextContent("Keep your screen on, it may sleep");
    // The full sentence is still there to read, on the row itself.
    expect(note).toHaveAttribute("title", expect.stringContaining("couldn't be kept awake"));
    // It is a line under the rows, not a box in the warnings list.
    expect(screen.queryByTestId("ride-warning-wake-lock")).toBeNull();
    expect(
      screen.getByTestId("ride-stop").compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    fireEvent.click(screen.getByTestId("ride-wake-note-dismiss"));
    expect(screen.queryByTestId("ride-wake-note")).toBeNull();

    // Nothing about the ride changed.
    expect(screen.getByTestId("ride-pause")).toBeEnabled();
    expect(screen.queryByTestId("ride-terminal")).not.toBeInTheDocument();
  });

  it("says the same one line when the browser has no wake lock at all", async () => {
    await harness({ position: "fresh", environment: { wakeLock: "unsupported" } });

    const note = screen.getByTestId("ride-wake-note");
    expect(note).toHaveTextContent("Keep your screen on, it may sleep");
    expect(note).toHaveAttribute("title", expect.stringContaining("can't keep the screen awake"));
    expect(screen.queryByTestId("ride-warning-wake-lock")).toBeNull();
  });

  it("surfaces a speech failure without blocking anything", async () => {
    await harness({ position: "fresh", environment: { speech: "failed" } });

    expect(screen.getByTestId("ride-warning-speech")).toHaveTextContent(
      "Voice announcements failed",
    );
    expect(screen.getByTestId("ride-pause")).toBeEnabled();
  });

  it("asks for the wake lock while the ride moves and releases it on pause", async () => {
    const { environment, store } = await harness({ position: "fresh" });

    expect(environment.rideActiveCalls).toContain(true);
    await act(async () => {
      await store.getState().pause();
    });
    expect(environment.rideActiveCalls[environment.rideActiveCalls.length - 1]).toBe(false);
  });
});

describe("reload, resume and stop (08 §2, §13)", () => {
  /** A ride whose page went away at `NOW` with the rider at 14.2 m/s, opened again later. */
  async function reopened(afterMs: number, pausedFirst = false, handedOff = false): Promise<Harness> {
    const first = await harness({ position: "fresh" });
    if (pausedFirst) await act(async () => { await first.store.getState().pause(); });
    act(() => { first.store.getState().stop(); });
    cleanup();
    return harness({
      databaseName: first.databaseName, sessionId: first.sessionId,
      at: new Date(Date.parse(NOW) + afterMs).toISOString(),
      handedOff,
    });
  }

  it("asks for Resume once: tapped on the home, the ride goes on even from the rider's own pause", async () => {
    const { controller, store } = await reopened(11 * 60_000, true, true);
    expect(controller.snapshot()?.activity).toBe("guided");
    expect(store.getState().statusMessage).toBeNull();
    expect(screen.getByTestId("ride-pause")).toBeInTheDocument();
  });

  it("carries on by itself when the phone dropped the page mid-ride", async () => {
    const { controller, store } = await reopened(20_000);
    expect(controller.snapshot()?.activity).toBe("guided");
    expect(store.getState().statusMessage).toBe("The app reopened. Your ride is still going.");
    expect(screen.getByTestId("ride-pause")).toBeInTheDocument();
  });

  it("waits for Resume when the ride was left long ago, or the rider had paused it", async () => {
    expect((await reopened(11 * 60_000)).controller.snapshot()?.activity).toBe("paused");
    cleanup();
    expect((await reopened(20_000, true)).controller.snapshot()?.activity).toBe("paused");
  });

  it("a paused ride never blames the GPS it switched off, and keeps Resume on the card", async () => {
    const { store } = await reopened(11 * 60_000);
    expect(store.getState().navigation?.position.quality).toBe("stale");
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("Ride paused");
    expect(screen.getAllByRole("button", { name: "Resume" })).toEqual([screen.getByTestId("ride-card-resume")]);
    expect(screen.queryByTestId("ride-warning-gps-stale")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ride-retry-location")).not.toBeInTheDocument();
  });

  it("restores a reloaded, parked ride paused, and requires an explicit Resume", async () => {
    // First visit: start a ride and leave the surface (the store's own stop).
    const first = await harness({ position: "fresh" });
    await first.controller.dispatch(positionUpdatedEvent({
      coordinate: { lon: -75.4385, lat: 40.1385 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: null, speedMps: 0,
    }, NOW));
    const before = first.controller.snapshot();
    expect(before?.position?.speedMps).toBe(0);
    expect(before?.activity).toBe("guided");
    act(() => {
      first.store.getState().stop();
    });
    cleanup();

    // The reload: a brand-new controller and store over the same journal, with
    // the pointer still naming the session.
    const restored = await harness({
      databaseName: first.databaseName,
      sessionId: first.sessionId,
    });

    expect(screen.getByTestId("ride-status")).toHaveTextContent("Ride restored");
    expect(screen.getByTestId("ride-status")).toHaveTextContent("paused");
    expect(screen.getByTestId("ride-resume")).toBeInTheDocument();
    expect(screen.queryByTestId("ride-pause")).not.toBeInTheDocument();
    // The restored session is the same one, still moving nothing: 8 §13 requires
    // the rider's explicit resume, never an automatic one.
    expect(restored.controller.snapshot()?.sessionId).toBe(first.sessionId);
    expect(restored.controller.snapshot()?.activity).toBe("paused");
    // Its retained fix is fresh here because the fixture clock is fixed; what the
    // surface shows about it is derived, never stored.
    expect(screen.getByTestId("ride-gps")).toHaveTextContent("Good GPS fix");

    fireEvent.click(screen.getByTestId("ride-resume"));
    await waitFor(() => expect(screen.getByTestId("ride-pause")).toBeInTheDocument());
    expect(restored.controller.snapshot()?.activity).toBe("guided");
    // The rider's own first command dismisses the recovery note: it is a
    // statement about the state they just left.
    expect(screen.queryByTestId("ride-status")).not.toBeInTheDocument();
  });

  it("starts the ride clock and wake lock even if the map was ready before navigation", async () => {
    const { environment, store, tick } = await harness({ handedOff: true, earlyMap: true });
    expect(environment.rideActiveCalls.at(-1)).toBe(true);
    const before = store.getState().viewModel;
    act(() => tick());
    expect(store.getState().viewModel).not.toBe(before);
  });

  it("a ride the rider just started never shows as restored or paused", async () => {
    const seen: string[] = [];
    const { controller, store } = await harness({
      handedOff: true,
      autoResume: false,
      onState: (state) => {
        if (state.status === "ready") seen.push(`${state.viewModel?.activity} ${state.statusMessage ?? ""}`.trim());
      },
    });

    expect(controller.snapshot()?.activity).toBe("guided");
    expect(store.getState().status).toBe("ready");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((line) => line !== "guided")).toEqual([]);
    expect(screen.queryByTestId("ride-status")).not.toBeInTheDocument();
  });

  it("says the ride is starting while its first fix is on the way, then says there is none", async () => {
    let instant = NOW;
    const { store, tick } = await harness({ handedOff: true, position: "none", clock: () => instant });
    expect(store.getState().opening).toBe("starting");
    expect(screen.getByTestId("ride-opening")).toHaveTextContent("Starting your ride…");
    expect(screen.queryByTestId("ride-maneuver")).not.toBeInTheDocument();
    instant = new Date(Date.parse(NOW) + 8_000).toISOString();
    act(() => tick());
    expect(screen.queryByTestId("ride-opening")).not.toBeInTheDocument();
    expect(screen.getByTestId("ride-maneuver")).toHaveTextContent("No GPS fix yet");
  });

  it("finishes the ride through the two-step stop, and clears the pointer", async () => {
    const { store, controller, pointer } = await harness({ position: "fresh" });

    fireEvent.click(screen.getByTestId("ride-stop"));
    expect(screen.getByTestId("ride-stop-confirm")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("ride-finish"));
    await waitFor(() => expect(screen.getByTestId("ride-terminal")).toBeInTheDocument());

    expect(screen.getByTestId("ride-terminal")).toHaveTextContent("Ride finished");
    expect(controller.snapshot()?.endReason).toBe("completed");
    expect(pointer.clears).toBe(1);
    expect(store.getState().stopConfirm).toBe(false);
  });

  it("tells a discarded ride apart from a finished one", async () => {
    const { controller, store } = await harness({ position: "fresh" });
    act(() => store.setState({ statusMessage: "Ride restored. Recording kept, 5.4 mi. It is paused — resume when you're ready." }));

    fireEvent.click(screen.getByTestId("ride-stop"));
    fireEvent.click(screen.getByTestId("ride-discard"));
    await waitFor(() => expect(screen.getByTestId("ride-terminal")).toBeInTheDocument());

    expect(screen.getByTestId("ride-terminal")).toHaveTextContent("Ride discarded");
    // Nothing was kept, so nothing says so, and the one way on is back to the map.
    expect(screen.queryByText(/Recording kept/)).toBeNull();
    expect(screen.queryByTestId("ride-summary-rides")).toBeNull();
    expect(screen.getByTestId("ride-exit")).toHaveTextContent("Done");
    expect(controller.snapshot()?.endReason).toBe("abandoned");
  });

  it("offers an honest empty state when no session is recorded", async () => {
    await harness({ pointerAt: "nothing" });

    // No session is not a failure: the screen says so, keeps the app's own frame
    // (the tab bar every other surface has) and offers the action that starts a
    // ride. `Try again` used to retry a load that had nothing to load.
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-status", "absent");
    expect(screen.getByTestId("ride-recovery")).toHaveTextContent("Ready to ride?");
    // The card is the same empty-state one My rides opens with, and the app's
    // own bar (the bottom tab bar on a phone) is around it.
    expect(screen.getByTestId("ride-recovery").closest(".og-empty-state")).not.toBeNull();
    expect(screen.getByTestId("primary-nav")).toBeInTheDocument();
    const plan = screen.getByRole("link", { name: "Plan a ride" });
    expect(plan).toHaveAttribute("href", "/");
    expect(screen.queryByTestId("ride-retry-recovery")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("keeps Try again for a ride that could not be opened", async () => {
    const { store } = await harness({ pointerAt: "nothing" });

    act(() => {
      store.setState({ status: "unavailable", statusMessage: null });
    });

    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-status", "unavailable");
    expect(screen.getByTestId("ride-retry-recovery")).toHaveTextContent("Try again");
    // Retrying is the point here, so the empty state's invitation is not shown.
    expect(screen.queryByTestId("ride-plan-ride")).not.toBeInTheDocument();
  });

  it("stays minimal once a ride is running: no tab bar in ride mode", async () => {
    await harness({ position: "fresh" });

    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
    expect(screen.queryByTestId("primary-nav")).not.toBeInTheDocument();
  });
});

describe("camera (08 §2, DV-10)", () => {
  it("follows the rider heading-up on the first good fix, and hands the camera back on a pan", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];

    await waitFor(() => expect(store.getState().follow).toBe(true));
    await waitFor(() => expect(host?.follows.length).toBeGreaterThan(0));
    const camera = host?.follows.at(-1);
    // Street level, tilted, and turned to the road ahead.
    expect(camera?.zoom).toBeGreaterThanOrEqual(15);
    expect(camera?.pitch).toBeGreaterThan(0);
    expect(camera?.bearing).not.toBeNull();
    // Following: no Re-center on screen.
    expect(screen.queryByTestId("ride-recenter")).not.toBeInTheDocument();

    act(() => {
      host?.emit({ type: "camera-changed" });
    });
    expect(store.getState()).toMatchObject({ follow: false, cameraHeld: true, rideCamera: null });
    expect(screen.getByTestId("ride-recenter")).toBeVisible();
  });

  it("keeps the rider's own zoom or pan until they ask for a view again", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    await waitFor(() => expect(store.getState().follow).toBe(true));

    act(() => {
      host?.emit({ type: "camera-changed" });
    });
    expect(store.getState()).toMatchObject({ follow: false, cameraHeld: true });
    const fitsWhileHeld = host?.fits.length ?? 0;
    const followsWhileHeld = host?.follows.length ?? 0;
    // A HUD that re-renders while the rider holds the camera must not re-frame it.
    act(() => {
      store.setState({ rerouteMessage: "New route · 3 mi to go" });
    });
    expect(host?.fits.length).toBe(fitsWhileHeld);
    expect(host?.follows.length).toBe(followsWhileHeld);

    fireEvent.click(screen.getByTestId("ride-recenter"));
    expect(store.getState()).toMatchObject({ follow: true, cameraHeld: false });
    await waitFor(() => expect(host?.follows.length).toBeGreaterThan(followsWhileHeld));
    expect(screen.queryByTestId("ride-recenter")).not.toBeInTheDocument();
  });

  it("turns the map from the compass, which appears only while the map is rotated or north-up", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    if (host === undefined) throw new Error("the ride created no map host");
    await waitFor(() => expect(store.getState().follow).toBe(true));

    // Pointing up the road: nothing to turn back, so no compass on screen.
    act(() => {
      host.reportCamera({ bearing: 0, zoom: 16, minZoom: 0, maxZoom: 22, metersPerPixel: 9 });
    });
    expect(screen.queryByTestId("ride-compass")).toBeNull();

    act(() => {
      host.reportCamera({ bearing: 212, zoom: 16, minZoom: 0, maxZoom: 22, metersPerPixel: 9 });
    });
    const headingUp = host.follows.at(-1)?.bearing ?? null;
    expect(headingUp).not.toBeNull();

    // North-up re-issues the follow frame, so this is the same reading the next
    // fix would produce: the map turns.
    fireEvent.click(screen.getByTestId("ride-compass"));
    const northUp = host.follows.at(-1);
    expect(store.getState().northUp).toBe(true);
    expect(northUp?.bearing).toBe(0);
    // The arrow still points up the road: the direction of travel is not the
    // direction the screen is turned.
    expect(host.lastScene()?.riderPosition?.heading).toBe(headingUp);

    expect(screen.getByTestId("ride-compass")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("ride-compass")).toHaveAccessibleName("North up");
    // North-up with a straight map keeps the compass, so heading-up is one tap away.
    act(() => {
      host.reportCamera({ bearing: 0, zoom: 16, minZoom: 0, maxZoom: 22, metersPerPixel: 9 });
    });
    fireEvent.click(screen.getByTestId("ride-compass"));
    expect(store.getState().northUp).toBe(false);
    expect(host.follows.at(-1)?.bearing).toBe(headingUp);
  });

  it("still turns a map the rider has panned, where no follow frame will", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    await waitFor(() => expect(store.getState().follow).toBe(true));

    act(() => {
      host?.emit({ type: "camera-changed" });
    });
    expect(store.getState().follow).toBe(false);

    act(() => {
      host?.reportCamera({ bearing: 40, zoom: 16, minZoom: 0, maxZoom: 22, metersPerPixel: 9 });
    });
    fireEvent.click(screen.getByTestId("ride-compass"));
    expect(host?.northResets).toBe(1);
    expect(store.getState().northUp).toBe(true);
  });

  it("zooms in and out from two 56 px halves on the rail, and keeps following", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    await waitFor(() => expect(store.getState().follow).toBe(true));
    const host = hosts.hosts[0];
    act(() => {
      host?.reportCamera({ bearing: 40, zoom: 16, minZoom: 0, maxZoom: 22, metersPerPixel: 9 });
    });
    const zoomIn = within(screen.getByTestId("ride-zoom")).getByTestId("map-zoom-in");
    const zoomOut = within(screen.getByTestId("ride-zoom")).getByTestId("map-zoom-out");

    fireEvent.click(zoomIn);
    // One press, one step, kept as the follow camera's own level: a glove that
    // zooms in does not stop the map following the road.
    expect(store.getState().zoomHold?.zoom).toBe(17);
    expect(store.getState().follow).toBe(true);
    expect(host?.follows.at(-1)?.zoom).toBe(17);

    act(() => {
      host?.reportCamera({ bearing: 40, zoom: 17, minZoom: 0, maxZoom: 22, metersPerPixel: 4.5 });
    });
    fireEvent.click(zoomOut);
    expect(store.getState().zoomHold?.zoom).toBe(16);
    // The ride camera owns the map while following; the renderer is not asked to
    // zoom a second time from under it.
    expect(host?.zooms).toHaveLength(0);
  });

  it("zooms a map the rider has panned through the host's own zoom call", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    await waitFor(() => expect(store.getState().follow).toBe(true));
    // The rider drags the map: the camera is theirs, so there is no follow frame
    // to re-issue and the press goes to the renderer.
    act(() => host?.emit({ type: "camera-changed" }));
    expect(store.getState().follow).toBe(false);

    fireEvent.click(within(screen.getByTestId("ride-zoom")).getByTestId("map-zoom-in"));
    fireEvent.click(within(screen.getByTestId("ride-zoom")).getByTestId("map-zoom-out"));
    expect(host?.zooms).toEqual([1, -1]);
  });

  it("wears the rail's paper discs at 56 px, and hides the planner's own column", () => {
    const rule = (selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };
    const half = rule(".og-ride__rail-zoom .og-map__zoom");
    expect(half).toMatch(/width:\s*56px/);
    expect(half).toMatch(/height:\s*56px/);
    expect(half).toMatch(/background:\s*var\(--og-surface\)/);
    // Two halves, one pill, on every width: the column never grows a third row
    // beside the maneuver card.
    expect(rule(".og-ride__rail-zoom")).toMatch(/display:\s*flex/);
    expect(rule(".og-ride__rail-zoom") + half).not.toMatch(/(animation|transition):/);
    // The planner map's own column (compass, + / -) stays hidden on the ride.
    const globals = appCss();
    const at = globals.indexOf(".og-ride__map .og-map__cluster");
    expect(at).toBeGreaterThan(-1);
    expect(globals.slice(at, globals.indexOf("}", at))).toMatch(/display:\s*none/);
  });

  it("snaps back to following 10 s after the rider's last pan", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    await waitFor(() => expect(store.getState().follow).toBe(true));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => {
        host?.emit({ type: "camera-changed" });
      });
      act(() => {
        vi.advanceTimersByTime(6_000);
        host?.emit({ type: "camera-changed" });
      });
      act(() => {
        vi.advanceTimersByTime(6_000);
      });
      // Only 6 s since the last touch: still the rider's.
      expect(store.getState().follow).toBe(false);
      act(() => {
        vi.advanceTimersByTime(4_500);
      });
      expect(store.getState()).toMatchObject({ follow: true, cameraHeld: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers no Re-center without a position", async () => {
    const { store } = await harness({ position: "none" });

    expect(store.getState().viewModel?.controls.recenter).toEqual({
      enabled: false,
      reason: "There is no position to center on yet.",
    });
    expect(screen.queryByTestId("ride-recenter")).not.toBeInTheDocument();
  });
});

describe("the surface coming up, on the maneuver card", () => {
  async function ridingATurn() {
    const loaded = await harness({ position: "fresh", instruction: "turn" });
    expect(loaded.store.getState().viewModel?.guidance.kind).toBe("maneuver");
    return loaded;
  }

  function withSurface(
    store: Awaited<ReturnType<typeof harness>>["store"],
    surfaceAhead: { readonly kind: "paved" | "gravel" | "dirt" | "unknown"; readonly text: string; readonly inMeters?: number } | null,
  ): void {
    const viewModel = store.getState().viewModel;
    if (viewModel === null) throw new Error("no view model");
    act(() => store.setState({ viewModel: { ...viewModel, surfaceAhead: surfaceAhead === null ? null : { inMeters: 640, ...surfaceAhead } } }));
  }

  it("shows one line and a swatch inside the card when the plan measured the surface", async () => {
    const { store } = await ridingATurn();
    withSurface(store, { kind: "gravel", text: "Gravel in 0.4 mi" });

    const line = screen.getByTestId("ride-surface-ahead");
    expect(line).toHaveTextContent("Gravel in 0.4 mi");
    expect(line).toHaveAttribute("data-surface", "gravel");
    expect(screen.getByTestId("ride-maneuver")).toContainElement(line);
    expect(screen.getByTestId("ride-surface-swatch")).toHaveAttribute("data-surface", "gravel");
    // Under the turn, never ahead of it.
    expect(screen.getByTestId("ride-maneuver-distance").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("names a surface miles off only when it is near, on the redesigned card", async () => {
    const { store } = await ridingATurn();
    withSurface(store, { kind: "unknown", text: "Unknown surface in 13 mi", inMeters: 20_900 });
    expect(screen.queryByTestId("ride-surface-ahead")).toBeNull();
    withSurface(store, { kind: "unknown", text: "Unknown surface in 4.9 mi", inMeters: 7_900 });
    expect(screen.getByTestId("ride-surface-ahead")).toHaveTextContent("Unknown surface in 4.9 mi");
  });

  it("says an unmeasured stretch as unknown, never as paved", async () => {
    const { store } = await ridingATurn();
    withSurface(store, { kind: "unknown", text: "Surface not known for 1.3 mi" });

    expect(screen.getByTestId("ride-surface-ahead")).toHaveTextContent("Surface not known for 1.3 mi");
    expect(screen.getByTestId("ride-surface-swatch")).toHaveAttribute("data-surface", "unknown");
    expect(screen.getByTestId("ride-surface-ahead")).not.toHaveTextContent(/pavement/i);
  });

  it("is absent on a ride with no surface data, and while the card is not a maneuver", async () => {
    const { store } = await ridingATurn();
    expect(store.getState().viewModel?.surfaceAhead).toBeNull();
    expect(screen.queryByTestId("ride-surface-ahead")).toBeNull();
    expect(screen.queryByTestId("ride-surface-swatch")).toBeNull();

    withSurface(store, { kind: "dirt", text: "Dirt in 0.2 mi" });
    expect(screen.getByTestId("ride-surface-ahead")).toBeInTheDocument();
    withSurface(store, null);
    expect(screen.queryByTestId("ride-surface-ahead")).toBeNull();
  });
});

describe("round 2: starting off route, the paused card, music, the menu button", () => {
  it("shows the whole route's distance and arrival while the ride starts off the line, never a dash", async () => {
    await harness({
      position: "fresh",
      instruction: "turn",
      offRoute: "off-route",
      telemetry: () => ({
        routeProgress: null,
        remainingDistanceMeters: null,
        remainingDurationSeconds: null,
        etaIso: null,
        distanceFromRouteMeters: 67,
      }),
    });
    await waitFor(() => expect(screen.getByTestId("ride-metric-value-1").textContent).not.toBe("—"));
    expect(screen.getByTestId("ride-metric-value-1").textContent).toMatch(/^\d/);
  });

  it("opens the sheet from the Menu button, found by its test id", async () => {
    await harness({ position: "fresh" });
    const menu = screen.getByTestId("ride-menu");
    expect(menu).toHaveTextContent("Menu");
    fireEvent.click(menu);
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
  });

  it("a paused ride is one compact card with Resume, and no second status pill", async () => {
    const { store } = await harness({ position: "fresh", instruction: "turn" });
    await act(async () => {
      await store.getState().pause();
    });
    await waitFor(() => expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "suspended"));
    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-compact", "true");
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("Ride paused");
    // The menu stays shut on a pause: the card's Resume is the one.
    expect(screen.getAllByRole("button", { name: "Resume" })).toEqual([screen.getByTestId("ride-card-resume")]);
    expect(screen.queryByTestId("ride-toast")).toBeNull();
  });
});

describe("the strip and the sheet while riding a route (ride overhaul)", () => {
  const HELD = {
    routeProgress: 0.5,
    remainingDistanceMeters: 4_800,
    remainingDurationSeconds: 600,
    etaIso: "2026-09-21T14:10:00.000Z",
  };

  it("keeps the last known distance left and arrival while off the route, never a dash", async () => {
    let offset: number | null = null;
    const { tick, controller } = await harness({
      position: "fresh",
      instruction: "turn",
      readRouteLine: async () => NEAR_LINE,
      telemetry: () => ({ ...HELD, distanceFromRouteMeters: offset }),
    });
    expect(screen.getByTestId("ride-metric-slot-1")).toHaveAttribute("data-metric", "route.distanceRemaining");
    expect(screen.getByTestId("ride-metric-slot-2")).toHaveAttribute("data-metric", "route.eta");
    expect(screen.getByTestId("ride-metric-value-1")).toHaveTextContent("3.0");
    const arrival = screen.getByTestId("ride-metric-value-2").textContent;
    expect(arrival).toMatch(/^\d{1,2}:\d{2}$/);

    offset = 67;
    await act(async () => {
      await controller.dispatch(offRouteChangedEvent("off-route", NOW));
      tick();
    });
    expect(screen.getByTestId("ride-maneuver")).toHaveAttribute("data-kind", "suspended");
    expect(screen.getByTestId("ride-metric-value-1")).toHaveTextContent("3.0");
    expect(screen.getByTestId("ride-metric-value-2").textContent).not.toBe("—");
    expect(screen.getByTestId("ride-metric-value-2").textContent).toMatch(/^\d{1,2}:\d{2}$/);
  });

  it("End ride in the sheet asks once, with Save, Discard and Keep riding", async () => {
    const { store } = await harness({ position: "fresh" });
    fireEvent.click(screen.getByTestId("ride-menu"));
    const end = screen.getByTestId("ride-stop");
    expect(end).toHaveTextContent("End ride");
    expect(end).toBeVisible();
    fireEvent.click(end);
    expect(store.getState().stopConfirm).toBe(true);
    // One word for ending, and three plain answers.
    expect(screen.getByTestId("ride-stop-confirm")).toHaveTextContent("End this ride?");
    expect(screen.getByTestId("ride-finish")).toHaveTextContent("End ride");
    expect(screen.getByTestId("ride-discard")).toHaveTextContent("Discard");
    expect(screen.getByTestId("ride-keep-riding")).toHaveTextContent("Keep riding");
    expect(screen.queryByText(/finish/i)).toBeNull();
    fireEvent.click(screen.getByTestId("ride-keep-riding"));
    expect(store.getState().stopConfirm).toBe(false);
  });

  it("a swipe down puts the menu away, and Keep riding goes back to the map, not the menu (owner, 2026-12-25)", async () => {
    const { store } = await harness({ position: "fresh" });
    fireEvent.click(screen.getByTestId("ride-menu"));
    const panel = screen.getByTestId("ride-panel");
    expect(panel).toBeVisible();
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 120 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 104, clientY: 240 }] });
    fireEvent.touchEnd(panel);
    expect(panel).not.toBeVisible();

    // A short drag or a sideways one is a tap or a scroll, not a dismissal.
    fireEvent.click(screen.getByTestId("ride-menu"));
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 120 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 220, clientY: 160 }] });
    fireEvent.touchEnd(panel);
    expect(panel).toBeVisible();

    fireEvent.click(screen.getByTestId("ride-stop"));
    expect(store.getState().stopConfirm).toBe(true);
    fireEvent.click(screen.getByTestId("ride-keep-riding"));
    expect(store.getState().stopConfirm).toBe(false);
    expect(panel).not.toBeVisible();

    // A swipe on the question is its safe answer, Keep riding.
    fireEvent.click(screen.getByTestId("ride-end"));
    expect(store.getState().stopConfirm).toBe(true);
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 120 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 100, clientY: 260 }] });
    fireEvent.touchEnd(panel);
    expect(store.getState().stopConfirm).toBe(false);
    expect(panel).not.toBeVisible();
  });

  it("the strip's X is the way out without the Menu: it asks the same question, and Keep riding backs out", async () => {
    const { store } = await harness({ position: "fresh" });
    const end = screen.getByTestId("ride-end");
    expect(end).toHaveAccessibleName("End ride");
    expect(end).toBeEnabled();
    fireEvent.click(end);
    expect(store.getState().stopConfirm).toBe(true);
    expect(screen.getByTestId("ride-stop-confirm")).toHaveTextContent("End this ride?");
    expect(screen.getByTestId("ride-discard")).toBeVisible();
    // The question takes the focus to its safe answer, and gives it back to End.
    expect(screen.getByTestId("ride-keep-riding")).toHaveFocus();
    fireEvent.click(screen.getByTestId("ride-keep-riding"));
    expect(store.getState().stopConfirm).toBe(false);
    expect(store.getState().viewModel?.controls.finish.enabled).toBe(true);
    expect(screen.getByTestId("ride-end")).toHaveFocus();
  });

  it("stopping the route follows says so plainly, and never promises a recording that is not running", async () => {
    const { store, controller } = await harness({ position: "fresh" });
    const sessionId = controller.snapshot()?.sessionId;
    fireEvent.click(screen.getByTestId("ride-menu"));
    const cancel = screen.getByTestId("continue-free-ride");
    expect(cancel).toHaveTextContent("Stop following this route");
    // OG-18: nothing is recording here, so the hint says "Keep riding" only.
    expect(cancel).toHaveTextContent("Keep riding");
    expect(cancel).not.toHaveTextContent("recording");
    await act(async () => {
      fireEvent.click(cancel);
    });
    await waitFor(() => expect(store.getState().navigation?.activity).toBe("free"));
    // Same session, nothing thrown away; there is no route left to stop following.
    expect(controller.snapshot()?.sessionId).toBe(sessionId);
    expect(screen.queryByTestId("continue-free-ride")).toBeNull();
  });

  it("offers the route stop only on a guided ride, never on Free Ride", async () => {
    const { store } = await harness({ position: "fresh" });
    await act(async () => {
      await store.getState().continueFreeRide();
    });
    await waitFor(() => expect(store.getState().navigation?.activity).toBe("free"));
    expect(screen.queryByTestId("continue-free-ride")).toBeNull();
    expect(screen.getByTestId("ride-stop")).toHaveTextContent("End ride");
  });

  it("keeps the off-route card compact with one 56 px action", () => {
    const rule = (selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };
    expect(rule('.og-ride__maneuver[data-kind="suspended"][data-compact="true"] .og-ride__off-route-action')).toMatch(/min-height:\s*56px/);
    // Title is the page's 20 px headline, 700; the card has no fixed tall minimum.
    const title = rule(".og-ride__maneuver-suspended");
    // The ride's street size, which is the page's 20 px headline.
    expect(title).toMatch(/font-size:\s*20px/);
    expect(title).toMatch(/font-weight:\s*700/);
    expect(rule('.og-ride__maneuver[data-kind="suspended"][data-compact="true"]')).toMatch(/min-height:\s*0/);
  });
});

describe("the emergency card (HIKE-MODE-PLAN H4)", () => {
  it("is the Menu's first row and carries the live fix, 911 and sharing", async () => {
    await harness({ position: "fresh" });
    fireEvent.click(screen.getByTestId("ride-menu"));
    fireEvent.click(screen.getByTestId("ride-emergency"));
    expect(screen.getByTestId("emergency-card")).toBeInTheDocument();
    // The rider's own fix, printed as decimal degrees and as a grid reference.
    expect(screen.getByTestId("emergency-decimal")).toHaveTextContent("40.13850, -75.43850");
    expect(screen.getByTestId("emergency-usng")).toHaveTextContent("18T VK 62645 43221");
    expect(screen.getByTestId("emergency-accuracy")).toHaveTextContent("±6 m");
    expect(screen.getByTestId("emergency-call")).toHaveAttribute("href", "tel:911");
    // The ride map holds no road features of its own and no source is wired in
    // this harness, so the road is honestly unknown rather than absent.
    expect(screen.getByTestId("emergency-road")).toHaveTextContent("Unknown");
    fireEvent.click(screen.getByTestId("emergency-close"));
    expect(screen.queryByTestId("emergency-card")).toBeNull();
  });

  it("says the card is waiting for GPS instead of printing a position", async () => {
    await harness({ position: "none" });
    fireEvent.click(screen.getByTestId("ride-emergency"));
    expect(screen.getByTestId("emergency-no-fix")).toHaveTextContent("No GPS fix yet");
    expect(screen.queryByTestId("emergency-decimal")).toBeNull();
    expect(screen.getByTestId("emergency-share")).toBeDisabled();
    expect(screen.getByTestId("emergency-call")).toHaveAttribute("href", "tel:911");
  });
});

describe("the sheet waits for the rider (audit 8)", () => {
  it("counts semantic clicks as activity and lets the rider ask to end again", async () => {
    await harness({ position: "fresh" });
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("ride-menu"));
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });

    // Assistive activation dispatches a click without a pointer or key event.
    fireEvent.click(screen.getByTestId("ride-mute"));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    fireEvent.click(screen.getByTestId("ride-mute")); // Restore the shared voice preference.

    fireEvent.click(screen.getByTestId("ride-stop"));
    expect(screen.getByTestId("ride-stop-confirm")).toBeVisible();
    fireEvent.click(screen.getByTestId("ride-keep-riding"));
    fireEvent.click(screen.getByTestId("ride-stop"));
    expect(screen.getByTestId("ride-stop-confirm")).toBeVisible();

    fireEvent.click(screen.getByTestId("ride-keep-riding"));
    await act(async () => { await vi.advanceTimersByTimeAsync(8_100); });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
  });

  /** Gas along the route, so the "Add a stop" finder has a list to show. */
  function stopLayers(): MapLayersSource {
    return {
      load: vi.fn(async () => ({ features: [], unavailable: [] })),
      trafficTileUrl: null,
      along: vi.fn(async () => ({
        available: true,
        stops: [{
          feature: {
            id: "osm:node/7",
            layerId: "fuel" as const,
            name: "Sunoco",
            detail: null,
            weight: null,
            geometry: { type: "Point" as const, coordinates: [-75.42, 40.11] as const },
          },
          alongMeters: 2_600,
          offMeters: 20,
        }],
      })),
    };
  }

  async function stoppedAtAGasList(): Promise<void> {
    fireEvent.click(screen.getByTestId("ride-menu"));
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    fireEvent.click(screen.getByTestId("ride-add-stop"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("ride-fuel-ahead"));
      // The along-route answer lands on the next microtask.
      await Promise.resolve();
    });
    expect(screen.getByTestId("ride-fuel-list")).toBeVisible();
  }

  it("holds the open sheet while a station list is showing, and closes an idle one after 8 s", async () => {
    await harness({
      position: "fresh",
      mapLayersSource: stopLayers(),
      reroutePlanner: { plan: vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const })) },
    });
    vi.useFakeTimers();
    await stoppedAtAGasList();

    // A rider reading four station names is not idle: 8 s later the sheet, and
    // the list they were reading, are still there.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    expect(screen.getByTestId("ride-fuel-list")).toBeVisible();

    // Closed by the rider, the sheet goes back to its own clock and closes.
    fireEvent.click(screen.getByTestId("ride-add-stop"));
    expect(screen.queryByTestId("ride-fuel-list")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_100);
    });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
  });

  it("holds the sheet while the loop-length picker is open", async () => {
    const { store } = await harness({ position: "fresh" });
    // A Free Ride: the loop picker lives in its sheet.
    const base = store.getState().navigation!;
    const navigation = { ...base, activity: "free" as const, plan: { ...base.plan, route: null } };
    const viewModel = buildRideFocusViewModel({
      navigation,
      environment: { locationPermission: "granted", wakeLock: "active", speech: "ready" },
      suggestions: "on",
      now: NOW,
    });
    act(() => store.setState({ navigation, viewModel }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("ride-menu"));
    fireEvent.click(screen.getByTestId("free-ride-loop"));
    expect(screen.getByTestId("free-ride-loop-lengths")).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    // The rider was choosing a length, not idling: the picker is still there.
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    expect(screen.getByTestId("free-ride-loop-lengths")).toBeVisible();
  });

  it("holds the sheet while the stop question is open, however long it takes", async () => {
    const { store } = await harness({ position: "fresh" });
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("ride-menu"));
    fireEvent.click(screen.getByTestId("ride-stop"));
    expect(store.getState().stopConfirm).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    expect(screen.getByTestId("ride-stop-confirm")).toBeVisible();
  });
});

/** Gas/Food lookups exist, so "Add a stop" is one of the Menu's own rows. */
function stopLayersSource(): MapLayersSource {
  return {
    load: vi.fn(async () => ({ features: [], unavailable: [] })),
    trafficTileUrl: null,
    along: vi.fn(async () => ({ available: true as const, stops: [] })),
  };
}

/** A ride that can replan, which is what gives the Menu its stop and reroute rows. */
function replanner(): GuidedReroutePlanner {
  return { plan: vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const })) };
}

/** Reads as "a comes before b in the document a rider reads". */
function before(a: HTMLElement, b: HTMLElement): void {
  expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

/** A safety double: nothing shared, nothing suspicious, every call recorded. */
function safetyDouble(live: Partial<RideSafetySnapshot["live"]> = {}) {
  const state: RideSafetySnapshot = {
    live: { status: "off", followUrl: null, alert: null, lastSentAt: null, pending: 0, error: null, ...live },
    crash: { phase: "idle", suspected: null, secondsRemaining: null },
  };
  const safety: RideSafety = {
    snapshot: () => state,
    crashNow: () => state.crash,
    subscribe: () => () => undefined,
    startSharing: vi.fn(async () => "https://opengravel.example/follow/tok_1"),
    stopSharing: vi.fn(async () => undefined),
    acceptFix: vi.fn(),
    acceptMotion: vi.fn(),
    imOkay: vi.fn(),
    alertNow: vi.fn(),
    imOkayNow: vi.fn(),
    restore: vi.fn(),
    suspend: vi.fn(),
    dispose: vi.fn(),
  };
  return safety;
}

describe("the ride menu, in the order a rider needs it", () => {
  function musicPlayer(snapshot: SpotifyPlayerSnapshot): SpotifyPlayerPort {
    return {
      snapshot: () => snapshot,
      subscribe: (listener) => { listener(snapshot); return () => undefined; },
      dispose: vi.fn(),
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      togglePlayPause: vi.fn(async () => undefined),
      skipToPrevious: vi.fn(async () => undefined),
      skipToNext: vi.fn(async () => undefined),
      openSpotify: vi.fn(async () => undefined),
    };
  }

  const connectedMusic: SpotifyPlayerSnapshot = {
    connection: "connected",
    isPlaying: true,
    track: { uri: "spotify:track:1", title: "Open Road", artist: "Fixture Artist", artworkDataUrl: null },
    errorMessage: null,
  };

  it("opens on Emergency, then Pause and End ride, then Add a stop, New route from here and the gas line", async () => {
    await harness({
      position: "fresh",
      mapLayersSource: stopLayersSource(),
      reroutePlanner: replanner(),
      usableRangeMiles: 150,
    });
    fireEvent.click(screen.getByTestId("ride-menu"));

    // Emergency is the first thing in the Menu, in its own group.
    const emergency = screen.getByTestId("ride-emergency");
    expect(emergency).toHaveTextContent("Emergency");
    const first = screen.getByTestId("ride-panel").firstElementChild as HTMLElement;
    expect(first.contains(emergency)).toBe(true);

    const addStop = screen.getByTestId("ride-add-stop");
    expect(addStop).toHaveTextContent("Add a stop");
    expect(addStop).toHaveTextContent("Gas, food or anywhere");
    before(emergency, screen.getByTestId("ride-pause"));
    before(screen.getByTestId("ride-pause"), screen.getByTestId("ride-stop"));
    before(screen.getByTestId("ride-stop"), addStop);
    before(addStop, screen.getByTestId("ride-reroute"));
    expect(screen.getByTestId("ride-reroute")).toHaveTextContent("New route from here");
    before(screen.getByTestId("ride-reroute"), screen.getByTestId("ride-fuel"));
  });

  it("is one grouped list: Pause and End ride, Stops and fuel, Sound, Screen, More, then the quiet way out", async () => {
    await harness({ position: "fresh", mapLayersSource: stopLayersSource(), reroutePlanner: replanner(), safety: safetyDouble() });
    fireEvent.click(screen.getByTestId("ride-menu"));

    const order = [
      "ride-emergency",
      "ride-pause",
      "continue-free-ride",
      "ride-stop",
      "ride-add-stop",
      "ride-reroute",
      "ride-sound",
      "ride-style",
      "ride-menu-more",
      "ride-exit",
    ].map((id) => screen.getByTestId(id));
    order.slice(1).forEach((row, index) => before(order[index]!, row));
    expect(screen.getByTestId("ride-stop")).toHaveTextContent("End ride");
    // Live sharing and the GPS details are one row each under More, and the
    // detail is closed until the rider opens it.
    const more = screen.getByTestId("ride-menu-more");
    expect(more).toContainElement(screen.getByTestId("ride-share-live"));
    expect(more).toContainElement(screen.getByTestId("ride-gps-details"));
    expect(screen.getByTestId("ride-gps-details")).not.toHaveAttribute("open");
    expect(more).not.toHaveAttribute("open");
  });

  it("opens with no input field on screen, and the live-share form appears only when asked for", async () => {
    const safety = safetyDouble();
    await harness({ position: "fresh", mapLayersSource: stopLayersSource(), reroutePlanner: replanner(), safety });
    fireEvent.click(screen.getByTestId("ride-menu"));
    const panel = screen.getByTestId("ride-panel");

    expect(panel.querySelectorAll("input, textarea, select")).toHaveLength(0);
    expect(screen.queryByTestId("ride-live-share")).toBeNull();

    const row = screen.getByTestId("ride-share-live");
    expect(row).toHaveTextContent("Share live location");
    expect(row).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("ride-live-share")).toBeInTheDocument();
    expect(screen.getByTestId("ride-live-start")).toHaveTextContent("Share live location");
    expect(panel.querySelectorAll("input")).toHaveLength(2);
    // Opening the form shares nothing by itself.
    expect(safety.startSharing).not.toHaveBeenCalled();

    fireEvent.click(row);
    expect(panel.querySelectorAll("input")).toHaveLength(0);
  });

  it("says on its row that a live link is on, without opening the form", async () => {
    await harness({
      position: "fresh",
      safety: safetyDouble({ status: "sharing", followUrl: "https://opengravel.example/follow/tok_1", lastSentAt: Date.now() }),
    });
    fireEvent.click(screen.getByTestId("ride-menu"));
    expect(screen.getByTestId("ride-share-live")).toHaveTextContent("Sharing now");
    expect(screen.queryByTestId("ride-live-share")).toBeNull();
  });

  it("switches the voice from the Sound row, the same switch as the rail's Mute", async () => {
    await harness({ position: "fresh" });
    fireEvent.click(screen.getByTestId("ride-menu"));
    const sound = screen.getByTestId("ride-sound");
    const mute = screen.getByTestId("ride-mute");
    expect(sound).toHaveAttribute("role", "switch");
    const wasOn = sound.getAttribute("aria-checked") === "true";

    fireEvent.click(sound);
    expect(sound).toHaveAttribute("aria-checked", wasOn ? "false" : "true");
    expect(mute).toHaveAttribute("aria-pressed", wasOn ? "true" : "false");
    fireEvent.click(mute);
    expect(sound).toHaveAttribute("aria-checked", wasOn ? "true" : "false");
  });

  it("turns the map north-up from a Screen row, because a phone has no compass button", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    await waitFor(() => expect(store.getState().follow).toBe(true));
    fireEvent.click(screen.getByTestId("ride-menu"));
    const northUp = screen.getByTestId("ride-north-up");
    expect(northUp).toHaveAttribute("aria-checked", "false");

    fireEvent.click(northUp);
    expect(store.getState().northUp).toBe(true);
    expect(northUp).toHaveAttribute("aria-checked", "true");
    expect(host?.follows.at(-1)?.bearing).toBe(0);
    fireEvent.click(northUp);
    expect(store.getState().northUp).toBe(false);
  });

  it("never shows a Spotify set-up row, or its developer message, in the sheet", async () => {
    await harness({
      position: "fresh",
      mapLayersSource: stopLayersSource(),
      spotifyPlayer: musicPlayer({
        connection: "error",
        isPlaying: false,
        track: null,
        errorMessage: "This OpenGravel origin is not registered for Spotify.",
      }),
      reroutePlanner: replanner(),
    });
    fireEvent.click(screen.getByTestId("ride-menu"));

    expect(screen.queryByText(/not registered for Spotify/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Setup" })).toBeNull();
    expect(screen.queryByTestId("ride-music")).toBeNull();
    // Nothing at all is said about music: the menu starts with the ride.
    expect(screen.queryByText(/spotify/i)).toBeNull();
  });

  it("keeps connected music on the map above the strip, not among the sheet's rows", async () => {
    await harness({ position: "fresh", spotifyPlayer: musicPlayer(connectedMusic) });

    const row = screen.getByTestId("ride-music");
    expect(screen.getByTestId("ride-music-line")).toHaveTextContent("Open Road · Fixture Artist");
    expect(screen.getByTestId("ride-panel")).not.toContainElement(row);
  });

  it("lets the end question take the sheet's place instead of stacking rows under it", async () => {
    await harness({
      position: "fresh",
      mapLayersSource: stopLayersSource(),
      reroutePlanner: replanner(),
      usableRangeMiles: 150,
    });
    fireEvent.click(screen.getByTestId("ride-menu"));
    fireEvent.click(screen.getByTestId("ride-stop"));

    expect(screen.getByTestId("ride-stop-confirm")).toHaveTextContent("End this ride?");
    // No row is left underneath to be mistaken for an answer to the question.
    for (const id of [
      "ride-add-stop",
      "ride-reroute",
      "ride-fuel",
      "ride-pause",
      "recording-hud",
      "ride-style",
      "continue-free-ride",
      "ride-stop",
      "ride-exit",
    ]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    // And the three answers are the sheet's whole content.
    const sheet = screen.getByTestId("ride-panel");
    expect(sheet).toContainElement(screen.getByTestId("ride-finish"));
    expect(sheet).toContainElement(screen.getByTestId("ride-discard"));
    expect(sheet).toContainElement(screen.getByTestId("ride-keep-riding"));
  });
});

describe("route progress on the map (08 §5)", () => {
  const progress = (routeProgress: number): RideFocusTelemetryProvider => () => ({
    routeProgress,
    remainingDistanceMeters: 1_200,
    remainingDurationSeconds: 240,
    etaIso: null,
  });

  it("dims the part of the line already ridden and keeps the road ahead bright", async () => {
    const { hosts } = await harness({ position: "fresh", telemetry: progress(0.5) });

    await waitFor(() => {
      const scene = hosts.hosts[0]?.lastScene();
      expect(scene?.routes.map((route) => route.state)).toEqual(["selected", "travelled"]);
    });
    const routes = hosts.hosts[0]?.lastScene()?.routes ?? [];
    const ridden = routes.find((route) => route.state === "travelled")?.geometry ?? [];
    const ahead = routes.find((route) => route.state === "selected")?.geometry ?? [];
    // Half of the fixture line, and the two halves meet where the rider is.
    expect(ridden[0]).toEqual(LINE[0]);
    expect(ridden.at(-1)?.lon).toBeCloseTo(-75.43, 3);
    expect(ahead[0]).toEqual(ridden.at(-1));
    expect(ahead.at(-1)).toEqual(LINE.at(-1));
  });

  it("never splits on a progress answer the matcher is not standing behind", async () => {
    // A stale fix has no current progress to draw: the whole line stays ahead.
    const stale = await harness({ position: "stale", telemetry: progress(0.5) });
    await waitFor(() => expect(stale.hosts.hosts[0]?.lastScene()).not.toBeNull());
    expect(stale.hosts.hosts[0]?.lastScene()?.routes).toHaveLength(1);

    // The same fraction with the matcher off the line is not progress along it.
    const off = await harness({ position: "fresh", telemetry: progress(0.5), offRoute: "off-route" });
    await waitFor(() => expect(off.hosts.hosts[0]?.lastScene()).not.toBeNull());
    expect(off.hosts.hosts[0]?.lastScene()?.routes).toHaveLength(1);
    expect(off.hosts.hosts[0]?.lastScene()?.routes[0]?.state).toBe("selected");
  });
});

describe("12 §10 touch targets", () => {
  it("gives every primary control the 56 px hit-area class", async () => {
    await harness({ position: "fresh" });

    expect(screen.getByTestId("ride-exit")).toHaveClass("og-ride__action");
    // The Menu's rows are the same glove size.
    for (const id of ["ride-emergency", "ride-pause", "ride-stop"]) {
      expect(screen.getByTestId(id)).toHaveClass("og-ride__sheet-row");
    }
  });

  it("declares the 56 px hit area and the dark chrome in the stylesheet", () => {
    const rule = (selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };

    const action = rule(".og-ride__action");
    expect(action).toMatch(/min-height:\s*56px/);
    expect(action).toMatch(/min-width:\s*56px/);
    // The off-route recovery's labels are the page's body size, not 15 px.
    expect(action).toMatch(/font-size:\s*var\(--og-text-body\)/);
    // DV-10: the strip's exit button and the sheet's rows are glove-sized too.
    const end = rule(".og-ride__strip-end");
    expect(end).toMatch(/width:\s*56px/);
    expect(end).toMatch(/height:\s*56px/);
    expect(rule(".og-ride__sheet-row")).toMatch(/min-height:\s*56px/);
    // DV-10's glove rail: 56 px round buttons, spaced so a thumb cannot reach two.
    const rail = rule(".og-ride__rail-button");
    expect(rail).toMatch(/width:\s*56px/);
    expect(rail).toMatch(/height:\s*56px/);
    expect(rule(".og-ride__rail")).toMatch(/gap:\s*12px/);
    // The compass needle is the map's rotation, drawn in the theme's own ink.
    expect(rule(".og-ride__compass-needle")).toMatch(/rotate\(calc\(var\(--og-bearing/);

    // DESIGN.md §3/§5 (v3): the ride follows Day and Night like every screen;
    // Night is fully dark because its tokens and its basemap are.
    const ride = rule(".og-ride");
    expect(ride).toMatch(/background:\s*var\(--og-map-canvas\)/);
    expect(ride).toMatch(/color:\s*var\(--og-ink\)/);
    expect(ride).not.toMatch(/prefers-color-scheme/);
  });

  it("follows the sun on Auto: dusk darkens the screen and the map, without storing a choice", async () => {
    // 02:00Z at the fixture's own coordinate: the sun set hours ago.
    const { hosts, store } = await harness({
      position: "fresh",
      nightLook: true,
      at: "2026-09-22T02:00:00.000Z",
    });

    expect(store.getState().sunlight).toBe("night");
    expect(document.documentElement.dataset["theme"]).toBe("night");
    // The map opens in the same night rather than turning a frame later.
    expect(hosts.options.at(-1)?.basemapLook).toBe("night");
    // The sun is a fact about now, not a choice: Auto is still what is stored.
    expect(window.localStorage.getItem("og-appearance")).toBeNull();
    expect(screen.getByTestId("ride-display-auto")).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the phone's own theme in daylight, and never decides it from the clock hour alone", async () => {
    // The shared fixture instant is late morning at the same coordinate.
    const { store } = await harness({ position: "fresh" });
    expect(store.getState().sunlight).toBe("day");
    expect(screen.getByTestId("ride-display-auto")).toHaveAttribute("aria-pressed", "true");
  });

  it("turns the screen Day or Night from the sheet, with Auto following the sun", async () => {
    await harness({ position: "fresh" });

    expect(screen.getByTestId("ride-display")).toHaveAccessibleName("Screen");
    expect(screen.getByTestId("ride-display-auto")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("ride-display-night"));
    expect(document.documentElement.dataset["theme"]).toBe("night");
    expect(screen.getByTestId("ride-display-night")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("ride-display-day"));
    expect(document.documentElement.dataset["theme"]).toBe("day");

    // Back to the device's own choice, so this file leaves no mode behind.
    fireEvent.click(screen.getByTestId("ride-display-auto"));
    expect(screen.getByTestId("ride-display-auto")).toHaveAttribute("aria-pressed", "true");
  });

  it("gives the off-route card and the recording indicator their own fixed geometry", () => {
    const css = appCss();
    const rule = (selector: string, from = 0): string => {
      const start = css.indexOf(`${selector} {`, from);
      expect(start).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf("}", start));
    };

    // The suspended card grew a row of recovery controls; the box stays fixed
    // so nothing re-lays out under a thumb at speed.
    const suspended = rule('.og-ride__maneuver[data-kind="suspended"]');
    expect(suspended).toMatch(/min-height:\s*124px/);
    // Landscape: the same row at 116 px.
    const landscape = rule('.og-ride__maneuver[data-kind="suspended"]', css.lastIndexOf('.og-ride__maneuver[data-kind="suspended"] {'));
    expect(landscape).toMatch(/min-height:\s*116px/);

    // Both recovery controls are 56 px, side by side.
    const row = rule(".og-ride__off-route-actions");
    expect(row).toMatch(/display:\s*flex/);
    // The sheet toggle keeps its 56×56 target.
    const toggle = rule(".og-ride-metrics__toggle");
    expect(toggle).toMatch(/width:\s*(56px|var\(--og-touch-ride\))/);
    expect(toggle).toMatch(/height:\s*(56px|var\(--og-touch-ride\))/);
    // Recording is one line above the readouts, and the strip is taller by
    // exactly that line so nothing stacked over it moves onto it.
    expect(rule('.og-ride[data-recording="true"]')).toMatch(
      /--og-ride-strip-live-h:\s*calc\(var\(--og-ride-strip-h\)\s*\+\s*20px\)/,
    );
    expect(rule(".og-ride__strip")).toMatch(/height:\s*var\(--og-ride-strip-live-h\)/);
    expect(rule(".og-ride__recording-state")).toMatch(/height:\s*18px/);
    expect(rule(".og-ride__recording-state-dot")).toMatch(/background:\s*var\(--og-record\)/);
    // No pulse in either theme: a dot beside a word is the signal, so there is
    // nothing for `prefers-reduced-motion` to stop.
    expect(rule(".og-ride__recording-state")).not.toMatch(/animation|transition/);
    // The measured offset is the page's body size (design system v2 §1).
    expect(rule(".og-ride__off-route-distance")).toMatch(/font-size:\s*var\(--og-text-body\)/);
  });
});

/** An in-memory RiderSettings port that records every save. */
function settingsDouble(initial: RiderSettings = createRiderSettings()): RiderSettingsStoragePort & {
  readonly saved: RiderSettings[];
} {
  let current = initial;
  const saved: RiderSettings[] = [];
  return {
    saved,
    read: () => current,
    write: (next): void => {
      current = next;
      saved.push(next);
    },
    clear: (): void => {
      current = createRiderSettings();
    },
  };
}

describe("the instrument strip (RIDE-INSTRUMENT-STRIP §2, §15, §17.8)", () => {
  it("shows exactly three readouts, each a real button, with the guided defaults", async () => {
    await harness({ position: "fresh" });
    const strip = screen.getByTestId("ride-metric-strip");
    const slots = strip.querySelectorAll("button");
    expect(slots).toHaveLength(3);
    expect(strip).toHaveAttribute("data-mode", "guided");
    expect(strip).toHaveAttribute("data-preset", "navigate");
    // This phone reports no height, so the time left has its place.
    expect(screen.getByTestId("ride-metric-slot-0")).toHaveAttribute("data-metric", "route.timeRemaining");
    // Speed stands on the map beside the speed limit, not in the strip.
    expect(screen.getByTestId("ride-speed-bubble")).toHaveTextContent("32");
    // The fixture engine has not answered, so the distance left is the whole
    // route's length (never a dash, never 0).
    expect(screen.getByTestId("ride-metric-value-1")).not.toHaveTextContent("—");
    expect(screen.getByTestId("ride-metric-value-1").textContent).toMatch(/^\d/);
  });

  it("shows the whole route's length, not 0 left, when off the route reads the ride's finish", async () => {
    // Off the line the matcher projects onto the nearest point of a loop, which
    // can be the closing miles: the strip showed "0.0 mi / 0 min" 900 ft off
    // route on a ride that was nowhere near done.
    await harness({
      position: "fresh",
      readRouteLine: async () => NEAR_LINE,
      offRoute: "off-route",
      telemetry: () => ({
        routeProgress: 1,
        remainingDistanceMeters: 0,
        remainingDurationSeconds: 0,
        etaIso: NOW,
        distanceFromRouteMeters: 275,
      }),
    });

    // Never on the line yet: one line says where it is and how far, once.
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent(/^Head to the route · \d/);
    expect(screen.queryByTestId("ride-off-route-distance")).toBeNull();
    // Not "0.0" (the finish the matcher projected) and not a dash: the route's own length.
    expect(screen.getByTestId("ride-metric-value-1").textContent).toMatch(/^\d/);
    expect(screen.getByTestId("ride-metric-value-1")).not.toHaveTextContent(/^0(\.0)?$/);
    expect(screen.getByTestId("ride-remaining")).not.toHaveTextContent("Unknown");
  });

  it("keeps speed on the map whatever the readouts show", async () => {
    await harness({
      position: "fresh",
      riderSettings: settingsDouble({
        ...createRiderSettings(),
        uiPreferences: { ...createRiderSettings().uiPreferences, rideMetrics: ["route.eta", "heading", "route.progress"] },
      }),
    });
    expect(screen.getByTestId("ride-speed-bubble")).toBeInTheDocument();
    cleanup();
    await harness({ position: "fresh" });
    expect(screen.getByTestId("ride-speed-bubble")).toBeInTheDocument();
  });

  it("opens the sheet, never a picker, when a readout is tapped while moving", async () => {
    await harness({ position: "fresh" });
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
    fireEvent.click(screen.getByTestId("ride-metric-slot-1"));
    expect(screen.queryByTestId("ride-metric-picker")).toBeNull();
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "open");
    expect(screen.getByTestId("ride-metrics-hint")).toHaveTextContent("when you're stopped");
  });

  it("refuses a slot change from the store while moving", async () => {
    const settings = settingsDouble();
    const { store } = await harness({ position: "fresh", riderSettings: settings });
    expect(store.getState().setRideMetric(1, "route.eta")).toBe(false);
    expect(store.getState().applyRideMetricPreset("navigate")).toBe(false);
    expect(settings.saved).toHaveLength(0);
  });

  it("changes one readout from the picker while paused, saves it and announces it", async () => {
    const settings = settingsDouble();
    // Ride with a fix, then stop: the speed readout is on screen (OG-20 hides it
    // before the first fix) and the picker is open to the rider.
    const { store } = await harness({ position: "fresh", riderSettings: settings });
    await act(async () => {
      await store.getState().pause();
    });
    expect(screen.getByTestId("ride-metric-strip")).toHaveAttribute("data-customizable", "true");

    fireEvent.click(screen.getByTestId("ride-metric-slot-1"));
    const picker = screen.getByRole("dialog", { name: /Readout 2/ });
    expect(picker).toBeInTheDocument();
    // Presets first, then metrics by category; nothing slice A cannot back.
    expect(screen.getByTestId("ride-metric-preset-navigate")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("ride-metric-option-context.smart")).toBeInTheDocument();
    expect(screen.queryByTestId("ride-metric-option-speed.current")).toBeNull();
    expect(screen.getByTestId("ride-metric-option-route.distanceRemaining")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("ride-metric-option-route.progress"));
    expect(screen.queryByTestId("ride-metric-picker")).toBeNull();
    expect(screen.getByTestId("ride-metric-slot-1")).toHaveAttribute("data-metric", "route.progress");
    // Only that slot changed.
    expect(screen.getByTestId("ride-metric-slot-2")).toHaveAttribute("data-metric", "route.eta");
    expect(screen.getByTestId("ride-metric-strip")).toHaveAttribute("data-preset", "custom");
    expect(settings.saved.at(-1)?.uiPreferences.rideMetrics).toEqual(["elevation.current", "route.progress", "route.eta"]);
    expect(screen.getByTestId("ride-metric-announcement")).toHaveTextContent("Readout 2 now shows Progress.");
    expect(screen.getByTestId("ride-metric-slot-1")).toHaveFocus();
  });

  it("applies a preset over all three readouts", async () => {
    const settings = settingsDouble({
      ...createRiderSettings(),
      uiPreferences: { ...createRiderSettings().uiPreferences, rideMetrics: ["heading", "route.eta", "route.progress"] },
    });
    await harness({ autoResume: false, riderSettings: settings });
    expect(screen.getByTestId("ride-metric-strip")).toHaveAttribute("data-preset", "custom");
    fireEvent.click(screen.getByTestId("ride-metric-slot-0"));
    fireEvent.click(screen.getByTestId("ride-metric-preset-navigate"));
    expect(screen.getByTestId("ride-metric-strip")).toHaveAttribute("data-preset", "navigate");
    expect(settings.saved.at(-1)?.uiPreferences.rideMetrics).toEqual([
      "elevation.current",
      "route.distanceRemaining",
      "route.eta",
    ]);
  });

  it("closes the picker on Escape without a change", async () => {
    const settings = settingsDouble();
    await harness({ autoResume: false, riderSettings: settings });
    fireEvent.click(screen.getByTestId("ride-metric-slot-2"));
    fireEvent.keyDown(screen.getByTestId("ride-metric-picker"), { key: "Escape" });
    expect(screen.queryByTestId("ride-metric-picker")).toBeNull();
    expect(settings.saved).toHaveLength(0);
  });

  it("closes an open picker by itself once the rider is moving", async () => {
    const { store, controller } = await harness({ autoResume: false });
    // No fix yet, so the speed slot is hidden (OG-20); any shown readout opens it.
    fireEvent.click(screen.getByTestId("ride-metric-slot-1"));
    expect(screen.getByTestId("ride-metric-picker")).toBeInTheDocument();
    await act(async () => {
      await store.getState().resume();
      await controller.dispatch(
        positionUpdatedEvent(
          { coordinate: { lon: -75.4385, lat: 40.1385 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: 212, speedMps: 14.2 },
          NOW,
        ),
      );
      await store.getState().setMapReady(true);
    });
    expect(screen.getByTestId("ride-metric-strip")).toHaveAttribute("data-customizable", "false");
    expect(screen.queryByTestId("ride-metric-picker")).toBeNull();
  });

  it("keeps the rider's choice across a reload", async () => {
    const settings = settingsDouble();
    const first = await harness({ autoResume: false, riderSettings: settings });
    fireEvent.click(screen.getByTestId("ride-metric-slot-2"));
    fireEvent.click(screen.getByTestId("ride-metric-option-heading"));
    cleanup();
    first.store.getState().stop();

    await harness({ databaseName: first.databaseName, sessionId: first.sessionId, riderSettings: settings });
    expect(screen.getByTestId("ride-metric-slot-2")).toHaveAttribute("data-metric", "heading");
  });

  it("gives the readouts, the toggle and the picker options glove-sized targets", () => {
    const css = appCss();
    const rule = (selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };
    expect(rule(".og-ride-metrics__slot")).toMatch(/min-height:\s*56px/);
    expect(rule(".og-ride-metrics__toggle")).toMatch(/height:\s*56px/);
    // The ride tier is 56 px (12 §10); the picker is part of the ride.
    expect(rule(".og-ride-metric-picker__option")).toMatch(/min-height:\s*56px/);
    expect(rule(".og-ride-metrics__value")).toMatch(/tabular-nums/);
    // §2.4: no animation on the strip at all, so reduced motion has nothing to stop.
    const block = css.slice(css.indexOf("Ride instrument strip"), css.indexOf("The right-hand rail"));
    expect(block).not.toMatch(/^\s*(animation|transition)[\w-]*\s*:/m);
  });
});


describe("Free Ride recording controls", () => {
  it("keeps a Recording switch in a guided ride's Menu, saying whether it is on", async () => {
    const { store } = await harness({ position: "fresh" });
    const projected = recordingViewModel(store);
    act(() => store.setState({ navigation: projected.navigation, viewModel: projected.viewModel }));
    fireEvent.click(screen.getByTestId("ride-menu"));

    const toggle = screen.getByTestId("ride-recording-toggle");
    expect(toggle).toHaveTextContent("Recording");
    expect(toggle).toHaveTextContent("On");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  it("asks once, in red, before the guided Menu's Recording row deletes the track (OG-18)", async () => {
    const { store } = await harness({ position: "fresh" });
    const projected = recordingViewModel(store);
    act(() => store.setState({ navigation: projected.navigation, viewModel: projected.viewModel }));
    const stop = vi.spyOn(store.getState(), "stopRecording").mockResolvedValue(undefined);
    fireEvent.click(screen.getByTestId("ride-menu"));

    expect(screen.getByTestId("continue-free-ride")).toHaveTextContent("Keep riding and recording");
    const toggle = screen.getByTestId("ride-recording-toggle");
    fireEvent.click(toggle);
    expect(stop).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute("data-confirm", "true");
    expect(toggle).toHaveAttribute("data-tone", "danger");
    expect(toggle).toHaveClass("og-ride__sheet-row--danger");
    expect(toggle).toHaveTextContent("Stop and delete the track?");
    fireEvent.click(toggle);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("offers Start recording in green and drops the 'Keep recording' promise when nothing records (OG-18)", async () => {
    const { store } = await harness({ position: "fresh" });
    const projected = recordingViewModel(store, { recordingId: null });
    act(() => store.setState({ navigation: projected.navigation, viewModel: projected.viewModel }));
    fireEvent.click(screen.getByTestId("ride-menu"));

    const toggle = screen.getByTestId("ride-recording-toggle");
    expect(toggle).toHaveTextContent("Start recording");
    expect(toggle).toHaveClass("og-ride__sheet-row--primary");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("continue-free-ride")).toHaveTextContent("Keep riding");
    expect(screen.getByTestId("continue-free-ride")).not.toHaveTextContent("recording");
  });

  it("never squeezes a Menu group and pins Emergency above the rows (OG-16, OG-17)", async () => {
    const { store } = await harness({ position: "fresh" });
    const projected = recordingViewModel(store);
    act(() => store.setState({ navigation: projected.navigation, viewModel: projected.viewModel }));
    fireEvent.click(screen.getByTestId("ride-menu"));
    const pin = screen.getByTestId("ride-menu-pin");
    expect(pin.parentElement).toBe(screen.getByTestId("ride-panel"));
    expect(pin.parentElement?.firstElementChild).toBe(pin);
    expect(within(pin).getByTestId("ride-emergency")).toBeInTheDocument();

    expect(cssRule(".og-ride__sheet > *")).toMatch(/flex-shrink:\s*0/);
    const pinned = cssRule(".og-ride__sheet-pin");
    expect(pinned).toMatch(/position:\s*sticky/);
    expect(pinned).toMatch(/top:\s*0/);
    expect(pinned).toMatch(/background:\s*var\(--og-surface\)/);
    expect(cssRule(".og-ride__sheet:has(> .og-ride__sheet-pin)")).toMatch(/scroll-padding-top:\s*\d+px/);
  });

  it("keeps the Free Ride sheet controls available during a recording without opening the sheet", async () => {
    const { store } = await harness({ position: "fresh" });
    const projected = recordingViewModel(store, { activity: "free", plan: { ...store.getState().navigation!.plan, route: null } });
    act(() => store.setState({ ...projected, suggestions: "on" }));
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
    expect(screen.getByTestId("free-ride-controls")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show ride controls" }));
    expect(screen.getByTestId("free-ride-controls")).toBeVisible();
    expect(screen.getByTestId("free-ride-suggestions-toggle")).toBeVisible();
    expect(screen.getByRole("button", { name: "Head Home" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Loop from here" })).toBeVisible();
    // The recording row says what the press does; its switch says it is on.
    const recordingToggle = screen.getByTestId("free-ride-recording-toggle");
    expect(recordingToggle).toHaveTextContent("Recording");
    expect(recordingToggle).toHaveTextContent("On");
    expect(recordingToggle.querySelector(".og-ride__switch")).toHaveAttribute("data-on", "true");
    // No sentence explains the controls; the one line left is the consequence
    // of turning the track off.
    expect(screen.getByText("Turning recording off discards the track.")).toBeVisible();
  });

  it("says what a press does when nothing is being recorded, and hides the discard note", async () => {
    const { store } = await harness({ position: "fresh" });
    const base = store.getState().navigation!;
    const navigation = { ...base, activity: "free" as const, plan: { ...base.plan, route: null } };
    const viewModel = buildRideFocusViewModel({
      navigation,
      environment: { locationPermission: "granted", wakeLock: "active", speech: "ready" },
      suggestions: "on",
      now: NOW,
    });
    act(() => store.setState({ navigation, viewModel, suggestions: "on" }));
    fireEvent.click(screen.getByRole("button", { name: "Show ride controls" }));

    const recordingToggle = screen.getByTestId("free-ride-recording-toggle");
    expect(recordingToggle).toHaveTextContent("Recording");
    expect(recordingToggle).toHaveTextContent("Off");
    expect(recordingToggle.querySelector(".og-ride__switch")).toHaveAttribute("data-on", "false");
    // The suggestions switch still reports its own state to assistive tech.
    expect(screen.getByTestId("free-ride-suggestions-toggle")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Turning recording off discards the track.")).not.toBeInTheDocument();
  });

  it("searches from where the rider is, orders by distance and Go navigates there", async () => {
    const places = [
      {
        id: "fixture:far-cafe",
        label: "Far Cafe, PA",
        name: "Far Cafe",
        context: "Carbon County, PA",
        coordinate: { lon: -75.3, lat: 40.3 },
        provider: "fixture",
      },
      {
        id: "fixture:near-cafe",
        label: "Near Cafe, PA",
        name: "Near Cafe",
        context: "Carbon County, PA",
        coordinate: { lon: -75.43, lat: 40.15 },
        provider: "fixture",
      },
    ];
    const search: PlaceSearchPort = {
      search: vi.fn(async () => ({ status: "ok" as const, places })),
      reverse: vi.fn(async () => null),
    };
    const { store } = await harness({ position: "fresh", placeSearch: search });
    const base = store.getState().navigation!;
    const navigation = { ...base, activity: "free" as const, plan: { ...base.plan, route: null } };
    const viewModel = buildRideFocusViewModel({
      navigation,
      environment: { locationPermission: "granted", wakeLock: "active", speech: "ready" },
      suggestions: "on",
      now: NOW,
    });
    const navigateTo = vi.fn(async () => undefined);
    act(() => store.setState({ navigation, viewModel, suggestions: "on", navigateTo }));
    fireEvent.click(screen.getByRole("button", { name: "Show ride controls" }));

    fireEvent.click(screen.getByTestId("ride-stop-search"));
    // The chip is a quick search, biased to where the rider is.
    fireEvent.click(screen.getByTestId("ride-stop-coffee"));
    expect(search.search).toHaveBeenCalledWith("coffee shop", expect.objectContaining({ bias: { lon: -75.4385, lat: 40.1385 } }));

    const list = await screen.findByTestId("ride-stop-results");
    const rows = within(list).getAllByTestId("ride-stop-option");
    expect(rows[0]?.textContent).toContain("Near Cafe");
    // Free Ride has no line to measure along, so the distance reads as "away".
    expect(rows[0]?.textContent).toMatch(/ mi away/);
    expect(rows[1]?.textContent).toContain("Far Cafe");

    fireEvent.click(rows[0]!);
    const confirm = await screen.findByTestId("ride-stop-confirm");
    expect(confirm.textContent).toContain("Near Cafe");
    fireEvent.click(screen.getByTestId("ride-stop-confirm-go"));
    expect(navigateTo).toHaveBeenCalledWith({ coordinate: { lon: -75.43, lat: 40.15 }, label: "Near Cafe" });
    expect(screen.queryByTestId("ride-stop-search-field")).toBeNull();
  });

  it("offers to save an unrecorded summary and links to My rides after saving", async () => {
    const { store } = await harness({ position: "fresh" });
    const finish = vi.fn(async () => undefined);
    act(() => store.setState({ canSaveFreeRideSummary: true, stopConfirm: true, finish }));
    // Save is the card's one obvious action.
    const save = screen.getByTestId("ride-finish");
    expect(save).toHaveTextContent("Save summary");
    expect(save).toHaveClass("og-ride__action--primary");
    fireEvent.click(save);
    expect(finish).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "End without saving" }));
    expect(finish).toHaveBeenLastCalledWith(false);
    const navigation = { ...store.getState().navigation!, activity: "completed" as const, endedAt: NOW, endReason: "completed" as const };
    const viewModel = buildRideFocusViewModel({ navigation, environment: { locationPermission: "granted", wakeLock: "active", speech: "ready" }, now: NOW });
    act(() => store.setState({ navigation, viewModel, savedSummaryRideId: RIDE_ID }));
    expect(screen.getByText("Free Ride summary saved")).toBeVisible();
    expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("href", "/rides");
  });
});

describe("the ride screen's number scale and controls (small-screen design system v2 §5)", () => {
  const rule = (selector: string): string => {
      const body = cssRule(selector);
      expect(body.trim(), selector).not.toBe("");
      return body;
    };

  it("reads the maneuver and the street at their own sizes, not a sixth guess", () => {
    // The ride scale lives once, in tokens.css: 44 px for the distance and
    // 24 px for a readout, with the unit on the page's 12 px caption size.
    const tokens = tokensCss();
    expect(tokens).toMatch(/--og-ride-text-maneuver:\s*44px/);
    expect(tokens).toMatch(/--og-ride-text-readout:\s*28px/);

    const distance = rule(".og-ride__maneuver-distance");
    expect(distance).toMatch(/font-size:\s*var\(--og-ride-text-maneuver\)/);
    expect(distance).toMatch(/font-weight:\s*700/);
    expect(distance).toMatch(/tabular-nums/);

    const street = rule(".og-ride__maneuver-action");
    // The ride's street size: the page's 20 px headline.
    expect(street).toMatch(/font-size:\s*20px/);
    expect(street).toMatch(/font-weight:\s*700/);
    // A long road name wraps instead of being clamped away.
    expect(street).not.toMatch(/-webkit-line-clamp/);
    expect(street).not.toMatch(/text-overflow/);
    // OG-19: the action shares the first row with the distance but may take a
    // whole line of its own, so "Turn left onto West Monument Avenue" wraps
    // as words instead of being cut after "Aven".
    const turn = rule(".og-ride__maneuver-turn");
    expect(turn).toMatch(/flex-wrap:\s*wrap/);
    const actionInTurn = rule(".og-ride__maneuver-turn .og-ride__maneuver-action");
    expect(actionInTurn).toMatch(/min-width:\s*0/);
    expect(actionInTurn).toMatch(/flex:\s*1 1/);
    const then = rule(".og-ride__maneuver-then-action");
    expect(then).toMatch(/overflow-wrap:\s*anywhere/);
    expect(then).not.toMatch(/text-overflow/);

    // The readout size, or smaller when the slot is too narrow for it (reading-fit.ts).
    expect(rule(".og-ride-metrics__value")).toMatch(/font-size:\s*min\(var\(--og-reading-size,\s*var\(--og-ride-text-readout\)\),\s*calc\(\(100cqi\b[^;]*var\(--og-reading-em/);
    expect(rule(".og-ride-metrics__value")).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(rule(".og-ride-metrics__unit")).toMatch(/font-size:\s*12px/);
  });

  it("never clips a readout: the value is shown whole, number and unit on one line, caption one line", () => {
    const reading = rule(".og-ride-metrics__reading");
    expect(reading).not.toMatch(/overflow:\s*(hidden|clip)/);
    // "47 mph", never stacked: a flex row (the default direction), no wrap.
    expect(reading).toMatch(/display:\s*flex/);
    expect(reading).not.toMatch(/flex-direction:\s*column/);
    expect(reading).toMatch(/white-space:\s*nowrap/);
    expect(reading).not.toMatch(/text-overflow/);

    const caption = rule(".og-ride-metrics__caption");
    expect(caption).toMatch(/white-space:\s*nowrap/);
    expect(caption).toMatch(/font-size:\s*12px/);
    expect(caption).not.toMatch(/text-overflow/);

    // The seven-character clock steps down to the page headline size, not a
    // number nobody can read; past that, only a slot too narrow shrinks it.
    const long = rule('.og-ride-metrics__reading[data-long="true"] .og-ride-metrics__value');
    expect(long).toMatch(/--og-reading-size:\s*var\(--og-text-headline\)/);

    // Every readout rule is on a token: no raw font sizes left in this block.
    for (const selector of [
      ".og-ride-metrics__value",
      ".og-ride-metrics__unit",
      ".og-ride-metrics__caption",
    ]) {
      expect(cssRuleRaw(selector)).not.toMatch(/font-size:\s*\d/);
    }
  });

  it("keeps one right-hand column: three 56 px buttons on a phone, with no red X", async () => {
    const rail = rule(".og-ride__rail-button");
    expect(rail).toMatch(/width:\s*56px/);
    expect(rail).toMatch(/height:\s*56px/);

    await harness({ position: "fresh", mapLayersSource: stopLayersSource(), reroutePlanner: replanner() });
    const column = screen.getByRole("group", { name: "Map and voice" });
    // The column's own buttons are Recenter (the whole route when already
    // centred), Stops and Mute, in that order, and no more. The compass and the
    // zoom pill are a second group the stylesheet shows from the tablet width up.
    const extra = within(column).getByRole("group", { name: "Map view" });
    const phoneButtons = within(column).getAllByRole("button").filter((button) => !extra.contains(button));
    expect(phoneButtons.map((button) => button.getAttribute("data-testid"))).toEqual([
      "ride-overview",
      "ride-search-along",
      "ride-mute",
    ]);
    for (const button of phoneButtons) expect(button).toHaveClass("og-ride__rail-button");
    const zoomHalves = within(extra).getAllByRole("button").filter((button) => button.classList.contains("og-map__zoom"));
    expect(zoomHalves).toHaveLength(2);
    expect(within(extra).getByRole("group", { name: "Zoom" })).toContainElement(zoomHalves[0]!);
    // Hidden on a phone, in the stylesheet, so it is never in the way of a thumb.
    expect(rule(".og-ride__rail-extra")).toMatch(/display:\s*none/);
    expect(appCss()).toMatch(/@media \(min-width: 761px\) \{[^@]*\.og-ride__rail-extra \{\s*display:\s*flex/);
    // The old unlabeled red X is gone: the way out is the Menu button's named,
    // neutral twin in the strip (owner 2026-12-19), not a red X on the map.
    const end = screen.getByTestId("ride-end");
    expect(within(column).queryByTestId("ride-end")).toBeNull();
    expect(end).toHaveClass("og-ride-metrics__toggle");
    expect(end).not.toHaveClass("og-ride__strip-end");
    expect(end).toHaveTextContent("End");
    expect(screen.queryByRole("button", { name: "End this ride" })).toBeNull();
    expect(screen.getByTestId("ride-stop")).toHaveTextContent("End ride");
    // The strip holds End, the three readouts and Menu: the two labelled
    // buttons at its ends, no red X. That the readings still fit at 320 px is
    // the critical small-phone layout spec's job ("ride screen fits").
    const strip = screen.getByTestId("ride-menu").closest(".og-ride__strip");
    expect(strip).not.toBeNull();
    expect(strip?.querySelectorAll(".og-ride-metrics__slot")).toHaveLength(3);
    expect(strip?.querySelector(".og-ride__strip-end")).toBeNull();
    expect(strip?.querySelectorAll("button")).toHaveLength(5);
    expect(strip?.querySelector("button")).toBe(end);
    expect(screen.queryByTestId("ride-strip-stop")).toBeNull();
    expect(screen.getByTestId("ride-menu")).toHaveTextContent("Menu");
  });

  it("puts Recenter first in the rail, and shows the whole route when the map is already centred", async () => {
    const { store, hosts } = await harness({ position: "fresh" });
    const host = hosts.hosts[0];
    await waitFor(() => expect(store.getState().follow).toBe(true));
    const column = screen.getByTestId("ride-rail");
    const first = (): string | null =>
      within(column).getAllByRole("button").find((button) => !screen.getByTestId("ride-rail-extra").contains(button))?.getAttribute("data-testid") ?? null;

    // Centred and following: the first button is the way to see the whole route.
    expect(first()).toBe("ride-overview");
    // Panned away: the same place holds Recenter, and pressing it follows again.
    act(() => {
      host?.emit({ type: "camera-changed" });
    });
    expect(first()).toBe("ride-recenter");
    fireEvent.click(screen.getByTestId("ride-recenter"));
    expect(store.getState().follow).toBe(true);
    expect(first()).toBe("ride-overview");
  });

  it("shows the flag above the others when the bike stops, so none of them moves under a thumb", async () => {
    const { controller, tick } = await harness({ position: "fresh", mapLayersSource: stopLayersSource(), reroutePlanner: replanner() });
    const buttons = (): (string | null)[] =>
      within(screen.getByTestId("ride-rail")).getAllByRole("button")
        .filter((button) => !screen.getByTestId("ride-rail-extra").contains(button))
        .map((button) => button.getAttribute("data-testid"));
    const riding = ["ride-overview", "ride-search-along", "ride-mute"];
    expect(buttons()).toEqual(riding);
    await act(async () => {
      await controller.dispatch(positionUpdatedEvent({ coordinate: { lon: -75.42, lat: 40.11 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: 212, speedMps: 0 }, NOW));
      tick();
    });
    expect(buttons()).toEqual(["ride-road-blocked", ...riding]);
  });

  it("draws the maneuver card at 96 px with the distance at 44 px and the surface as its second row", () => {
    const card = rule(".og-ride__maneuver");
    expect(card).toMatch(/min-height:\s*96px/);
    expect(card).toMatch(/display:\s*grid/);
    expect(rule(".og-ride__maneuver-symbol")).toMatch(/width:\s*56px/);
    // The distance is the ride scale's 44 px Outfit; the road stays at 20 px.
    expect(rule(".og-ride__maneuver-distance")).toMatch(/font-size:\s*44px/);
    expect(rule(".og-ride__maneuver-action")).toMatch(/font-size:\s*20px/);
    // The surface row sits under the turn, in the card's own text colour.
    expect(rule(".og-ride__maneuver-surface")).toMatch(/grid-column:\s*2/);
    // The swatch uses the surface bar's own colours, and unknown is hatched.
    expect(rule('.og-ride__surface-swatch[data-surface="paved"]')).toMatch(/background:\s*#7d8a84/);
    expect(cssRuleRaw('.og-ride__surface-swatch[data-surface="gravel"]')).toMatch(/background:\s*var\(--og-warn\)/);
    expect(cssRuleRaw('.og-ride__surface-swatch[data-surface="dirt"]')).toMatch(/background:\s*var\(--og-ink-2\)/);
    expect(cssRuleRaw('.og-ride__surface-swatch[data-surface="unknown"]')).toMatch(/repeating-linear-gradient/);
  });

  it("leaves the map full-bleed, with the card and the strip floating over it", () => {
    const map = rule(".og-ride__map");
    expect(map).toMatch(/position:\s*absolute/);
    expect(map).toMatch(/inset:\s*0/);
    // The chrome is overlays, not a layout that shrinks the map, and the strip
    // is sized to its 56 px content (56 + 4 padding above, the bottom gap below).
    expect(rule(".og-ride")).toMatch(/--og-ride-strip-h:\s*76px/);
    expect(rule(".og-ride__strip")).toMatch(/position:\s*absolute/);
  });
});

/**
 * "Next gas" on the ride (maps-for-riders §5): the sheet's fuel line is built on
 * the gas the ride already prefetches along its own route, not a second search,
 * and its one button routes through the ride's own reroute command (§1: the map
 * never edits the ride by itself).
 */
describe("next gas on the ride", () => {
  function fuelLayers(): MapLayersSource {
    return {
      load: vi.fn(async () => ({ features: [], unavailable: [] })),
      trafficTileUrl: null,
      along: vi.fn(async (_line, layerId) =>
        layerId === "fuel"
          ? {
              available: true,
              stops: [
                {
                  feature: {
                    id: "osm:node/42",
                    layerId: "fuel" as const,
                    name: "Sheetz",
                    detail: null,
                    weight: null,
                    geometry: { type: "Point" as const, coordinates: [-75.42, 40.11] as const },
                  },
                  alongMeters: 2_600,
                  offMeters: 20,
                },
              ],
            }
          : { available: true, stops: [] },
      ),
    };
  }

  it("reads the next station off the ride's own fuel prefetch", async () => {
    const layers = fuelLayers();
    await harness({ position: "fresh", mapLayersSource: layers, usableRangeMiles: 120 });
    expect(await screen.findByTestId("ride-fuel-line")).toHaveTextContent(/^Next gas \d+ mi · Sheetz$/);
    // One along-route call per layer for the whole ride, not one per tick.
    const fuelCalls = (layers.along as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
      ([, layerId]) => layerId === "fuel",
    );
    expect(fuelCalls).toHaveLength(1);
    expect(screen.queryByTestId("ride-fuel-add-stop")).toBeNull();
  });

  it("adds the station as a stop through the ride's reroute, and only when pressed", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    await harness({
      position: "fresh",
      mapLayersSource: fuelLayers(),
      usableRangeMiles: 1,
      telemetry: () => ({
        routeProgress: 0,
        remainingDistanceMeters: 2_600,
        remainingDurationSeconds: 300,
        etaIso: null,
      }),
      reroutePlanner: { plan },
    });

    const line = await screen.findByTestId("ride-fuel-line");
    expect(line.textContent).toMatch(/^Gas: \d+ mi to next station — range left ~\d+ mi · hours not checked$/);
    expect(plan).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("ride-fuel-add-stop"));
    await waitFor(() => expect(plan).toHaveBeenCalled());
    expect(plan).toHaveBeenCalledWith(
      expect.objectContaining({ detour: { coordinate: { lon: -75.42, lat: 40.11 }, label: "Sheetz" } }),
    );
  });
});

describe("search along this ride", () => {
  it("searches from the rider's own position and adds the chosen place through the ride's reroute", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const search: PlaceSearchPort = {
      search: vi.fn(async () => ({
        status: "ok" as const,
        places: [
          {
            id: "fixture:riverside-diner",
            label: "Riverside Diner, PA",
            name: "Riverside Diner",
            context: "Carbon County, PA",
            coordinate: { lon: -75.42, lat: 40.11 },
            provider: "fixture",
          },
        ],
      })),
      reverse: vi.fn(async () => null),
    };
    await harness({ position: "fresh", placeSearch: search, reroutePlanner: { plan } });
    if (screen.getByTestId("ride-focus").getAttribute("data-sheet") === "closed") {
      fireEvent.click(screen.getByTestId("ride-menu"));
    }
    fireEvent.click(await screen.findByTestId("ride-add-stop"));
    fireEvent.click(screen.getByTestId("ride-stop-coffee"));

    // The planner's own search, biased to where the rider is.
    expect(search.search).toHaveBeenCalledWith(
      "coffee shop",
      expect.objectContaining({ bias: { lon: -75.4385, lat: 40.1385 } }),
    );

    fireEvent.click(await screen.findByTestId("ride-stop-option"));
    // A tap only selects; nothing is planned until the rider confirms (§1).
    expect(plan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("ride-stop-confirm-go"));
    await waitFor(() => expect(plan).toHaveBeenCalled());
    expect(plan).toHaveBeenCalledWith(
      expect.objectContaining({ detour: { coordinate: { lon: -75.42, lat: 40.11 }, label: "Riverside Diner" } }),
    );
    // Chosen: back to the map and the new way there, not to the menu's other rows.
    expect(screen.getByTestId("ride-focus").getAttribute("data-sheet")).toBe("closed");
  });
});

describe("no signal (R3-7)", () => {
  function goOffline(): () => void {
    const spy = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    return () => spy.mockRestore();
  }

  it("off the line with no signal: the head-back card only, no reroute asked for, a neutral kept-ride chip", async () => {
    const restore = goOffline();
    try {
      const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
      const keptPackForLine = vi.fn(async () => ({ rideId: "ride_kept", line: LINE } as unknown as Awaited<ReturnType<RidePackLookup["keptPackForLine"]>>));
      const { store, tick } = await offRouteHarness({ reroutePlanner: { plan }, ridePacks: { keptPackForLine } });
      await act(async () => { tick(); });

      expect(store.getState()).toMatchObject({ noSignal: true, rerouteAvailable: false });
      expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent("Route is ahead");
      expect(screen.queryByTestId("ride-reroute-now")).toBeNull();
      expect(await screen.findByText("No signal, kept ride")).toBeInTheDocument();

      await act(async () => { await store.getState().reroute(); tick(); });
      expect(plan).not.toHaveBeenCalled();
      expect(store.getState().rerouteError).toBeNull();
    } finally {
      restore();
    }
  });

  it("says only No signal when the line is not a kept ride, and comes back when signal does", async () => {
    const restore = goOffline();
    try {
      const { store } = await offRouteHarness({ ridePacks: { keptPackForLine: vi.fn(async () => null) } });
      expect(await screen.findByTestId("ride-no-signal")).toHaveTextContent(/^No signal$/);
      restore();
      // The bar alone is not the signal: an answer is.
      const answered = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("nothing gets through")).mockResolvedValue(new Response(null));
      await act(async () => { window.dispatchEvent(new Event("online")); });
      expect(store.getState().noSignal).toBe(true);
      await act(async () => { window.dispatchEvent(new Event("online")); });
      answered.mockRestore();
      expect(store.getState().noSignal).toBe(false);
      expect(screen.queryByTestId("ride-no-signal")).toBeNull();
    } finally {
      restore();
    }
  });
});

describe("a tight bend coming up, on the maneuver card", () => {
  /** North 600 m, then a 20 m-radius hairpin to the right. */
  function hairpinRoad(): { lon: number; lat: number }[] {
    const lat0 = 40.6, lon0 = -75.9, mLat = 111_320, mLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
    const at = (x: number, y: number) => ({ lon: lon0 + x / mLon, lat: lat0 + y / mLat });
    const points = [] as { lon: number; lat: number }[];
    for (let y = 0; y <= 600; y += 20) points.push(at(0, y));
    for (let i = 1; i <= 36; i += 1) {
      const a = ((180 * i) / 36) * (Math.PI / 180);
      points.push(at(20 - 20 * Math.cos(a), 600 + 20 * Math.sin(a)));
    }
    for (let d = 20; d <= 400; d += 20) points.push(at(40, 600 - d));
    return points;
  }

  async function ridingTowardTheHairpin(fraction: number, turnInMeters = 900) {
    const loaded = await harness({ position: "fresh", instruction: "turn" });
    const viewModel = loaded.store.getState().viewModel;
    const guidance = viewModel?.guidance;
    if (viewModel == null || guidance?.kind !== "maneuver") throw new Error("no maneuver");
    const turn = { ...guidance, maneuver: { ...guidance.maneuver, distanceMeters: turnInMeters } };
    act(() => loaded.store.setState({
      routeLine: hairpinRoad(),
      routeLineAvailable: true,
      turnIndexes: [],
      viewModel: { ...viewModel, progress: { ...viewModel.progress, fraction }, guidance: turn },
    }));
    return loaded;
  }

  it("waits until the turn is done when the bend comes after it", async () => {
    await ridingTowardTheHairpin(0.3, 150);
    expect(screen.queryByTestId("ride-curve-ahead")).toBeNull();
  });

  it("names the bend and its distance inside the card when the rider is on the line", async () => {
    // The line is ~1063 m; the hairpin starts near 600 m. 0.3 → ~320 m to go.
    await ridingTowardTheHairpin(0.3);
    const pill = screen.getByTestId("ride-curve-ahead");
    expect(pill).toHaveTextContent(/Hairpin right/);
    expect(pill).toHaveTextContent(/ft/);
    expect(pill).toHaveAttribute("data-severity", "hairpin");
    expect(screen.getByTestId("ride-maneuver")).toContainElement(pill);
  });

  it("is absent far from any bend, and once the bend is behind", async () => {
    const { store } = await ridingTowardTheHairpin(0.02);
    expect(screen.queryByTestId("ride-curve-ahead")).toBeNull();
    const viewModel = store.getState().viewModel!;
    act(() => store.setState({ viewModel: { ...viewModel, progress: { ...viewModel.progress, fraction: 0.8 } } }));
    expect(screen.queryByTestId("ride-curve-ahead")).toBeNull();
  });
});

describe("riding to the start of a ride the rider asked for from afar", () => {
  /** The rider sits beside the middle of the line, about a mile from its start. */
  async function beside(harnessed: Harness): Promise<void> {
    await act(async () => {
      await harnessed.controller.dispatch(positionUpdatedEvent(
        { coordinate: { lon: -75.4301, lat: 40.1201 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: 0, speedMps: 0 },
        NOW,
      ));
      harnessed.tick();
    });
  }

  afterEach(() => clearApproach());

  it("heads to the start even when the loop passes near the rider, with no second question", async () => {
    const plan = vi.fn<GuidedReroutePlanner["plan"]>(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    requestApproach(String(RIDE_ID), { autoStart: false });
    const harnessed = await harness({ reroutePlanner: { plan } });
    await beside(harnessed);
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(plan.mock.calls[0]?.[0]).toMatchObject({ followLine: true });
  });

  it("without being asked, a rider beside the line just rides from there", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const harnessed = await harness({ reroutePlanner: { plan } });
    await beside(harnessed);
    expect(plan).not.toHaveBeenCalled();
    expect(screen.queryByTestId("ride-far-from-start")).toBeNull();
  });

  it("when no way to the start is found, the choice comes back instead of leaving the rider with nothing", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    requestApproach(String(RIDE_ID));
    const harnessed = await harness({ reroutePlanner: { plan } });
    await beside(harnessed);
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    await act(async () => {
      harnessed.tick();
    });
    const card = await screen.findByTestId("ride-far-from-start");
    expect(within(card).getByTestId("ride-head-to-start")).toBeEnabled();
    expect(within(card).getByTestId("ride-far-dismiss")).toBeEnabled();
    // Riding from here instead is the rider's way out.
    await act(async () => {
      fireEvent.click(within(card).getByTestId("ride-far-dismiss"));
    });
    expect(screen.queryByTestId("ride-far-from-start")).toBeNull();
  });

  const START_REF = "geo_to_start" as GeometryRef;
  const LONGER: readonly Coordinate[] = [{ lon: -75.6, lat: 40.13 }, ...LINE];
  const planToStart = () => vi.fn<GuidedReroutePlanner["plan"]>(async () => ({
    status: "planned" as const,
    route: { planningGeneration: 40, routeId: asRouteCandidateId("route_to_start") },
    routeGeometryRef: START_REF,
    durationSeconds: 1_800,
    distanceMeters: 16_400,
    approachMeters: 13_600,
  }));

  it("while the way to the start loads, distance left never comes from the old line's engine", async () => {
    let release: () => void = () => undefined;
    const loading = new Promise<void>((resolve) => { release = resolve; });
    requestApproach(String(RIDE_ID), { autoStart: false });
    const harnessed = await harness({
      reroutePlanner: { plan: planToStart() },
      readRouteLine: async (ref) => {
        if (ref !== START_REF) return LINE;
        await loading;
        return LONGER;
      },
      createNavigationEngine: () => ({
        snapshot: () => ({ status: "active", message: null, frame: null }) as unknown as RideNavigationEngineState,
        start: async () => true,
        syncLifecycle: async () => undefined,
        stop: async () => undefined,
        flush: async () => undefined,
      }),
      telemetryFromEngine: () => ({ routeProgress: 0.9, remainingDistanceMeters: 123, remainingDurationSeconds: 9, etaIso: null }),
    });
    await beside(harnessed);
    await waitFor(() => expect(harnessed.controller.snapshot()?.plan.route?.routeId).toBe("route_to_start"));
    await act(async () => { harnessed.tick(); });
    // Nor the ride's own length or arrival time: neither is true from miles away.
    expect(harnessed.store.getState().viewModel?.secondary.remainingDistanceMeters).toBeNull();
    expect(screen.getByTestId("ride-guidance-state")).toHaveTextContent(/^Finding the way to the start…$/);
    expect(screen.queryByTestId("ride-reroute-now")).toBeNull();

    await act(async () => { release(); });
    await waitFor(() => expect(harnessed.store.getState().rerouteMessage).toBe("8.5 mi to the start"));
    expect(harnessed.store.getState().findingStart).toBe(false);
  });

  it("measures the whole ride again once the way to the start is drawn", async () => {
    let tick: () => void = () => undefined;
    requestApproach(String(RIDE_ID), { autoStart: false });
    const harnessed = await harness({
      reroutePlanner: { plan: planToStart() },
      readRouteLine: async (ref) => {
        if (ref !== START_REF) return LINE;
        // A slow phone: the screen ticks between the new route and its line.
        tick();
        return LONGER;
      },
    });
    tick = harnessed.tick;
    await beside(harnessed);
    await waitFor(() => expect(harnessed.store.getState().rerouteMessage).toMatch(/ to the start$/));
    // The way there plus the ride, not the ride alone (2.8 km).
    expect(harnessed.store.getState().viewModel?.secondary.remainingDistanceMeters).toBeGreaterThan(15_000);
  });
});

describe("the ride screen's one question at a time", () => {
  const turnAt = async (harnessed: Awaited<ReturnType<typeof harness>>, distanceMeters: number): Promise<void> => {
    await act(async () => {
      await harnessed.controller.dispatch(instructionIssuedEvent({
        instructionId: nextInstructionId(), kind: "turn", maneuver: "left", roadName: "Bake Oven Road", distanceMeters, targetStopId: null,
      }, NOW));
      harnessed.tick();
    });
  };

  it("keeps the turn card to one line far from the turn, and large near it", async () => {
    const harnessed = await harness({ position: "fresh" });
    await turnAt(harnessed, 3_000);
    const card = screen.getByTestId("ride-maneuver");
    expect(card).toHaveAttribute("data-size", "small");
    // A screen reader still hears the whole instruction.
    expect(card).toHaveTextContent(/Turn left onto Bake Oven Rd/);
    await turnAt(harnessed, 200);
    expect(card).not.toHaveAttribute("data-size");
    expect(card).toHaveTextContent(/Turn left onto Bake Oven Rd/);
  });

  /** What the eye reads off the card's instruction line: the words a screen reader alone gets are left out. */
  const wordsSeen = (): string => {
    const line = screen.getByTestId("ride-maneuver").querySelector(".og-ride__maneuver-action")!.cloneNode(true) as HTMLElement;
    line.querySelectorAll(".og-visually-hidden").forEach((hidden) => hidden.remove());
    return line.textContent!.trim();
  };

  it("near a plain turn the eye gets the road alone; a roundabout exit and a U-turn keep their words", async () => {
    const harnessed = await harness({ position: "fresh" });
    const near = async (facts: { kind: "turn" | "roundabout"; maneuver: "left" | "uturn" | null; exitNumber?: number; roadName?: null }): Promise<string> => {
      await act(async () => {
        await harnessed.controller.dispatch(instructionIssuedEvent({
          instructionId: nextInstructionId(), roadName: "Bake Oven Road", distanceMeters: 200, targetStopId: null, ...facts,
        }, NOW));
        harnessed.tick();
      });
      return wordsSeen();
    };
    expect(await near({ kind: "turn", maneuver: "left" })).toBe("Bake Oven Rd");
    expect(await near({ kind: "roundabout", maneuver: null, exitNumber: 2 })).toBe("Take the 2nd exit onto Bake Oven Rd");
    expect(await near({ kind: "turn", maneuver: "uturn" })).toBe("Make a U-turn onto Bake Oven Rd");
    // A track that doubles back names no road: said as what the ride does.
    expect(await near({ kind: "turn", maneuver: "uturn", roadName: null })).toBe("The route turns back");
  });

  it("a paused ride shows Resume on the card and the map, not the menu", async () => {
    const { store, controller } = await harness({ position: "fresh", instruction: "turn" });
    await act(async () => { await store.getState().pause(); });
    await waitFor(() => expect(screen.getByTestId("ride-card-resume")).toBeEnabled());
    expect(screen.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");
    // Pausing switches the GPS off, so its old fix is no warning.
    expect(screen.queryByTestId("ride-gps-alert")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByTestId("ride-card-resume")); });
    await waitFor(() => expect(controller.snapshot()?.activity).toBe("guided"));
  });

  it("far from the start asks one thing, with no second card or main button", async () => {
    const plan = vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const }));
    const harnessed = await harness({ position: "none", instruction: "turn", reroutePlanner: { plan }, telemetry: () => ({
      routeProgress: null, remainingDistanceMeters: null, remainingDurationSeconds: null, etaIso: null, distanceFromRouteMeters: null,
    }) });
    await act(async () => {
      await harnessed.controller.dispatch(positionUpdatedEvent({ coordinate: { lon: -75.5, lat: 40.2 }, observedAt: NOW, accuracyMeters: 6, headingDegrees: null, speedMps: 0 }, NOW));
      await harnessed.controller.dispatch(offRouteChangedEvent("off-route", NOW));
      harnessed.tick();
    });
    const start = await screen.findByTestId("ride-far-from-start");
    expect(within(start).getByTestId("ride-head-to-start")).toBeEnabled();
    expect(screen.queryAllByTestId("ride-maneuver")).toHaveLength(0);
    expect(screen.queryAllByTestId("ride-reroute-now")).toHaveLength(0);
    // "I'll find it" brings the way back, and its New route from here.
    await act(async () => { fireEvent.click(within(start).getByTestId("ride-far-dismiss")); });
    expect(screen.getByTestId("ride-maneuver")).toBeInTheDocument();
    expect(screen.getByTestId("ride-reroute-now")).toBeInTheDocument();
  });
});

describe("asking the ride out loud", () => {
  /** Hears these sentences, one a listen, then silence. */
  function ears(...sentences: (string | "denied")[]) {
    const left = [...sentences];
    return {
      available: vi.fn(async () => true),
      listen: vi.fn(async () => { const next = left.shift() ?? ""; return next === "denied" ? { status: "denied" as const } : { status: "heard" as const, text: next }; }),
      stop: vi.fn(),
      say: vi.fn(async () => undefined),
    };
  }
  const place = (name: string, lon: number, openNow?: boolean) => ({ id: name, label: `${name}, PA`, name, context: "PA", coordinate: { lon, lat: 40.1385 }, provider: "fixture", ...(openNow === undefined ? {} : { openNow }) });
  const gas = (): PlaceSearchPort => ({
    search: vi.fn(async () => ({ status: "ok" as const, places: [place("Shut Gas", -75.437, false), place("Near Gas", -75.436), place("Far Gas", -75.43)] })),
    reverse: vi.fn(async () => null),
  });
  const ask = async (): Promise<void> => { const button = await screen.findByTestId("ride-voice"); await act(async () => { fireEvent.click(button); }); };
  afterEach(() => setVoiceMuted(false));

  it("has no microphone where the phone can't listen, and still three buttons where it can", async () => {
    await harness({ position: "fresh", listen: { ...ears(), available: async () => false }, reroutePlanner: replanner(), placeSearch: gas() });
    expect(screen.queryByTestId("ride-voice")).toBeNull();
    expect(screen.getByTestId("ride-search-along")).toBeVisible();
    cleanup();
    await harness({ position: "fresh", listen: ears(), reroutePlanner: replanner(), placeSearch: gas() });
    await screen.findByTestId("ride-voice");
    expect(screen.queryByTestId("ride-search-along")).toBeNull();
    expect(screen.getByTestId("ride-voice")).toHaveClass("og-ride__rail-button");
  });

  it("finds gas, asks first, and goes only on a yes", async () => {
    const listen = ears("find gas", "next one", "yes");
    const { store } = await harness({ position: "fresh", listen, placeSearch: gas(), reroutePlanner: replanner() });
    const navigateTo = vi.fn(async () => undefined);
    act(() => store.setState({ navigateTo }));
    await ask();
    await waitFor(() => expect(navigateTo).toHaveBeenCalledWith({ coordinate: { lon: -75.43, lat: 40.1385 }, label: "Far Gas" }));
    expect(listen.listen).toHaveBeenCalledTimes(3);
    // An open one is offered before the one that is shut, and each is asked aloud.
    expect(listen.say).toHaveBeenNthCalledWith(1, expect.stringMatching(/^Near Gas\. .*Add stop\?$/));
    expect(listen.say).toHaveBeenNthCalledWith(2, expect.stringMatching(/^Far Gas\./));
    expect(screen.queryByTestId("ride-voice-card")).toBeNull();
  });

  it("leaves the ride alone on a no or on silence, and the button still answers", async () => {
    const listen = ears("find gas", "no", "find gas");
    const { store } = await harness({ position: "fresh", listen, placeSearch: gas(), reroutePlanner: replanner() });
    const navigateTo = vi.fn(async () => undefined);
    act(() => store.setState({ navigateTo }));
    await ask();
    await waitFor(() => expect(listen.listen).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("ride-voice-card")).toBeNull());
    expect(navigateTo).not.toHaveBeenCalled();

    await ask();
    await waitFor(() => expect(listen.listen).toHaveBeenCalledTimes(4));
    expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("Near Gas");
    expect(navigateTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("ride-voice-yes"));
    expect(navigateTo).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("ride-voice-card")).toBeNull();
  });

  it("skip it, said to a place on offer, is a no", async () => {
    const listen = ears("find gas", "skip it");
    const { store } = await harness({ position: "fresh", listen, placeSearch: gas(), reroutePlanner: replanner() });
    const navigateTo = vi.fn(async () => undefined);
    act(() => store.setState({ navigateTo }));
    await ask();
    await waitFor(() => expect(listen.listen).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("ride-voice-card")).toBeNull());
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("with no signal, finds the gas kept with the ride and offers no new route to it", async () => {
    const offline = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    try {
      const kept = (id: string, kind: "fuel" | "food", lon: number) => ({ id, filter: "food", kind, name: id, coordinate: { lon, lat: 40.1385 }, summary: null, photoUrl: null, detailUrl: null, attribution: "OpenStreetMap" });
      const keptPackForLine = vi.fn(async () => ({ rideId: "ride_kept", line: LINE, stops: [kept("Kept Gas", "fuel", -75.436), kept("Kept Diner", "food", -75.43)] } as unknown as Awaited<ReturnType<RidePackLookup["keptPackForLine"]>>));
      const [listen, search] = [ears("find gas", "find coffee"), gas()];
      await harness({ position: "fresh", listen, placeSearch: search, reroutePlanner: replanner(), ridePacks: { keptPackForLine } });
      await screen.findByText("No signal, kept ride");
      await ask();
      await waitFor(() => expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("Kept Gas"));
      expect(screen.getByTestId("ride-voice-text")).toHaveTextContent("mi ahead · hours not checked");
      expect(screen.queryByTestId("ride-voice-yes")).toBeNull();
      await ask();
      await waitFor(() => expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("No signal"));
      expect(search.search).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("ride-menu"));
      expect(await screen.findByTestId("ride-fuel-line")).toHaveTextContent("Kept Gas");
      expect(screen.queryByTestId("ride-fuel-add-stop")).toBeNull();
      expect(screen.getByTestId("ride-no-signal-rows")).toHaveTextContent(/Next food \d+ mi · Kept Diner.*Weather, a new routeneed signal/);
    } finally {
      offline.mockRestore();
    }
  });

  it("a yes to nothing changes nothing", async () => {
    const listen = ears("yes");
    const { store } = await harness({ position: "fresh", listen, placeSearch: gas(), reroutePlanner: replanner() });
    const navigateTo = vi.fn(async () => undefined);
    act(() => store.setState({ navigateTo }));
    await ask();
    expect(await screen.findByTestId("ride-voice-title")).toHaveTextContent("Didn't catch that");
    // What it heard is said back: misheard, or not something it can do.
    expect(screen.getByTestId("ride-voice-text")).toHaveTextContent("Heard “yes”.");
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("gives the next turn, and how far is left", async () => {
    const listen = ears("next turn", "how far");
    await harness({ position: "fresh", instruction: "turn", listen });
    await ask();
    expect(await screen.findByTestId("ride-voice-title")).toHaveTextContent(/^Turn left onto Gravel Pike in \d+ ft$/);
    expect(listen.say).toHaveBeenCalledWith(expect.stringMatching(/ feet$/));
    await ask();
    await waitFor(() => expect(screen.getByTestId("ride-voice-title")).toHaveTextContent(/^1\.7 mi left$/));
  });

  it("mutes itself: the answer is only on the card, and nothing listens on", async () => {
    const listen = ears("mute", "find gas");
    await harness({ position: "fresh", listen, placeSearch: gas(), reroutePlanner: replanner() });
    await ask();
    expect(await screen.findByTestId("ride-voice-title")).toHaveTextContent("Voice off");
    await ask();
    await waitFor(() => expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("Near Gas"));
    expect(listen.say).not.toHaveBeenCalled();
    expect(listen.listen).toHaveBeenCalledTimes(2);
  });

  it("says where to allow the microphone, and a press while listening stops it", async () => {
    const listen = ears("denied");
    await harness({ position: "fresh", listen });
    await ask();
    expect(await screen.findByTestId("ride-voice-text")).toHaveTextContent("iPhone Settings");

    let hear: (heard: { status: "heard"; text: string }) => void = () => undefined;
    listen.listen.mockImplementation(() => new Promise((resolve) => { hear = resolve; }));
    await ask();
    expect(screen.getByTestId("ride-voice")).toHaveAttribute("aria-pressed", "true");
    await ask();
    expect(listen.stop).toHaveBeenCalled();
    expect(screen.queryByTestId("ride-voice-card")).toBeNull();
    // What was half heard lands nowhere.
    await act(async () => hear({ status: "heard", text: "mute" }));
    expect(screen.queryByTestId("ride-voice-card")).toBeNull();
    expect(isVoiceMuted()).toBe(false);
  });

  it("never takes a yes for a question the menu has covered, or that has gone", async () => {
    const listen = ears("find gas");
    const { store } = await harness({ position: "fresh", listen, placeSearch: gas(), reroutePlanner: replanner() });
    const navigateTo = vi.fn(async () => undefined);
    act(() => store.setState({ navigateTo }));
    let hear: (heard: { status: "heard"; text: string }) => void = () => undefined;
    listen.say.mockImplementationOnce(async () => { listen.listen.mockImplementationOnce(() => new Promise((resolve) => { hear = resolve; })); });
    await ask();
    await waitFor(() => expect(screen.getByTestId("ride-voice-listening")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("ride-menu"));
    expect(listen.stop).toHaveBeenCalled();
    await act(async () => hear({ status: "heard", text: "yes" }));
    expect(navigateTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("ride-menu"));
    expect(screen.queryByTestId("ride-voice-card")).toBeNull();

    // Read out for longer than the question stands: nothing listens for its yes.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let spoken: () => void = () => undefined;
    listen.say.mockImplementationOnce(() => new Promise<undefined>((resolve) => { spoken = () => resolve(undefined); }));
    listen.listen.mockResolvedValueOnce({ status: "heard", text: "find gas" }).mockResolvedValueOnce({ status: "heard", text: "yes" });
    await act(async () => { fireEvent.click(screen.getByTestId("ride-voice")); await vi.advanceTimersByTimeAsync(50); });
    expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("Near Gas");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByTestId("ride-voice-card")).toBeNull();
    await act(async () => { spoken(); await vi.advanceTimersByTimeAsync(50); });
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("offers nothing without a good fix or an answer from the search", async () => {
    await harness({ position: "poor", listen: ears("find gas"), placeSearch: gas(), reroutePlanner: replanner() });
    await ask();
    await waitFor(() => expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("Waiting for GPS"));
    cleanup();
    await harness({ position: "fresh", listen: ears("find gas"), reroutePlanner: replanner(), placeSearch: { search: async () => ({ status: "unavailable", reason: "down" }), reverse: async () => null } });
    await ask();
    await waitFor(() => expect(screen.getByTestId("ride-voice-title")).toHaveTextContent("Place search didn't answer"));
    expect(screen.queryByTestId("ride-voice-yes")).toBeNull();
  });
});

describe("the ride's stops", () => {
  // 20 km due east along one road: lunch at 5 km, an unnamed checkpoint at 9 km, coffee at 15 km.
  const road = Array.from({ length: 81 }, (_, index) => ({ lon: -75.5 + index * 0.00294, lat: 40.1385 }));
  const stop = (id: string, index: number, label?: string) => ({
    id: id as StopId, kind: "stop" as const, coordinate: road[index]!, provenance: { type: "map" as const, selectedAt: NOW }, ...(label === undefined ? {} : { label }),
  });
  const rideStops = [stop("stop_lunch", 20, "Lunch"), stop("stop_check", 36), stop("stop_coffee", 60, "Coffee")];

  async function ridden(reroutePlanner: GuidedReroutePlanner, listen?: RideListenPort) {
    const at = { along: 100 };
    const harnessed = await harness({
      position: "fresh", reroutePlanner, itinerary: rideStops.map(({ id }) => id), readRideStops: async () => rideStops, readRouteLine: async () => road,
      ...(listen === undefined ? {} : { listen }),
      createNavigationEngine: () => ({
        snapshot: () => ({ status: "active", message: null, frame: { distanceAlongMeters: at.along } }) as never,
        start: async () => ({ status: "active", message: null }) as never, syncLifecycle: async () => undefined, stop: async () => undefined, flush: async () => undefined,
      }) as never,
    });
    const rideTo = async (meters: number): Promise<void> => { at.along = meters; await act(async () => { harnessed.tick(); }); };
    await rideTo(200);
    return { ...harnessed, rideTo };
  }
  const left = (controller: Harness["controller"]) => controller.snapshot()?.remainingStopIds;

  it("are done once the rider has gone by them, and never before", async () => {
    const { store, controller, rideTo } = await ridden(replanner());
    await waitFor(() => expect(store.getState().nextStop).toMatchObject({ label: "Lunch", stopId: "stop_lunch" }));
    await rideTo(4_900);
    expect(left(controller)).toHaveLength(3);
    await rideTo(5_200);
    await waitFor(() => expect(left(controller)).toEqual(["stop_check", "stop_coffee"]));
    // A checkpoint without a name is nothing to skip.
    await waitFor(() => expect(store.getState().nextStop).toBeNull());
    await rideTo(9_300);
    await waitFor(() => expect(store.getState().nextStop).toMatchObject({ label: "Coffee" }));
    expect(controller.snapshot()?.completedStopIds).toEqual(["stop_lunch", "stop_check"]);
  });

  const without = (savedSeconds: number) => vi.fn<GuidedReroutePlanner["plan"]>(async () => ({
    status: "planned" as const, route: { planningGeneration: 12, routeId: "route_without" as never }, routeGeometryRef: "geo_without" as never,
    durationSeconds: 900, distanceMeters: 15_000, skipped: { label: "Lunch", savedSeconds, closureChecked: true },
  }));

  it("can be skipped from the menu", async () => {
    const plan = without(720);
    const { store, controller } = await ridden({ plan });
    await waitFor(() => expect(store.getState().nextStop).not.toBeNull());
    fireEvent.click(screen.getByTestId("ride-menu"));
    await act(async () => { fireEvent.click(screen.getByTestId("ride-skip-stop")); });
    await waitFor(() => expect(store.getState().rerouteMessage).toBe("Lunch skipped · 12 min shorter"));
    expect(plan.mock.calls[0]![0]).toMatchObject({ skip: { stopId: "stop_lunch" } });
    expect(left(controller)).toEqual(["stop_check", "stop_coffee"]);
  });

  it("stay when leaving one out fails", async () => {
    const { store, controller } = await ridden({ plan: vi.fn(async () => ({ status: "unavailable" as const, reason: "no-route" as const })) });
    await waitFor(() => expect(store.getState().nextStop).not.toBeNull());
    await act(async () => { await store.getState().skipStop(store.getState().nextStop!); });
    expect(store.getState().rerouteError).toBe("Couldn't leave out Lunch right now. Your route is unchanged.");
    expect(left(controller)).toHaveLength(3);
  });

  // The second is what a phone makes of "can you skip this stop" when it stops listening early.
  it.each([["skip this stop", "yes"], ["Can you skip this", "skip it"]])("can be skipped out loud: %s, %s", async (...words) => {
    const said = [...words];
    const listen = { available: async () => true, listen: vi.fn(async () => ({ status: "heard" as const, text: said.shift() ?? "" })), stop: vi.fn(), say: vi.fn(async () => undefined) };
    const plan = without(0);
    const { store } = await ridden({ plan }, listen);
    await waitFor(() => expect(store.getState().nextStop).not.toBeNull());
    const button = await screen.findByTestId("ride-voice");
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(store.getState().rerouteMessage).toBe("Lunch skipped · same road"));
    expect(listen.say).toHaveBeenCalledWith("Skip Lunch?");
  });
});
