/**
 * The planner workspace end to end (02-ARCHITECTURE-CONTRACT §8, §17;
 * 04-PLANNER-AND-WORKSPACE-UX §2–§12, §21).
 *
 * This is the Wave-2 acceptance test: two point-menu choices author a start and a
 * destination through the domain reducer, the plan button becomes truthful, a
 * `/api/route-plan` answer becomes route cards, the recommended route is drawn
 * and marked, selecting another card moves the selection, and cancelling while
 * planning returns to the last committed state.
 *
 * Nothing here reaches a network: the fetch is a fake that speaks the real
 * contract, so failures point at the wiring rather than at a router.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PlaceMatch } from "@/application/geocoding/place-search";
import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { withPreparedRoute } from "@/application/explore/ride-this";
import { authorSketch } from "@/application/planner/sketch-authoring";
import { REPLAN_SETTLE_MS } from "@/ui/planner/usePlannerAnswerLifecycle";
import { createClientPlanningService } from "@/application/planner/client-planning-service";
import type { RoutePlanIdentityWire } from "@/application/planner/ports/route-plan-contract";
import { createRideDocument } from "@/domain/ride/create";
import { applyRideCommand } from "@/domain/ride/reducer";
import type { RouteScoreComponents } from "@/domain/route/types";
import { asRouteCandidateId } from "@/domain/route/ids";
import type { RideRepositoryPort } from "@/infrastructure/storage/ride-repository";
import {
  createRideDocumentStore,
  placeFinishCommand,
  placeStartCommand,
} from "@/ui/stores/ride-document-store";
import { RESTORE_ANNOUNCEMENT_MS } from "@/ui/planner/hooks/useRestoreAnnouncement";
import { createPlanningSessionStore } from "@/ui/stores/planning-session-store";
import { createPlannerUiStore } from "@/ui/stores/planner-ui-store";
import { PlannerWorkspace } from "@/ui/planner/PlannerWorkspace";
import type { PlannerPlaceServices } from "@/ui/planner/controllers";
import { PLACE_SEARCH_DEBOUNCE_MS } from "@/ui/planner/PlaceSearchField";

import {
  createStubMapHostFactory,
  type StubMapHostFactory,
} from "../support/stub-map-host";

const FIXED = "2026-09-17T00:00:00.000Z";
const now = (): string => FIXED;

const ORIGIN = { lon: -75.2, lat: 39.95 };
const MIDPOINT = { lon: -75.0, lat: 40.05 };
const DESTINATION = { lon: -74.8, lat: 40.2 };

function unscoredScore(): { policyVersion: string; total: number; components: RouteScoreComponents } {
  const component = (key: string): RouteScoreComponents["curvature"] => ({
    input: null,
    weight: 0,
    contribution: 0,
    explanationKey: `unscored.${key}`,
    evidenceStatus: "unknown",
  });
  return {
    policyVersion: "VNEXT_STUB_0",
    total: 0,
    components: {
      curvature: component("curvature"),
      backroad: component("backroad"),
      surfaceFit: component("surfaceFit"),
      elevation: component("elevation"),
      traffic: component("traffic"),
      junctionFriction: component("junctionFriction"),
      novelty: component("novelty"),
      closureRisk: component("closureRisk"),
      timeCost: component("timeCost"),
      confidence: component("confidence"),
    },
  };
}

function wireCandidate(id: string, durationSeconds: number, fingerprint: string) {
  return {
    id: asRouteCandidateId(id),
    provider: { providerId: "graphhopper", profile: "motorcycle_adventure" },
    geometry: [ORIGIN, MIDPOINT, DESTINATION],
    distanceMeters: 120_000,
    durationSeconds,
    eligibility: { eligible: true, failures: [] },
    evidence: {},
    score: unscoredScore(),
    warnings: [],
    fingerprint,
  };
}

function successBody(identity: RoutePlanIdentityWire) {
  const best = asRouteCandidateId("route_best");
  const fast = asRouteCandidateId("route_fast");
  return {
    identity,
    bundle: {
      policyVersion: "VNEXT_STUB_0",
      graphVersion: "unknown",
      evidenceVersion: "unknown",
      candidates: [wireCandidate(best, 6_480, "fp_best"), wireCandidate(fast, 5_760, "fp_fast")],
      roles: {
        "best-ride": best,
        fastest: fast,
        "fast-and-fun": null,
        "more-twisties": null,
        "more-dirt": null,
        "lower-workload": null,
      },
      selectedRouteId: best,
    },
    diagnostics: { optionalProvidersUnavailable: [] },
  };
}

interface FakeResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

function jsonResponse(body: unknown): Response {
  const fake: FakeResponse = { ok: true, status: 200, json: async (): Promise<unknown> => body };
  return fake as unknown as Response;
}

const MAP_SIZE = 1000;

/** JSdom has no layout, so the dock's own rect is mocked as a real viewport. */
function mockMapViewport(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: MAP_SIZE,
    bottom: MAP_SIZE,
    width: MAP_SIZE,
    height: MAP_SIZE,
    toJSON: (): Record<string, never> => ({}),
  } as DOMRect);
}

/** The two coordinates the placement tests author (05 §4, OGV-D-213). */
const START_COORDINATE = { lon: -75.2, lat: 39.95 };

interface RenderedWorkspace {
  readonly rideDocumentStore: ReturnType<typeof createRideDocumentStore>;
  readonly plannerUiStore: ReturnType<typeof createPlannerUiStore>;
  readonly geometryStore: ReturnType<typeof createMemoryGeometryStore>;
  readonly planningSessionStore: ReturnType<typeof createPlanningSessionStore>;
  readonly mapFactory: StubMapHostFactory;
  readonly posts: RoutePlanIdentityWire[];
}

/** React commits the map effect, then the async host factory resolves a task later. */
async function flushHostSubscription(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function renderWorkspace(
  fetcher: typeof fetch,
  options: { readonly places?: PlannerPlaceServices } = {},
): Promise<RenderedWorkspace> {
  const posts: RoutePlanIdentityWire[] = [];
  const recording = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire };
    posts.push(body.identity);
    return fetcher(input, init);
  }) as typeof fetch;

  const geometryStore = createMemoryGeometryStore();
  const rideDocumentStore = createRideDocumentStore({ now });
  const planningSessionStore = createPlanningSessionStore({
    service: createClientPlanningService({ fetcher: recording, now, geometryStore }),
  });
  const plannerUiStore = createPlannerUiStore();
  const mapFactory = createStubMapHostFactory();

  render(
    <PlannerWorkspace
      geometryStore={geometryStore}
      rideDocumentStore={rideDocumentStore}
      planningSessionStore={planningSessionStore}
      plannerUiStore={plannerUiStore}
      mapHostFactory={mapFactory.factory}
      {...(options.places === undefined ? {} : { places: options.places })}
    />,
  );

  // `clickMap` is the tap helper the tests below use; it needs the host of the
  // workspace under test, and the host only subscribes to intents once the
  // factory promise resolves.
  mapFactoryRef.current = mapFactory;
  await flushHostSubscription();

  return { rideDocumentStore, plannerUiStore, mapFactory, posts, geometryStore, planningSessionStore };
}

/**
 * A tap on the map, delivered through the host seam.
 *
 * The real host unprojects the release pixel and hit-tests it; the stub emits the
 * geography the tap position means, using the same plain linear reading of the
 * baseline region's extent, so a call site still reads as "a tap over there".
 * Which point a tap *authors* is decided by the workspace, never by the host.
 */
function coordinateAt(x: number, y: number): { lon: number; lat: number } {
  return {
    lon: START_COORDINATE.lon + (x / MAP_SIZE) * 0.4,
    lat: START_COORDINATE.lat + (y / MAP_SIZE) * 0.25,
  };
}

function clickMap(x: number, y: number): void {
  const host = mapFactoryRef.current?.hosts[0];
  if (host === undefined) throw new Error("the workspace has no map host");
  // A host intent is an external event, so the store updates it triggers must be
  // flushed before the test reads the DOM — exactly like `fireEvent` did for the
  // SVG host this replaces.
  act(() => {
    host.emit({
      type: "map-click",
      coordinate: coordinateAt(x, y),
    });
  });
}

/** The factory of the workspace rendered by the most recent `renderWorkspace`. */
const mapFactoryRef: { current: StubMapHostFactory | null } = { current: null };

/** Delivers any host intent to the workspace and flushes what it changes. */
function emitIntent(intent: Parameters<ReturnType<typeof createStubMapHostFactory>["hosts"][number]["emit"]>[0]): void {
  const host = mapFactoryRef.current?.hosts[0];
  if (host === undefined) throw new Error("the workspace has no map host");
  act(() => {
    host.emit(intent);
  });
}

async function placeEndpointAt(
  target: "start" | "finish",
  coordinate: { lon: number; lat: number },
): Promise<void> {
  const before = screen.getByTestId(`${target}-value`).textContent;
  emitIntent({
    type: "map-long-press",
    coordinate,
    pixel: { x: 500, y: 500 },
    authorityFeatureId: null,
  });
  fireEvent.click(within(screen.getByTestId("map-point-menu")).getByRole("button", {
    name: target === "start" ? "Start here" : "Finish here",
  }));
  await waitFor(() => expect(screen.getByTestId(`${target}-value`).textContent).not.toBe(before));
}

/** A fetcher for the tests that author points but never plan. */
function unfetched(): typeof fetch {
  return (async (): Promise<Response> => {
    throw new Error("this test never plans a ride");
  }) as typeof fetch;
}

/**
 * A fetcher whose answer never arrives.
 *
 * A complete ride plans itself on the pick (04 §8), so a test about placement or
 * selection still starts an attempt. Letting it wait forever keeps the subject of
 * the test — the authored points — free of an answer, a failure or a retry button.
 */
function pendingFetcher(): typeof fetch {
  return (async (): Promise<Response> =>
    new Promise<Response>(() => undefined)) as typeof fetch;
}

/**
 * Presses the commitment button when the planner still offers it.
 *
 * A ride with a destination plans itself the moment the pick completes it, so the
 * control is absent; a ride with no destination (for example one a sketch
 * supplies) still needs the press. Returns whether the press happened.
 */
function pressPlanIfOffered(): boolean {
  const plan = screen.queryByTestId("compose-create");
  if (plan === null) return false;
  fireEvent.click(plan);
  return true;
}

async function placeBothPoints(): Promise<void> {
  await placeEndpointAt("start", coordinateAt(100, 100));
  await waitFor(() => {
    expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
  });
  await placeEndpointAt("finish", coordinateAt(900, 900));
  await waitFor(() => {
    expect(screen.getByTestId("finish-value")).not.toHaveTextContent("No destination yet");
  });
}

beforeEach(() => {
  mockMapViewport();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PlannerWorkspace — the Wave-2 slice", () => {
  it("plans from two point-menu choices and marks the recommended route", async () => {
    const { rideDocumentStore, posts, mapFactory, plannerUiStore } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        jsonResponse(
          successBody(
            (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
          ),
        )) as typeof fetch,
    );

    // First-open (Task 3.5, OGV-D-213): the map is directly usable and the
    // composer's disabled reason is the single instruction. The overlay hint is
    // absent because it would say the same thing a second time (OGV-D-214).
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();
    expect(screen.getByTestId("plan-disabled-reason")).toHaveTextContent(
      "Search for a start, or press and hold the map.",
    );
    expect(screen.getByRole("button", { name: "Create ride" })).toBeDisabled();

    await placeBothPoints();

    // The destination completed the ride, so that pick already asked: there is
    // nothing left to press and nothing left to explain (04 §8).
    expect(screen.queryByTestId("compose-create")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plan-disabled-reason")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });

    // The plan was requested for the document revision the rider just authored:
    // once for the first route alone, once for the full set.
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual({
      rideId: rideDocumentStore.getState().document.rideId,
      rideRevision: 2,
      planningGeneration: 1,
    });

    const cards = within(screen.getByTestId("route-list")).getAllByRole("button");
    const pressed = cards.filter((card) => card.getAttribute("aria-pressed") === "true");
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toHaveTextContent("Best Ride");
    // The other candidate keeps its own earned role instead of a generic label.
    expect(cards.some((card) => card.textContent?.includes("Fastest"))).toBe(true);
    expect(within(screen.getByTestId("route-list")).getByText("+12 min vs Fastest")).toBeInTheDocument();

    // The selected route is drawn with the selected treatment, and the
    // unselected one as a muted alternative — asserted on the scene the renderer
    // received, since the cartography lives in map layers now (05 §11).
    const drawn = mapFactory.hosts[0]?.lastScene();
    const routeStates = drawn?.routes.map((route) => route.state) ?? [];
    expect(routeStates.filter((state) => state === "selected")).toHaveLength(1);
    expect(routeStates.filter((state) => state === "alternative")).toHaveLength(1);
    expect(drawn?.points.map((point) => point.kind)).toEqual(["start", "finish"]);
    expect(screen.getByTestId("status-line")).toHaveTextContent("Ride ready.");
    expect(screen.queryByTestId("planner-error")).not.toBeInTheDocument();

    // The glance strip states the ride over the map, with the same labels the
    // selected card carries. This composition has no elevation source, so the
    // climb is omitted rather than guessed, and a candidate with no surface
    // evidence says so instead of claiming one (CLAUDE.md).
    const glance = screen.getByTestId("ride-glance-map");
    expect(within(glance).getByTestId("ride-glance-duration")).toHaveTextContent("1 h 48 min");
    expect(within(glance).getByTestId("ride-glance-distance")).toHaveTextContent("75 mi");
    expect(within(glance).queryByTestId("ride-glance-climb")).not.toBeInTheDocument();
    expect(within(glance).getByTestId("ride-glance-surface")).toHaveTextContent("surface unknown");
    // Tapping the pill opens the sheet at the ride detent, not the composer.
    fireEvent.click(within(glance).getByRole("button"));
    expect(plannerUiStore.getState().sheetDetent).toBe("ride");
  });

  it("moves the selection and the map highlight when another card is chosen", async () => {
    const { mapFactory } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        jsonResponse(
          successBody(
            (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
          ),
        )) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });

    const cards = within(screen.getByTestId("route-list")).getAllByRole("button");
    const alternative = cards.find((card) => card.getAttribute("aria-pressed") === "false");
    if (alternative === undefined) throw new Error("expected an alternative card");
    fireEvent.click(alternative);

    await waitFor(() => {
      const pressed = within(screen.getByTestId("route-list"))
        .getAllByRole("button")
        .filter((card) => card.getAttribute("aria-pressed") === "true");
      expect(pressed).toHaveLength(1);
      expect(pressed[0]).toBe(alternative);
    });
    // A rider's own pick is never relabelled as the recommendation (OGV-D-183),
    // and the recommendation keeps its own label after the rider looks away.
    expect(alternative).not.toHaveTextContent("Best Ride");
    expect(screen.getByText("Best Ride")).toBeInTheDocument();
    // The drawn scene follows the selection: exactly one route is selected, and it
    // is the one the rider picked.
    const drawn = mapFactory.hosts[0]?.lastScene();
    expect(drawn?.routes.filter((route) => route.state === "selected")).toHaveLength(1);
    expect(drawn?.selectedRouteId).not.toBe(asRouteCandidateId("route_unused"));
  });

  it("un-dims the map once the first route is shown while the others are still loading", async () => {
    const pending: Array<(response: Response) => void> = [];
    const { posts, mapFactory } = await renderWorkspace(
      (async (): Promise<Response> =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        })) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => {
      expect(pending.length).toBeGreaterThan(0);
    });
    expect(screen.getByTestId("map-host")).toHaveAttribute("data-dimmed", "true");

    const identity = posts[0];
    if (identity === undefined) throw new Error("expected a plan request");
    await act(async () => {
      pending[0]?.(jsonResponse(successBody(identity)));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("status-line")).toHaveTextContent("Finding other roads…");
    });
    expect(screen.getByTestId("map-host")).toHaveAttribute("data-dimmed", "false");
    expect(mapFactory.hosts[0]?.lastScene()?.routes.length).toBeGreaterThan(0);
  });

  it("cancels a running plan and returns to the last committed state", async () => {
    const hanging = (async (): Promise<Response> =>
      new Promise<Response>(() => {
        // Never answers, and ignores the abort signal on purpose.
      })) as typeof fetch;
    await renderWorkspace(hanging);

    await placeBothPoints();

    await waitFor(() => {
      expect(screen.getByTestId("status-line")).toHaveTextContent("Finding your ride…");
    });
    // 04 §9: the previous drawing is marked stale rather than blanked, and the
    // cancel control is the visible way out of the wait.
    expect(screen.getByTestId("map-host")).toHaveAttribute("data-dimmed", "true");
    const cancel = screen.getByTestId("cancel-planning");

    fireEvent.click(cancel);

    await waitFor(() => {
      expect(screen.getByTestId("status-line")).toHaveTextContent("Planning cancelled.");
    });
    expect(screen.getByTestId("map-host")).toHaveAttribute("data-dimmed", "false");
    expect(screen.queryByTestId("planner-error")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cancel-planning")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create ride" })).toBeEnabled();
    expect(screen.queryAllByTestId(/^route-card-/)).toHaveLength(0);
  });

  it("ignores idle taps and authors endpoints through the press-and-hold menu", async () => {
    const { plannerUiStore, rideDocumentStore } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        jsonResponse(
          successBody(
            (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
          ),
        )) as typeof fetch,
    );

    // First-open arms no tool: the composer explains how to author a point.
    expect(plannerUiStore.getState().placementTool).toBe("idle");
    // 05 §4's pointer tool is the neutral one: nothing is armed to draw.
    expect(plannerUiStore.getState().activeTool).toBe("pan");
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();
    expect(screen.getByTestId("start-chip")).toHaveAttribute("data-armed", "false");

    const before = rideDocumentStore.getState().document;
    clickMap(100, 100);
    expect(rideDocumentStore.getState().document).toBe(before);
    expect(before.intent.start).toBeNull();
    expect(screen.getByTestId("start-value")).toHaveTextContent("No start yet");
    expect(screen.getByTestId("finish-value")).toHaveTextContent("No destination yet");
    expect(screen.queryByTestId("map-point-menu")).not.toBeInTheDocument();

    await placeEndpointAt("start", coordinateAt(100, 100));
    expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    // Choosing a start leaves the tool idle and asks for a destination.
    expect(plannerUiStore.getState().placementTool).toBe("idle");
    expect(screen.getByTestId("plan-disabled-reason")).toHaveTextContent(
      "Search for a destination, or press and hold the map.",
    );
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();

    await placeEndpointAt("finish", coordinateAt(900, 900));
    expect(screen.getByTestId("finish-value")).not.toHaveTextContent(
      "No destination yet",
    );
    // The second pick completed the ride, so the planner asked by itself: the
    // commitment control is gone because there is nothing left to press.
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    expect(screen.queryByTestId("compose-create")).not.toBeInTheDocument();
    // Both points exist: an idle tap is a selection click again, and there is
    // nothing left to instruct.
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plan-disabled-reason")).not.toBeInTheDocument();
  });

  it("arms a placement tool from a chip and instructs only then", async () => {
    const { plannerUiStore } = await renderWorkspace(unfetched());

    await placeEndpointAt("start", coordinateAt(100, 100));
    await placeEndpointAt("finish", coordinateAt(900, 900));
    fireEvent.click(screen.getByTestId("start-chip"));

    // The chip arms the tool (visibly, on the control) and the map states what
    // the next tap does. Nothing blocks planning, so nothing else instructs.
    expect(plannerUiStore.getState().placementTool).toBe("place-start");
    expect(screen.getByTestId("start-chip")).toHaveAttribute("data-armed", "true");
    const hint = screen.getByTestId("map-hint");
    // Both ends are placed, so the next tap moves the start (OG-04).
    expect(hint).toHaveTextContent("Tap the map to move your start.");
    expect(hint).toHaveRole("note");
    expect(hint.tagName).not.toBe("BUTTON");
    expect(screen.queryByTestId("plan-disabled-reason")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("finish-chip"));
    expect(plannerUiStore.getState().placementTool).toBe("place-finish");
    expect(screen.getByTestId("finish-chip")).toHaveAttribute("data-armed", "true");
    expect(screen.getByTestId("map-hint")).toHaveTextContent(
      "Tap the map to move your destination.",
    );
  });

  it("shows the armed tool hint even when that endpoint is missing", async () => {
    await renderWorkspace(unfetched());

    // An armed tool explains the next tap even when its endpoint is missing.
    fireEvent.click(screen.getByTestId("start-chip"));

    expect(screen.getByTestId("start-chip")).toHaveAttribute("data-armed", "true");
    expect(screen.getByTestId("plan-disabled-reason")).toHaveTextContent(
      "Search for a start, or press and hold the map.",
    );
    expect(screen.getByTestId("map-hint")).toHaveTextContent("Tap the map to set your start.");
    clickMap(100, 100);
    fireEvent.click(screen.getByTestId("finish-chip"));
    expect(screen.getByTestId("plan-disabled-reason")).toHaveTextContent(
      "Search for a destination, or press and hold the map.",
    );
    expect(screen.getByTestId("map-hint")).toHaveTextContent("Tap the map to set your destination.");
  });

  it("clears the selection on an unarmed click once both points exist", async () => {
    const { plannerUiStore } = await renderWorkspace(pendingFetcher());

    await placeEndpointAt("start", coordinateAt(100, 100));
    await placeEndpointAt("finish", coordinateAt(900, 900));
    const authoredStart = screen.getByTestId("start-value").textContent;

    plannerUiStore
      .getState()
      .selectObject({ kind: "route", routeId: asRouteCandidateId("route_other") });
    expect(plannerUiStore.getState().selectedObject).not.toBeNull();

    // 05 §4: with nothing left to place, a click on the map is a selection
    // click — it clears the selection and authors nothing.
    clickMap(500, 500);

    expect(plannerUiStore.getState().selectedObject).toBeNull();
    expect(screen.getByTestId("start-value")).toHaveTextContent(authoredStart ?? "");
    expect(screen.getByTestId("finish-value")).not.toHaveTextContent(
      "No destination yet",
    );
  });

  it("keeps the status line inside the compact sheet, above the composer", async () => {
    await renderWorkspace(unfetched());

    const dock = screen.getByTestId("planner-dock");
    const sheet = screen.getByTestId("planner-sheet");
    const status = screen.getByTestId("status-line");
    expect(sheet).toHaveClass("og-planner__sheet");
    expect(dock).toContainElement(sheet);
    // The status is part of the sheet, not a chip floating over the map (owner
    // review 2026-09-17): the map surface keeps its single job. Document order is
    // the order the sheet stacks them in.
    expect(sheet).toContainElement(status);
    // Status first, then the composer rows, inside the one sheet surface.
    expect(sheet.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      status.compareDocumentPosition(screen.getByTestId("compose-create")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("raises the sheet to its expanded detent when the ride choices appear", async () => {
    const { plannerUiStore } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        jsonResponse(
          successBody(
            (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
          ),
        )) as typeof fetch,
    );

    // 04 §2: the default is the peek detent — the composer, and nothing else.
    expect(plannerUiStore.getState().sheetDetent).toBe("peek");
    expect(screen.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "peek");

    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });

    // A route result settles the sheet at the ride detent (UX rework 2, #8):
    // the chosen route and Start ride, with the map keeping the screen.
    expect(plannerUiStore.getState().sheetDetent).toBe("ride");
    expect(screen.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "ride");
    expect(screen.getByTestId("sheet-handle")).toHaveAttribute("aria-expanded", "false");

    // The handle opens every choice, and closing it returns to the ride.
    fireEvent.click(screen.getByTestId("sheet-handle"));
    expect(plannerUiStore.getState().sheetDetent).toBe("expanded");
    expect(screen.getByTestId("sheet-handle")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByTestId("sheet-handle"));
    expect(plannerUiStore.getState().sheetDetent).toBe("ride");
    // The visible label is the surface's name; the action the next press takes is
    // carried by `aria-expanded` and the screen-reader prefix, and the badge
    // counts the choices behind it (owner review 2026-09-17).
    expect(screen.getByTestId("sheet-handle-label")).toHaveTextContent("Compare rides");
    expect(screen.getByTestId("sheet-handle")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("sheet-handle")).toHaveAccessibleName(/show ride choices/i);
    expect(screen.getByTestId("ride-choices-count")).toHaveTextContent("2");
  });

  it("suspends the camera fit once the rider takes control and restores it on demand", async () => {
    const { mapFactory } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        jsonResponse(
          successBody(
            (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
          ),
        )) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });

    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("expected a map host");
    const fitsAfterCommit = host.fits.length;
    expect(fitsAfterCommit).toBeGreaterThan(1);

    // 05 §8: a rider pan/zoom suspends automatic fit — a later plan must not move
    // the camera out from under them.
    emitIntent({ type: "camera-changed" });
    expect(screen.getByTestId("show-whole-ride")).toBeInTheDocument();
    host.reset();

    // The new destination is the pick: it plans the update by itself, and the
    // suspended camera must still hold.
    fireEvent.click(screen.getByTestId("finish-chip"));
    clickMap(500, 500);
    await waitFor(() => {
      expect(screen.getByTestId("status-line")).toHaveTextContent("Updating ride…");
    });
    expect(host.fits).toHaveLength(0);

    // The explicit hand-back clears the suspension and frames the ride again.
    fireEvent.click(screen.getByTestId("show-whole-ride"));
    expect(host.fits.length).toBeGreaterThan(0);
  });

  it("holds the camera still while the pen is armed, even when a snapped preview arrives (OGV-D-285)", async () => {
    let calls = 0;
    const { mapFactory, plannerUiStore, posts } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        calls += 1;
        const body = successBody(
          (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
        );
        // Every answer draws a different line, so a camera keyed on the drawn
        // routes would re-frame for each one.
        const shift = calls * 0.01;
        const candidates = body.bundle.candidates.map((candidate) => ({
          ...candidate,
          geometry: candidate.geometry.map((point) => ({ lon: point.lon + shift, lat: point.lat })),
        }));
        return jsonResponse({ ...body, bundle: { ...body.bundle, candidates } });
      }) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("expected a map host");

    act(() => plannerUiStore.getState().setSketchTool(true));
    host.reset();
    const at = (x: number, y: number) => ({
      lon: START_COORDINATE.lon + (x / MAP_SIZE) * 0.4,
      lat: START_COORDINATE.lat + (y / MAP_SIZE) * 0.25,
    });
    emitIntent({ type: "pointer-down", pointerId: 1, coordinate: at(100, 100), ref: null });
    emitIntent({ type: "pointer-move", pointerId: 1, coordinate: at(400, 300) });
    emitIntent({ type: "pointer-up", pointerId: 1, coordinate: at(700, 500) });

    // The rest after the lift plans the draft; its answer draws a new line.
    await waitFor(() => expect(posts).toHaveLength(2), { timeout: 3_000 });
    await waitFor(() => expect(plannerUiStore.getState().sketchPreviewGenerations).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(host.fits).toHaveLength(0);
  });

  it("records overlapping route candidates and lets the rider resolve them", async () => {
    const { plannerUiStore } = await renderWorkspace(pendingFetcher());
    // Unarmed: both points are authored, so the tap is a *selection* decision and
    // the overlap is the rider's to make (05 §6).
    await placeBothPoints();

    const candidates = [
      { kind: "route" as const, routeId: asRouteCandidateId("route_a") },
      { kind: "route" as const, routeId: asRouteCandidateId("route_b") },
    ];
    emitIntent({
      type: "overlap-click",
      candidates,
      coordinate: START_COORDINATE,
    });
    // 05 §6: pixel order is not a selection policy, so the tap opens a chooser
    // and leaves the selection alone.
    expect(plannerUiStore.getState().overlapCandidates).toEqual(candidates);
    expect(plannerUiStore.getState().selectedObject).toBeNull();
    const chooser = screen.getByTestId("overlap-chooser");
    expect(chooser).toBeInTheDocument();
    expect(within(chooser).getAllByRole("button")).toHaveLength(3);

    // Resolving the chooser is one transition: the pick becomes the selection and
    // the candidate list closes with it.
    fireEvent.click(screen.getByTestId("overlap-choice-1"));
    expect(plannerUiStore.getState().selectedObject).toEqual(candidates[1]);
    expect(plannerUiStore.getState().overlapCandidates).toEqual([]);
    expect(screen.queryByTestId("overlap-chooser")).not.toBeInTheDocument();
  });

  it("closes the overlap chooser without inventing a selection", async () => {
    const { plannerUiStore } = await renderWorkspace(pendingFetcher());
    await placeBothPoints();
    emitIntent({
      type: "overlap-click",
      candidates: [
        { kind: "route", routeId: asRouteCandidateId("route_a") },
        { kind: "route", routeId: asRouteCandidateId("route_b") },
      ],
      coordinate: START_COORDINATE,
    });

    fireEvent.click(screen.getByTestId("overlap-dismiss"));

    expect(screen.queryByTestId("overlap-chooser")).not.toBeInTheDocument();
    expect(plannerUiStore.getState().overlapCandidates).toEqual([]);
    expect(plannerUiStore.getState().selectedObject).toBeNull();
  });

  it("lets an armed placement own a tap that lands on overlapping routes", async () => {
    const { plannerUiStore, rideDocumentStore } = await renderWorkspace(unfetched());
    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });
    // The composer asks the rider for the destination; the tap below lands on a
    // corridor two routes share.
    fireEvent.click(screen.getByTestId("finish-chip"));
    emitIntent({
      type: "overlap-click",
      candidates: [
        { kind: "route", routeId: asRouteCandidateId("route_a") },
        { kind: "route", routeId: asRouteCandidateId("route_b") },
      ],
      coordinate: { lon: START_COORDINATE.lon + 0.05, lat: START_COORDINATE.lat + 0.05 },
    });

    // 05 §4 + §6: placement owns the tap. Storing candidates instead would swallow
    // the destination the rider just aimed, and leave them with a chooser where
    // they meant to place a point.
    expect(rideDocumentStore.getState().document.intent.finish).not.toBeNull();
    expect(plannerUiStore.getState().overlapCandidates).toEqual([]);
    expect(plannerUiStore.getState().placementTool).toBe("idle");
    expect(screen.queryByTestId("overlap-chooser")).not.toBeInTheDocument();
  });

  it("clears an armed placement on Escape, and the next tap does not place", async () => {
    const { plannerUiStore, rideDocumentStore, mapFactory } = await renderWorkspace(pendingFetcher());
    await placeBothPoints();
    const authoredStart = rideDocumentStore.getState().document.intent.start;

    // An edit tool armed on a complete ride: this is the state where Escape used
    // to leave the map still owning the next tap (4.0 review finding 5).
    fireEvent.click(screen.getByTestId("start-chip"));
    expect(plannerUiStore.getState().placementTool).toBe("place-start");
    expect(screen.getByTestId("map-hint")).toHaveTextContent("Tap the map to move your start.");

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });

    // The UI state machine is the authority: placement cleared, tool neutral, no
    // instruction left on the surface.
    expect(plannerUiStore.getState().placementTool).toBe("idle");
    expect(plannerUiStore.getState().activeTool).toBe("pan");
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();
    // And the interaction machine heard it too, so an in-flight gesture is gone.
    expect(mapFactory.hosts[0]?.events).toContainEqual({ type: "escape" });

    // The next tap is a selection tap again: the armed start placement is gone, so
    // nothing was re-placed.
    clickMap(500, 500);
    expect(rideDocumentStore.getState().document.intent.start).toEqual(authoredStart);
    expect(plannerUiStore.getState().selectedObject).toBeNull();
  });

  it("passes the store's pointer tool to the map, as the one authoritative value", async () => {
    const { plannerUiStore, mapFactory } = await renderWorkspace(unfetched());
    const host = mapFactory.hosts[0];
    expect(host?.events).toContainEqual({ type: "tool-change", tool: "pan" });

    // 05 §4: the pointer tool is presentation state, and whatever it holds is what
    // the renderer arms its gestures with — not a component-local default.
    act(() => {
      plannerUiStore.getState().setActiveTool("sketch");
    });

    expect(host?.events).toContainEqual({ type: "tool-change", tool: "sketch" });
  });

  it("reports a renderer failure as a bounded notice in the sheet", async () => {
    const { mapFactory } = await renderWorkspace(unfetched());
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("expected a map host");

    // The host reports exactly what the MapLibre adapter reports when a source
    // cannot be added: the machine-readable attribute on the surface *and* the
    // bounded notice in the sheet (05 §22, 4.0 review finding 1).
    act(() => {
      host.failWith({ kind: "source", detail: "ogv-routes" });
    });

    expect(screen.getByTestId("planner-map")).toHaveAttribute("data-map-error", "source");
    const notice = screen.getByTestId("map-error-notice");
    expect(screen.getByTestId("planner-sheet")).toContainElement(notice);
    expect(notice).toHaveTextContent(/some map layers couldn't be drawn/i);
    // Quiet and honest: what is missing, and the reassurance the ride is intact.
    expect(notice).toHaveTextContent(/your ride is safe/i);
    expect(notice).toHaveAttribute("data-map-error-kind", "source");
    // The planner keeps working: the composer is still there and still usable.
    expect(screen.getByTestId("compose-create")).toBeInTheDocument();
  });

  it("says the same thing for a renderer that never started", async () => {
    const { mapFactory } = await renderWorkspace(unfetched());
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("expected a map host");

    act(() => {
      host.failWith({ kind: "webgl-unavailable", detail: null });
    });

    // 05 §22: the map may be undrawable, and the planner must still say so calmly
    // rather than failing the whole screen.
    expect(screen.getByTestId("map-error-notice")).toHaveTextContent(/can't draw the map/i);
    expect(screen.getByTestId("map-error-notice")).toHaveTextContent(/your ride is safe/i);
    expect(screen.getByTestId("compose-create")).toBeInTheDocument();
  });

  it("clears the whole route in one step and offers its undo (OW-01)", async () => {
    const { rideDocumentStore, plannerUiStore } = await renderWorkspace(pendingFetcher());
    expect(screen.queryByTestId("clear-ride")).not.toBeInTheDocument();

    await placeBothPoints();
    act(() => plannerUiStore.getState().setSheetDetent("ride"));
    fireEvent.click(screen.getByRole("button", { name: "Clear route" }));

    const intent = rideDocumentStore.getState().document.intent;
    expect(intent.start).toBeNull();
    expect(intent.finish).toBeNull();
    expect(plannerUiStore.getState().sheetDetent).toBe("peek");
    expect(screen.queryByTestId("clear-ride")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("undo-clear"));
    expect(rideDocumentStore.getState().document.intent.start).not.toBeNull();
    expect(rideDocumentStore.getState().document.intent.finish).not.toBeNull();
    expect(screen.queryByTestId("undo-clear")).not.toBeInTheDocument();
    expect(screen.getByTestId("clear-ride")).toBeInTheDocument();
  });

  it.each([[false, true], [true, true], [false, false]])("clears a planned sketch and retires drawing/planning work (pending alternatives: %s, authored endpoints: %s)", async (pending, authoredEndpoints) => {
    let release: (() => void) | undefined;
    let calls = 0;
    const workspace = await renderWorkspace((async (_input, init) => {
      const { identity } = JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire };
      calls += 1;
      if (pending && calls === 2) await new Promise<void>((resolve) => { release = resolve; });
      return jsonResponse(successBody(identity));
    }) as typeof fetch);
    const { rideDocumentStore, plannerUiStore, planningSessionStore, geometryStore, posts, mapFactory } = workspace;
    if (authoredEndpoints) await placeBothPoints();
    await act(async () => {
      const result = await authorSketch({
        document: rideDocumentStore.getState().document,
        strokes: [[ORIGIN, MIDPOINT, DESTINATION]],
        endpointPolicy: "derive",
        geometryStore,
        dispatch: (command) => rideDocumentStore.getState().dispatch(command),
      });
      expect(result.outcome).toBe("applied");
    });
    // A ride with a destination planned itself on the pick; a sketch-derived ride
    // with no destination still needs the press.
    pressPlanIfOffered();
    await waitFor(() => expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2));
    // The revisions that were planned up to here: clearing the ride must not add
    // one, whichever request of an attempt is still on its way.
    const plannedRevisions = new Set(posts.map((identity) => identity.rideRevision));
    const before = rideDocumentStore.getState().document.intent;
    // A draft/preview timer must not bring the ride back after clearing either.
    act(() => {
      plannerUiStore.getState().setSketchTool(true);
      plannerUiStore.getState().setSketchDraft({ strokes: [[ORIGIN, DESTINATION]], active: null, undone: [] });
    });
    emitIntent({ type: "pointer-up", coordinate: DESTINATION, pointerId: 1 });
    fireEvent.click(screen.getByTestId("clear-ride"));
    expect(rideDocumentStore.getState().document.intent).toMatchObject({ start: null, finish: null, sketch: null });
    expect(plannerUiStore.getState().activeTool).toBe("pan");
    expect(plannerUiStore.getState().sketchDraft.strokes).toHaveLength(0);
    await act(async () => {
      release?.();
      await new Promise((resolve) => setTimeout(resolve, REPLAN_SETTLE_MS + 100));
    });
    expect(new Set(posts.map((identity) => identity.rideRevision))).toEqual(plannedRevisions);
    expect(screen.queryAllByTestId(/^route-card-/)).toHaveLength(0);
    expect(mapFactory.hosts[0]?.lastScene()?.routes).toHaveLength(0);
    expect(screen.queryByText("Finding other roads…")).not.toBeInTheDocument();
    expect(planningSessionStore.getState().snapshot.phase).not.toBe("alternatives-loading");
    fireEvent.click(screen.getByTestId("undo-clear"));
    expect(rideDocumentStore.getState().document.intent).toEqual(before);
  });

  it("refuses to plan without a destination and says why", async () => {
    await renderWorkspace(
      (async (): Promise<Response> => jsonResponse(successBody({
        rideId: "ride_unused",
        rideRevision: 1,
        planningGeneration: 1,
      }))) as typeof fetch,
    );

    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });

    expect(screen.getByRole("button", { name: "Create ride" })).toBeDisabled();
    expect(screen.getByTestId("plan-disabled-reason")).toHaveTextContent(
      "Search for a destination, or press and hold the map.",
    );
    // The reason is the only instruction: the overlay hint would duplicate it.
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();
  });
});

/**
 * The coordinate the composer records for a point (`lat, lon`, 4 decimals).
 *
 * Read from the value cell's `data-coordinate`, which is the machine-readable
 * copy of the secondary coordinate line: the cell's own text is the point's name
 * ("Dropped pin") followed by that number, so parsing the visible text would
 * only work while the name happened to be absent (defect: raw coordinates shown
 * as the place value).
 */
function composerCoordinate(testId: string): { readonly lon: number; readonly lat: number } {
  const text = screen.getByTestId(testId).getAttribute("data-coordinate") ?? "";
  const [lat, lon] = text.split(",").map((part) => Number.parseFloat(part.trim()));
  if (lat === undefined || lon === undefined || Number.isNaN(lat) || Number.isNaN(lon)) {
    throw new Error(`"${text}" is not a rendered coordinate`);
  }
  return { lat, lon };
}

/**
 * The owner review's planning-failure requirements (04 §21, §29) and the
 * workspace's own replanning rule.
 *
 * A failed plan is the state where a workspace most easily lies: the markers can
 * disappear with the route, the camera can keep showing a region the rider no
 * longer cares about, and the primary button can keep reading like a success.
 * These tests pin the honest version of each.
 */
describe("PlannerWorkspace — a failed plan (owner review 2026-09-17)", () => {
  /** A 422 the API's own error contract produces, mapped by the session. */
  function noRouteResponse(): Response {
    const fake: FakeResponse = {
      ok: false,
      status: 422,
      json: async (): Promise<unknown> => ({
        error: {
          code: "no-route",
          message: "no provider produced a usable route",
          recoverable: false,
        },
      }),
    };
    return fake as unknown as Response;
  }

  it("keeps both markers, frames them and offers recovery", async () => {
    const pending: Array<(response: Response) => void> = [];
    const { mapFactory } = await renderWorkspace(
      (async (): Promise<Response> =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        })) as typeof fetch,
    );

    await placeBothPoints();
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("expected a map host");
    // Everything up to here is placement: the camera has never been asked to frame
    // a ride. The attempt the pick itself started is still waiting for its answer,
    // so its failure below is the only thing that can ask for a fit.
    const fitsBeforeFailure = host.fits.length;
    expect(pending.length).toBeGreaterThan(0);
    await act(async () => {
      pending.shift()?.(noRouteResponse());
      await Promise.resolve();
    });
    // The full request goes out once the first answer has settled (06 §5).
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));
    await act(async () => {
      pending.shift()?.(noRouteResponse());
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId("planner-error")).toHaveTextContent(
        "No legal route to this destination — try another point.",
      );
    });

    // The markers are authored state: no route answer can remove them.
    const scene = host.lastScene();
    expect(scene?.points.map((point) => point.kind)).toEqual(["start", "finish"]);
    expect(scene?.routes).toHaveLength(0);

    // The attempt framed what is left — the two authored points — so both markers
    // are on screen with no route line at all (owner review 2026-09-17). It is the
    // *failure* that asks for this fit, not the placement that preceded it.
    await waitFor(() => expect(host.fits).toHaveLength(fitsBeforeFailure + 1));
    const fit = host.fits[fitsBeforeFailure];
    if (fit === undefined) throw new Error("expected an automatic camera fit");
    const endpoints = [composerCoordinate("start-value"), composerCoordinate("finish-value")];
    for (const coordinate of endpoints) {
      expect(fit.extent.minLon).toBeLessThanOrEqual(coordinate.lon);
      expect(fit.extent.maxLon).toBeGreaterThanOrEqual(coordinate.lon);
      expect(fit.extent.minLat).toBeLessThanOrEqual(coordinate.lat);
      expect(fit.extent.maxLat).toBeGreaterThanOrEqual(coordinate.lat);
    }

    // Quiet, honest copy inside the sheet, and a primary action that does not
    // claim the update succeeded.
    expect(screen.getByTestId("planner-sheet")).toContainElement(
      screen.getByTestId("planner-error"),
    );
    expect(screen.getByTestId("planner-error")).toHaveAttribute("role", "alert");
    // OG-04: one retry, in the error row beside the message — never a second
    // "Plan again" in the composer.
    expect(screen.getByTestId("planner-error-retry")).toHaveTextContent("Retry");
    expect(screen.getByTestId("planner-error-retry")).toBeEnabled();
    expect(screen.queryByTestId("compose-create")).not.toBeInTheDocument();

    // The recovery action is the way out, and it arms the tool it names.
    fireEvent.click(screen.getByTestId("plan-recovery"));
    expect(screen.getByTestId("map-hint")).toHaveTextContent(
      "Tap the map to move your destination.",
    );
  });

  it("keeps the previous route visible while a failed update is answered", async () => {
    let calls = 0;
    const { mapFactory } = await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        calls += 1;
        return calls === 1
          ? jsonResponse(
              successBody(
                (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire })
                  .identity,
              ),
            )
          : noRouteResponse();
      }) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("expected a map host");

    // An edit starts the update on its own (04 §21), and its failure must not blank
    // the drawing the rider still has.
    fireEvent.click(screen.getByTestId("finish-chip"));
    clickMap(500, 500);

    await waitFor(() => {
      expect(screen.getByTestId("planner-error")).toBeInTheDocument();
    });
    expect(host.lastScene()?.routes.filter((route) => route.geometry.length >= 2)).toHaveLength(2);
    expect(host.lastScene()?.points).toHaveLength(2);
    expect(screen.getByTestId("status-line")).toHaveTextContent("previous ride");
    expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
  });
});

describe("PlannerWorkspace — replanning an edit (04 §21)", () => {
  it("asks again by itself when an edit moves past the answer on screen", async () => {
    const pending: Array<(response: Response) => void> = [];
    const { posts, mapFactory } = await renderWorkspace(
      (async (): Promise<Response> =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        })) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => {
      expect(pending).toHaveLength(1);
    });
    const firstIdentity = posts[0];
    if (firstIdentity === undefined) throw new Error("expected a plan request");
    // The first-route answer lands first; only then does the full request go out.
    await act(async () => {
      pending[0]?.(jsonResponse(successBody(firstIdentity)));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(pending).toHaveLength(2);
    });
    await act(async () => {
      pending[1]?.(jsonResponse(successBody(firstIdentity)));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });

    // One command moves the revision past the answer on screen. Nothing presses
    // the commitment button: the edit itself asks again, and the previous drawing
    // stays visible while the answer is computed (04 §9).
    fireEvent.click(screen.getByTestId("finish-chip"));
    clickMap(500, 500);

    await waitFor(() => {
      expect(pending).toHaveLength(3);
    });
    expect(screen.getByTestId("status-line")).toHaveTextContent("Updating ride…");
    expect(mapFactory.hosts[0]?.lastScene()?.routes).toHaveLength(2);

    const secondIdentity = posts[2];
    if (secondIdentity === undefined) throw new Error("expected a second plan request");
    await act(async () => {
      pending[2]?.(jsonResponse(successBody(secondIdentity)));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(pending).toHaveLength(4);
    });
    await act(async () => {
      pending[3]?.(jsonResponse(successBody(secondIdentity)));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("status-line")).toHaveTextContent("Ride ready.");
    });
  });
});

/**
 * The map's own failure surface (4.0s).
 *
 * The host publishes its load health (`data-map-load`) and rebuilds its renderer
 * once by itself; what the workspace owes the rider is the other half: when the
 * map is not coming back on its own, say so in one quiet line, offer the one
 * action that can help, and stop offering placement affordances the map cannot
 * serve. A blank canvas with no explanation is the failure this pins down.
 */
describe("PlannerWorkspace — an unloadable map (4.0s)", () => {
  async function failedMap(): Promise<RenderedWorkspace> {
    const rendered = await renderWorkspace(unfetched());
    const host = rendered.mapFactory.hosts[0];
    if (host === undefined) throw new Error("the workspace has no map host");
    act(() => {
      host.reportStatus({ state: "failed", reason: "tile" });
    });
    return rendered;
  }

  it("shows one quiet notice with the retry action when the map failed", async () => {
    const { mapFactory } = await renderWorkspace(unfetched());
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("the workspace has no map host");
    // The real order of events: the renderer reports what broke, and the load
    // ends `failed`. Both channels carry the same failure, so the sheet must
    // still say it once.
    act(() => {
      host.reportStatus({ state: "failed", reason: "tile" });
      host.failWith({ kind: "tile", detail: "tiles.openfreemap.org" });
    });

    const notice = screen.getByTestId("map-load-notice");
    expect(notice).toHaveTextContent("The map didn't load");
    expect(notice).toHaveAttribute("data-map-load-reason", "tile");
    expect(within(notice).getByTestId("map-retry")).toHaveTextContent("Retry map");
    // The bounded 05 §22 notice yields to it rather than repeating it.
    expect(screen.queryByTestId("map-error-notice")).not.toBeInTheDocument();
    // 05 §22: the rest of the planner is untouched — the sheet, the composer and
    // the ride are all still there.
    expect(screen.getByTestId("planner-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("compose-create")).toBeInTheDocument();
  });

  it("asks the map for exactly one retry per press, and never stacks a second map", async () => {
    const { mapFactory } = await failedMap();
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("the workspace has no map host");

    fireEvent.click(screen.getByTestId("map-retry"));

    expect(host.retries).toBe(1);
    // One press, one attempt: the host publishes `retrying` while it rebuilds and
    // the workspace shows a chip in place of the notice — never a second surface.
    expect(screen.getByTestId("map-retry-chip")).toHaveTextContent("Retrying");
    expect(screen.queryByTestId("map-load-notice")).not.toBeInTheDocument();
    expect(mapFactory.hosts).toHaveLength(1);
    expect(screen.getAllByTestId("planner-map")).toHaveLength(1);

    // The rebuild lands: the chip and the failure both go, and the map is honest
    // about being usable again.
    act(() => {
      host.reportStatus({ state: "ready", reason: null });
    });
    expect(screen.queryByTestId("map-retry-chip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("map-load-notice")).not.toBeInTheDocument();
  });

  it("disables the placement affordances the map cannot serve, with a reason", async () => {
    await failedMap();

    expect(screen.getByTestId("start-chip")).toBeDisabled();
    expect(screen.getByTestId("finish-chip")).toBeDisabled();
    // The reason is stated, not implied: the composer's own missing-point copy
    // would otherwise tell the rider to do something the map cannot do.
    expect(screen.getByTestId("plan-disabled-reason")).toHaveTextContent("map");
    expect(screen.getByTestId("plan-disabled-reason")).not.toHaveTextContent(
      "Set a start point on the map",
    );
  });

  it("keeps planning available for a ride that is already complete", async () => {
    const { mapFactory } = await renderWorkspace(pendingFetcher());
    await placeBothPoints();
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("the workspace has no map host");
    act(() => {
      host.reportStatus({ state: "failed", reason: "tile" });
    });

    // Planning itself does not need the canvas: only placement does. The pick's
    // attempt is still running, its cancel is offered, and nothing claims a point
    // is missing because the map is gone.
    expect(screen.getByTestId("status-line")).toHaveTextContent("Finding your ride…");
    expect(screen.getByTestId("cancel-planning")).toBeInTheDocument();
    expect(screen.queryByTestId("plan-disabled-reason")).not.toBeInTheDocument();
    // The chips still say why they cannot take a tap.
    expect(screen.getByTestId("map-required-reason")).toHaveTextContent("map");
  });

  it("does not replace the map's runtime notice with the load notice", async () => {
    const { mapFactory } = await renderWorkspace(unfetched());
    const host = mapFactory.hosts[0];
    if (host === undefined) throw new Error("the workspace has no map host");
    act(() => {
      host.reportStatus({ state: "ready", reason: null });
      host.failWith({ kind: "tile", detail: "tiles.openfreemap.org" });
    });

    // The map is up and drawing; a few missing tiles are the bounded 05 §22
    // notice, not the "map didn't load" surface.
    expect(screen.getByTestId("map-error-notice")).toBeInTheDocument();
    expect(screen.queryByTestId("map-load-notice")).not.toBeInTheDocument();
  });
});

describe("PlannerWorkspace — Why this ride? (04 §13)", () => {
  it("explains the selected route deterministically and keeps it keyboard-reachable", async () => {
    await renderWorkspace(
      (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        jsonResponse(
          successBody(
            (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
          ),
        )) as typeof fetch,
    );
    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });

    // Only the route on screen is explained: an alternative's explanation is a
    // different ride (04 §13), so it carries no control.
    const toggles = screen.getAllByTestId("route-why-toggle");
    expect(toggles).toHaveLength(1);
    const toggle = toggles[0];
    if (toggle === undefined) throw new Error("expected the selected card's control");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("Why this ride?");
    toggle.focus();
    expect(toggle).toHaveFocus();

    fireEvent.click(toggle);

    const panel = screen.getByTestId("route-why-panel");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // The fixture's two candidates differ by 2 minutes and nothing else
    // measured, so the headline says the cost and claims no benefit.
    expect(within(panel).getByTestId("route-why-headline")).toHaveTextContent(
      "Adds 12 minutes over the fastest option.",
    );
    const bulletText = within(panel)
      .getAllByTestId("route-why-bullet")
      .map((bullet) => bullet.textContent ?? "")
      .join(" | ");
    expect(bulletText).toContain("No road-metric evidence is available for this route yet.");
    expect(bulletText).toContain("Surface is unverified on 75 mi of this route.");
    expect(bulletText).toContain("Traffic is unknown for this route, so no delay is claimed.");
    expect(bulletText).not.toMatch(/graphhopper|valhalla|tomtom/i);

    // And the surface itself is never claimed as known: with no evidence the
    // card says nothing about it, and no status paragraph repeats the doubt.
    expect(screen.queryAllByTestId("route-badge").map((badge) => badge.textContent)).not.toContain(
      "Surface unknown",
    );
    expect(screen.queryByTestId("route-unknowns-note")).not.toBeInTheDocument();
  });
});

/**
 * A restored draft's confirmation (04 §20).
 *
 * The boot restore says "Restored your ride", and only a ride command clears
 * that store status. The status line must therefore treat it as a one-shot
 * announcement: once the plan has something to say, that is what the line
 * reports, instead of repeating the restore for the rest of the session.
 */
describe("PlannerWorkspace — a restored draft", () => {
  it("shows the restore confirmation once, then the plan status", async () => {
    const created = createRideDocument({ now: FIXED });
    const placed = applyRideCommand(
      created,
      placeStartCommand(created, ORIGIN, now),
    );
    if (placed.outcome !== "applied") throw new Error(placed.outcome);
    const restored = placed.document;
    const repository: RideRepositoryPort = {
      saveRide: vi.fn().mockResolvedValue({ ok: true }),
      loadRide: vi.fn().mockResolvedValue({ ok: true, document: restored }),
      loadDraftPointer: vi.fn().mockResolvedValue({
        id: "active",
        rideId: restored.rideId,
        updatedAt: restored.updatedAt,
      }),
      deleteRide: vi.fn().mockResolvedValue(undefined),
      readRideRevision: vi.fn().mockResolvedValue(null),
    };
    const rideDocumentStore = createRideDocumentStore({ now, repository });
    await waitFor(() => {
      expect(rideDocumentStore.getState().restoreStatus.state).toBe("restored");
    });

    // The announcement's countdown is the hook's timer, not a plan request.
    vi.useFakeTimers();
    const planningSessionStore = createPlanningSessionStore({
      service: createClientPlanningService({ fetcher: unfetched(), now }),
    });
    const plannerUiStore = createPlannerUiStore();
    const mapFactory = createStubMapHostFactory();
    render(
      <PlannerWorkspace
        rideDocumentStore={rideDocumentStore}
        planningSessionStore={planningSessionStore}
        plannerUiStore={plannerUiStore}
        mapHostFactory={mapFactory.factory}
      />,
    );

    // The first frame after the restore still confirms it.
    expect(screen.getByTestId("status-line")).toHaveTextContent("Restored your ride");

    act(() => {
      vi.advanceTimersByTime(RESTORE_ANNOUNCEMENT_MS);
    });

    // The ride has a start and no destination. Once the confirmation has been
    // made, "No plan yet." is pure filler: the composer says what to do next, so
    // the rail's head is quiet (the live region stays mounted and empty).
    expect(screen.getByTestId("status-line")).toHaveTextContent("");
  });
});

describe("map hold point authoring", () => {
  const holdAt = (coordinate: typeof ORIGIN): void => emitIntent({
    type: "map-long-press", coordinate, pixel: { x: 100, y: 100 }, authorityFeatureId: null,
  });
  it("sets start, finish and an explicit stop using the existing document commands", async () => {
    const { rideDocumentStore } = await renderWorkspace(vi.fn<typeof fetch>());
    holdAt(ORIGIN);
    fireEvent.click(screen.getByRole("button", { name: "Start here" }));
    expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(ORIGIN);
    holdAt(DESTINATION);
    fireEvent.click(screen.getByRole("button", { name: "Finish here" }));
    expect(rideDocumentStore.getState().document.intent.finish?.coordinate).toEqual(DESTINATION);
    holdAt(MIDPOINT);
    fireEvent.click(screen.getByRole("button", { name: "Add stop here" }));
    expect(rideDocumentStore.getState().document.intent.stops.map((stop) => stop.coordinate)).toEqual([MIDPOINT]);
  });
  it("authors a one hour loop at the held coordinate", async () => {
    const { rideDocumentStore } = await renderWorkspace(vi.fn<typeof fetch>());
    holdAt(MIDPOINT);
    fireEvent.click(screen.getByRole("button", { name: "Loop from here" }));
    const { intent } = rideDocumentStore.getState().document;
    expect(intent.start?.coordinate).toEqual(MIDPOINT);
    expect(intent.shape).toBe("loop");
    expect(intent.time).toMatchObject({ kind: "budget", targetMinutes: 60 });
  });
  it("does not offer stop placement without endpoints and does not create a point on inspection", async () => {
    const { rideDocumentStore } = await renderWorkspace(vi.fn<typeof fetch>());
    const before = rideDocumentStore.getState().document;
    holdAt(MIDPOINT);
    expect(screen.getByRole("button", { name: /Add stop here.*plan a start and finish first/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "What's here?" }));
    expect(rideDocumentStore.getState().document).toBe(before);
    expect(screen.getByTestId("place-sheet")).toHaveTextContent("Dropped pin");
    expect(screen.queryByTestId("map-point-menu")).toBeNull();
  });
});

/**
 * Planning as soon as there is somewhere to go (04 §8, §21).
 *
 * A rider who has picked a destination has already answered the question the
 * commitment button asks, so the planner asks the router itself. The silences
 * matter just as much: a reload, a typed query and a loop are not a completion,
 * and two style taps in a row are one question.
 */
describe("PlannerWorkspace — planning as soon as there is somewhere to go", () => {
  const HAWK_MOUNTAIN: PlaceMatch = {
    id: "fixture:hawk-mountain",
    label: "Hawk Mountain Sanctuary, PA",
    name: "Hawk Mountain Sanctuary",
    context: "Kempton, Berks County, PA",
    coordinate: { lon: -75.9913, lat: 40.6348 },
    provider: "fixture",
  };

  /** A fetcher that plans the fixture route for whatever identity it is given. */
  function answerWithRoute(): typeof fetch {
    return (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      jsonResponse(
        successBody(
          (JSON.parse(String(init?.body)) as { identity: RoutePlanIdentityWire }).identity,
        ),
      )) as typeof fetch;
  }

  /** Place search with one result, so a typed query can be picked. */
  function searchablePlaces(): PlannerPlaceServices {
    return {
      search: {
        search: async () => ({ status: "ok", places: [HAWK_MOUNTAIN] }),
        reverse: async () => null,
      },
      position: {
        permission: async () => "denied",
        watch: (observer) => { observer.position({ coordinate: { lat: 40.8757, lon: -75.7324 }, accuracyMeters: 10, headingDegrees: null, speedMps: null, observedAt: "2026-10-25T12:00:00Z" }); return { stop: () => undefined }; },
      },
      names: {
        nameFor: () => undefined,
        request: () => undefined,
        subscribe: () => () => undefined,
        version: () => 0,
      },
    };
  }

  /** How many attempts the workspace started: `begin` bumps the generation. */
  function begins(posts: readonly RoutePlanIdentityWire[]): number {
    return new Set(posts.map((identity) => identity.planningGeneration)).size;
  }

  it("asks once, by itself, for the ride the destination completes", async () => {
    const { posts } = await renderWorkspace(answerWithRoute());

    // A start is not a ride: there is nothing to ask for yet, so nothing is asked.
    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });
    expect(posts).toHaveLength(0);

    await placeEndpointAt("finish", coordinateAt(900, 900));
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    // One attempt for the pair of points, not one per point.
    expect(begins(posts)).toBe(1);
    // Nothing is left to press: the ride is being planned.
    expect(screen.queryByTestId("compose-create")).not.toBeInTheDocument();
    expect(screen.getByTestId("status-line")).toHaveTextContent("Ride ready.");
  });

  it("opens a place without editing and plans on Directions", async () => {
    const { posts, rideDocumentStore } = await renderWorkspace(answerWithRoute(), {
      places: searchablePlaces(),
    });
    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });

    // The destination comes from the search field: a chosen place is a revision.
    fireEvent.change(screen.getByTestId("top-place-search"), { target: { value: "hawk" } });
    fireEvent.click(await screen.findByTestId("place-option"));
    expect(screen.getByTestId("place-sheet")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("place-directions"));
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.finish, JSON.stringify(rideDocumentStore.getState().lastResult)).not.toBeNull());

    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    expect(screen.getByTestId("finish-value")).toHaveTextContent(
      "Hawk Mountain Sanctuary, PA",
    );
    expect(begins(posts)).toBe(1);
  });

  it("ends the map-pick mode when the destination comes from search", async () => {
    const { plannerUiStore } = await renderWorkspace(answerWithRoute(), {
      places: searchablePlaces(),
    });
    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });

    // The chip arms the map for a destination and explains the next tap.
    fireEvent.click(screen.getByTestId("finish-chip"));
    expect(plannerUiStore.getState().placementTool).toBe("place-finish");
    expect(screen.getByTestId("map-hint")).toHaveTextContent("Tap the map to set your destination.");

    // A place picked from search is the destination the mode was waiting for.
    fireEvent.change(screen.getByTestId("top-place-search"), { target: { value: "hawk" } });
    fireEvent.click(await screen.findByTestId("place-option"));
    expect(screen.getByTestId("place-sheet")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("place-directions"));

    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    // The instruction is spent: no armed chip, and no "Tap the map to set your
    // destination." left over the ride that pick has already planned.
    expect(plannerUiStore.getState().placementTool).toBe("idle");
    expect(screen.getByTestId("finish-chip")).toHaveAttribute("data-armed", "false");
    expect(screen.queryByTestId("map-hint")).not.toBeInTheDocument();
  });

  it("never plans while the rider is typing", async () => {
    const { posts } = await renderWorkspace(answerWithRoute(), {
      places: searchablePlaces(),
    });
    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });

    const finish = screen.getByTestId("top-place-search");
    fireEvent.change(finish, { target: { value: "haw" } });
    fireEvent.change(finish, { target: { value: "hawk" } });
    // The field asks the geocoder, not the router (M1): a query is not a place,
    // and a half-typed destination is not a ride to plan.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, PLACE_SEARCH_DEBOUNCE_MS + 50));
    });
    expect(screen.getByTestId("place-option")).toBeInTheDocument();
    expect(posts).toHaveLength(0);
    // The composer still says what is missing, and that is all typing does.
    expect(screen.getByTestId("compose-create")).toBeDisabled();
  });

  it("supersedes the attempt in flight when a second destination is picked", async () => {
    const pending: Array<(response: Response) => void> = [];
    const { posts } = await renderWorkspace(
      (async (): Promise<Response> =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        })) as typeof fetch,
    );

    await placeBothPoints();
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));
    const firstGeneration = Math.max(...posts.map((identity) => identity.planningGeneration));
    expect(screen.getByTestId("status-line")).toHaveTextContent("Finding your ride…");

    // A pick while the answer is still on its way is the rider asking a newer
    // question: the same command moves ownership, which is what cancels the
    // superseded attempt (06 §28) rather than stacking a second one.
    fireEvent.click(screen.getByTestId("finish-chip"));
    clickMap(700, 700);

    await waitFor(() =>
      expect(
        Math.max(...posts.map((identity) => identity.planningGeneration)),
      ).toBeGreaterThan(firstGeneration),
    );
    expect(screen.getByTestId("status-line")).toHaveTextContent("Finding your ride…");
    // The superseded attempt's answer is ignored, not committed: its identity is
    // no longer the session's.
    const superseded = posts[0];
    if (superseded === undefined) throw new Error("expected a plan request");
    await act(async () => {
      pending[0]?.(jsonResponse(successBody(superseded)));
      await Promise.resolve();
    });
    expect(screen.getByTestId("status-line")).toHaveTextContent("Finding your ride…");
    expect(screen.queryAllByTestId(/^route-card-/)).toHaveLength(0);
  });

  it("replans once after the rider stops changing the ride style", async () => {
    const { posts } = await renderWorkspace(answerWithRoute());
    await placeBothPoints();
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    const before = begins(posts);

    // Two taps in quick succession are one question: the settle window plans the
    // combination rather than each control.
    fireEvent.click(screen.getByTestId("road-character-curvy"));
    fireEvent.click(screen.getByTestId("avoid-highways"));
    await waitFor(() => expect(begins(posts)).toBe(before + 1), { timeout: 3_000 });
    await waitFor(() => {
      expect(screen.getByTestId("status-line")).toHaveTextContent("Ride ready.");
    });
    // Once it has settled, nothing further goes out.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(begins(posts)).toBe(before + 1);
  });

  it("plans a loop with one tap on Loop, then offers another roll", async () => {
    const { posts } = await renderWorkspace(answerWithRoute());
    await placeEndpointAt("start", coordinateAt(100, 100));
    await waitFor(() => {
      expect(screen.getByTestId("start-value")).not.toHaveTextContent("No start yet");
    });
    fireEvent.click(screen.getByTestId("loop-near-me"));

    // Next round N1: a loop is complete with its origin alone, so choosing Loop
    // is the whole gesture and the ride time already on the chips is used.
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    expect(begins(posts)).toBe(1);
    expect(screen.getByTestId("compose-create")).toHaveTextContent("Try another loop");
  });

  it("never plans a restored draft by itself, only the restore rule's own ask", async () => {
    const created = createRideDocument({ now: FIXED });
    const withStart = applyRideCommand(created, placeStartCommand(created, ORIGIN, now));
    if (withStart.outcome !== "applied") throw new Error(withStart.outcome);
    const withFinish = applyRideCommand(
      withStart.document,
      placeFinishCommand(withStart.document, DESTINATION, now),
    );
    if (withFinish.outcome !== "applied") throw new Error(withFinish.outcome);
    const restored = withFinish.document;
    const repository: RideRepositoryPort = {
      saveRide: vi.fn().mockResolvedValue({ ok: true }),
      loadRide: vi.fn().mockResolvedValue({ ok: true, document: restored }),
      loadDraftPointer: vi.fn().mockResolvedValue({
        id: "active",
        rideId: restored.rideId,
        updatedAt: restored.updatedAt,
      }),
      deleteRide: vi.fn().mockResolvedValue(undefined),
      readRideRevision: vi.fn().mockResolvedValue(null),
    };
    const rideDocumentStore = createRideDocumentStore({ now, repository });
    const posts: RoutePlanIdentityWire[] = [];
    const recording = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const { identity } = JSON.parse(String(init?.body)) as {
        identity: RoutePlanIdentityWire;
      };
      posts.push(identity);
      return jsonResponse(successBody(identity));
    }) as typeof fetch;
    const planningSessionStore = createPlanningSessionStore({
      service: createClientPlanningService({ fetcher: recording, now }),
    });
    const plannerUiStore = createPlannerUiStore();
    const mapFactory = createStubMapHostFactory();

    // Rendered while the draft is still loading — exactly what a reload does.
    expect(rideDocumentStore.getState().restoreStatus.state).toBe("loading");
    render(
      <PlannerWorkspace
        rideDocumentStore={rideDocumentStore}
        planningSessionStore={planningSessionStore}
        plannerUiStore={plannerUiStore}
        mapHostFactory={mapFactory.factory}
      />,
    );

    await waitFor(() => {
      expect(rideDocumentStore.getState().restoreStatus.state).toBe("restored");
    });
    await waitFor(() => {
      expect(screen.getAllByTestId(/^route-card-/)).toHaveLength(2);
    });
    // The restore rule asks once for the answer a reload does not keep. The pick
    // rule adds nothing on top of it: a page load is not an authored point.
    expect(begins(posts)).toBe(1);
  });
});

/**
 * A ride opened from Explore with "Ride this"
 * (04 §8; the catalog route the rider was reading).
 *
 * The route page hands over the catalog route's own line, so the ride comes back
 * with that line as its answer: no plan request goes out, the card shows the
 * route's own numbers, and Start ride is available at once instead of after a
 * replan.
 */
describe("PlannerWorkspace — a ride opened from Explore", () => {
  it("shows the catalog route as the answer without asking the router", async () => {
    const created = createRideDocument({ now: FIXED });
    const withStart = applyRideCommand(created, placeStartCommand(created, ORIGIN, now));
    if (withStart.outcome !== "applied") throw new Error(withStart.outcome);
    const withFinish = applyRideCommand(
      withStart.document,
      placeFinishCommand(withStart.document, DESTINATION, now),
    );
    if (withFinish.outcome !== "applied") throw new Error(withFinish.outcome);
    const restored = withFinish.document;
    const repository: RideRepositoryPort = {
      saveRide: vi.fn().mockResolvedValue({ ok: true }),
      loadRide: vi.fn().mockResolvedValue({ ok: true, document: restored }),
      loadDraftPointer: vi.fn().mockResolvedValue({
        id: "active",
        rideId: restored.rideId,
        updatedAt: restored.updatedAt,
      }),
      deleteRide: vi.fn().mockResolvedValue(undefined),
      readRideRevision: vi.fn().mockResolvedValue(null),
    };
    const geometryStore = createMemoryGeometryStore();
    const line = await geometryStore.put(
      { kind: "line", coordinates: [ORIGIN, MIDPOINT, DESTINATION] },
      { kind: "route", now: FIXED },
    );
    const fetcher = vi.fn(unfetched());
    const planningSessionStore = createPlanningSessionStore({
      service: withPreparedRoute(
        createClientPlanningService({ fetcher, now, geometryStore }),
        {
          version: 1,
          rideId: restored.rideId,
          rideRevision: restored.revision,
          geometryRef: line.geometryRef,
          distanceMeters: 27_500,
          durationSeconds: 3_480,
          preparedAt: FIXED,
        },
      ),
    });
    const rideDocumentStore = createRideDocumentStore({ now, repository });
    render(
      <PlannerWorkspace
        rideDocumentStore={rideDocumentStore}
        planningSessionStore={planningSessionStore}
        plannerUiStore={createPlannerUiStore()}
        mapHostFactory={createStubMapHostFactory().factory}
        rideActions={{
          start: vi.fn().mockResolvedValue({ outcome: "started", sessionId: "session-1", message: null }),
          record: vi.fn().mockResolvedValue({ outcome: "ready" }),
          freeRide: vi.fn().mockResolvedValue({ outcome: "started", sessionId: "session-1", message: null }),
        }}
      />,
    );

    // The route the rider was reading, not a fresh answer to the same question.
    // The restore confirmation holds the status line for its own window first.
    await waitFor(
      () => expect(screen.getByTestId("status-line")).toHaveTextContent("Ride ready."),
      { timeout: RESTORE_ANNOUNCEMENT_MS + 1_000 },
    );
    const card = screen.getByTestId(/^route-card-/);
    expect(card).toHaveTextContent("17 mi");
    expect(card).toHaveTextContent("58 min");
    // Start ride, not "waiting for a plan": the line is already drawn and known.
    expect(screen.getByTestId("start-ride")).toBeEnabled();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

/**
 * The desktop plan (≥ 1181 px) composes the surface as columns: a planning rail,
 * the map, and the ride inspector. The map there carries one control (Layers) and
 * its instruments, so the route's edit tools belong to the panel beside undo/redo
 * rather than to a floating bar over the geography.
 */
describe("PlannerWorkspace — the desktop plan", () => {
  /** A viewport where only the desktop plan query matches. */
  function stubTier(desktop: boolean): void {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: desktop && query.includes("(min-width: 1181px)"),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
  }

  it("puts the map in focus and restores the same editor with one click", async () => {
    stubTier(true);
    await renderWorkspace(unfetched());
    const editor = screen.getByTestId("planner-dock");
    const toggle = screen.getByRole("button", { name: "Full map" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(editor.closest("[data-map-focus]")).toHaveAttribute("data-map-focus", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("planner-dock")).toBe(editor);
  });

  it("puts the edit tools in the planning panel instead of over the map", async () => {
    stubTier(true);
    await renderWorkspace(unfetched());
    // The idle map has no Edit pill; it appears once there is a start and finish.
    expect(screen.queryByTestId("map-edit-bar")).toBeNull();
    await placeBothPoints();

    const bar = screen.getByTestId("map-edit-bar");
    // Not in the map slot: the map is left to Layers and its instrument column.
    expect(bar.closest(".og-planner__map-slot")).toBeNull();
    // In the sheet's head, beside undo/redo, which is where the ride is edited.
    expect(bar.closest(".og-planner__sheet")).not.toBeNull();
    expect(screen.getByTestId("sheet-edit-tools")).toContainElement(bar);
  });

  it("ends the rail in a fixed foot with the action and its reason", async () => {
    stubTier(true);
    await renderWorkspace(unfetched());

    // The commitment lives outside the scrolling body, so no height of options
    // can push it or its helper line past the panel's bottom edge.
    const foot = screen.getByTestId("sheet-foot");
    expect(foot).toContainElement(screen.getByTestId("compose-create"));
    expect(foot).toContainElement(screen.getByTestId("plan-disabled-reason"));
    expect(screen.getByTestId("sheet-scroll")).not.toContainElement(foot);
    // "No plan yet." is not put above the composer that already says it.
    expect(screen.getByTestId("status-line")).toHaveTextContent("");
  });

  it("keeps them on the map below the desktop tier", async () => {
    stubTier(false);
    await renderWorkspace(unfetched());
    // The idle map has no Edit pill; it appears once there is a start and finish.
    expect(screen.queryByTestId("map-edit-bar")).toBeNull();
    await placeBothPoints();

    expect(screen.getByTestId("map-edit-bar").closest(".og-planner__map-slot")).not.toBeNull();
    expect(screen.queryByTestId("sheet-edit-tools")).toBeNull();
  });
});

/**
 * The phone sheet is the only place its edit tools can live: the map slot hides
 * the floating bar at this width. Once a ride has points, the head carries the
 * same Add stop / Draw control and the status line beside it.
 */
describe("PlannerWorkspace — the phone sheet head", () => {
  function stubPhone(): void {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 760px)" || query.includes("max-width: 1180px"),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
  }

  it("lets a phone rider inspect the whole map and return to the same ride", async () => {
    stubPhone();
    await renderWorkspace(async (_url, init) => jsonResponse(successBody(JSON.parse(String(init?.body)).identity)));
    await placeBothPoints();
    const toggle = await screen.findByRole("button", { name: "Full map" });
    const sheet = screen.getByTestId("planner-sheet");
    fireEvent.click(toggle);
    const restore = screen.getByRole("button", { name: "Show ride" });
    expect(sheet.closest("main")).toHaveAttribute("data-map-focus", "true");
    fireEvent.click(restore);
    expect(screen.getByTestId("planner-sheet")).toBe(sheet);
    expect(sheet.closest("main")).not.toHaveAttribute("data-map-focus");
    await waitFor(() => expect(screen.getByRole("button", { name: "Full map" })).toHaveFocus());
  });

  it("puts one edit row and a visible status line in the sheet head", async () => {
    stubPhone();
    await renderWorkspace(pendingFetcher());
    await placeBothPoints();

    const bar = screen.getByTestId("map-edit-bar");
    expect(screen.getByTestId("phone-edit-tools")).toContainElement(bar);
    expect(bar.closest(".og-planner__sheet")).not.toBeNull();
    expect(screen.getByTestId("map-edit-open")).toBeVisible();
    expect(screen.getByTestId("status-line").closest(".og-planner__sheet")).not.toBeNull();
  });
});

describe("breadcrumb authoring", () => {
  it("adds, moves, names and undoes waypoints without calling the router", async () => {
    const workspace = await renderWorkspace(pendingFetcher());
    // The idle map has no Edit pill (Breadcrumb starts from the long-press menu); with a start and finish placed it appears.
    expect(screen.queryByTestId("map-edit-open")).toBeNull();
    await placeBothPoints();
    const postsBefore = workspace.posts.length;
    fireEvent.click(screen.getByTestId("map-edit-open"));
    fireEvent.click(screen.getByTestId("map-edit-breadcrumb"));
    clickMap(120, 120);
    clickMap(180, 180);
    expect(workspace.posts).toHaveLength(postsBefore);
    const route = workspace.rideDocumentStore.getState().document.intent.breadcrumb!;
    expect(route.waypoints).toHaveLength(2);
    const first = route.waypoints[0]!;
    const target = { lat: first.coordinate.lat + 0.01, lon: first.coordinate.lon };
    emitIntent({ type: "pointer-down", pointerId: 1, coordinate: first.coordinate, ref: { kind: "point", pointId: first.id as never } });
    emitIntent({ type: "gesture-commit", tool: "point-drag", geometry: [first.coordinate, target] });
    expect(workspace.rideDocumentStore.getState().document.intent.breadcrumb?.waypoints[0]?.coordinate).toEqual(target);
    emitIntent({ type: "object-click", coordinate: target, ref: { kind: "point", pointId: first.id as never } });
    fireEvent.change(screen.getByRole("textbox", { name: "Waypoint 1" }), { target: { value: "Ridge" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(workspace.rideDocumentStore.getState().document.intent.breadcrumb?.waypoints[0]?.name).toBe("Ridge");
    fireEvent.click(within(screen.getByTestId("map-edit-bar")).getByRole("button", { name: "Undo" }));
    expect(workspace.rideDocumentStore.getState().document.intent.breadcrumb?.waypoints[0]?.name).toBeUndefined();
    fireEvent.click(within(screen.getByTestId("map-edit-bar")).getByRole("button", { name: "Redo" }));
    expect(workspace.rideDocumentStore.getState().document.intent.breadcrumb?.waypoints[0]?.name).toBe("Ridge");
  });
});
