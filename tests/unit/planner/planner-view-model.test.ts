/**
 * `buildPlannerViewModel` (04-PLANNER-AND-WORKSPACE-UX §8–§11, §21, §29).
 *
 * The view model is the rider-facing half of the session: it turns phases and
 * bundle data into the copy and card fields the workspace renders, and it
 * fabricates nothing — an unknown duration stays "Unknown", a missing role
 * stays an alternative, and a disabled plan button always says why.
 */

import { describe, expect, it } from "vitest";

import {
  buildPlannerViewModel,
  fastestReference,
  itineraryRefFor,
  legLabel,
  mapRefForItineraryRef,
  placeFieldLines,
  type PlannerViewModelInput,
  type RowLegVm,
  visiblePlanningSession,
} from "@/application/planner/planner-view-model";
import { haversine } from "@/domain/geometry/analysis";
import {
  emptyPlanningSession,
  emptyRouteRoles,
  type PlanningError,
  type PlanningPhase,
  type PlanningSessionSnapshot,
} from "@/application/planner/planning-session";
import { defaultRideIntent } from "@/domain/ride/create";
import {
  asGeometryRef,
  newRideId,
  type PointId,
  type RideId,
  type StopId,
} from "@/domain/ride/ids";
import {
  SCHEMA_VERSION,
  type Coordinate,
  type RideDocument,
  type RideIntent,
  type RidePoint,
  type ShapingPoint,
  type StopPoint,
} from "@/domain/ride/types";
import { asRouteCandidateId, type RouteCandidateId } from "@/domain/route/ids";
import type {
  RouteBundle,
  RouteCandidate,
  RouteRoles,
} from "@/domain/route/types";
import { knownEvidence } from "@/domain/evidence/types";

const FIXED = "2026-09-17T00:00:00.000Z";
const RIDE_ID: RideId = newRideId();

const ORIGIN: Coordinate = { lon: -75.2, lat: 39.95 };
const DESTINATION: Coordinate = { lon: -74.8, lat: 40.2 };

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("the test expected a defined value");
  return value;
}

function endpoint(
  id: string,
  kind: "start" | "finish",
  coordinate: Coordinate,
): RidePoint {
  return {
    id: id as PointId,
    kind,
    coordinate,
    provenance: { type: "map", selectedAt: FIXED },
  };
}

function documentWith(overrides: Partial<RideIntent> = {}): RideDocument {
  const intent: RideIntent = { ...defaultRideIntent(), ...overrides };
  return {
    schemaVersion: SCHEMA_VERSION,
    rideId: RIDE_ID,
    revision: 4,
    createdAt: FIXED,
    updatedAt: FIXED,
    title: null,
    provenance: { type: "new" },
    intent,
    history: { entries: [], cursor: -1, baseIntent: intent, appliedProposalIds: [] },
  };
}

const READY_DOCUMENT = documentWith({
  start: endpoint("pt_start", "start", ORIGIN),
  finish: endpoint("pt_finish", "finish", DESTINATION),
});

function unscoredComponents(): RouteCandidate["score"]["components"] {
  const component = (key: string): RouteCandidate["score"]["components"]["curvature"] => ({
    input: null,
    weight: 0,
    contribution: 0,
    explanationKey: `unscored.${key}`,
    evidenceStatus: "unknown",
  });
  return {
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
  };
}

function candidate(
  id: string,
  overrides: Partial<RouteCandidate> = {},
): RouteCandidate {
  return {
    id: asRouteCandidateId(id),
    provider: { providerId: "graphhopper", profile: "motorcycle_fastest" },
    geometryRef: asGeometryRef(`geo_${id}`),
    distanceMeters: 125_529,
    durationSeconds: 6_480,
    eligibility: { eligible: true, failures: [] },
    evidence: {},
    score: { policyVersion: "VNEXT_STUB_0", total: 0, components: unscoredComponents() },
    warnings: [],
    fingerprint: `fp_${id}`,
    ...overrides,
  };
}

const BEST_ID: RouteCandidateId = asRouteCandidateId("route_best");
const FAST_ID: RouteCandidateId = asRouteCandidateId("route_fast");

const BEST = candidate(BEST_ID);
const FAST = candidate(FAST_ID, {
  distanceMeters: 131_966,
  durationSeconds: 5_760,
});

function bundle(
  candidates: readonly RouteCandidate[],
  selectedRouteId: RouteCandidateId,
  roles: Partial<RouteRoles> = {},
): RouteBundle {
  return {
    rideId: RIDE_ID,
    rideRevision: 4,
    planningGeneration: 1,
    policyVersion: "VNEXT_STUB_0",
    graphVersion: "unknown",
    evidenceVersion: "unknown",
    candidates,
    selectedRouteId,
    selectionSource: "automatic",
    roles: { ...emptyRouteRoles(), ...roles },
    createdAt: FIXED,
  };
}

function session(
  phase: PlanningPhase,
  overrides: Partial<PlanningSessionSnapshot> = {},
): PlanningSessionSnapshot {
  // The document fixture is at revision 4 and every bundle in this suite answers
  // revision 4, so the identity is coherent unless a test changes it.
  return {
    ...emptyPlanningSession(RIDE_ID),
    identity: { rideId: RIDE_ID, rideRevision: 4, planningGeneration: 1 },
    phase,
    ...overrides,
  };
}

function input(overrides: Partial<PlannerViewModelInput> = {}): PlannerViewModelInput {
  return { document: READY_DOCUMENT, session: session("idle"), ...overrides };
}

describe("placeFieldLines — what a place field shows", () => {
  it("names a place and drops its coordinate line", () => {
    expect(placeFieldLines("Hawk Mountain Sanctuary, Albany, PA", "40.6288, -75.9772")).toEqual({
      label: "Hawk Mountain Sanctuary, Albany, PA",
      coordinate: null,
    });
    expect(placeFieldLines("Home", "39.9500, -75.2000")).toEqual({
      label: "Home",
      coordinate: null,
    });
  });

  it("keeps the coordinate as the second line of a dropped pin", () => {
    expect(placeFieldLines("Dropped pin", "40.6288, -75.9772")).toEqual({
      label: "Dropped pin",
      coordinate: "40.6288, -75.9772",
    });
    // Nothing to show as a second line when there is no coordinate.
    expect(placeFieldLines("Dropped pin", null)).toEqual({
      label: "Dropped pin",
      coordinate: null,
    });
  });
});

describe("buildPlannerViewModel — plan commitment and disabled reasons", () => {
  it("asks for a start when none is authored", () => {
    const vm = buildPlannerViewModel(
      input({ document: documentWith(), session: session("idle") }),
    );

    expect(vm.canPlan).toBe(false);
    expect(vm.disabledReason).toBe("Search for a start, or press and hold the map.");
    expect(vm.startLabel).toBe("No start yet");
    expect(vm.finishLabel).toBe("No destination yet");
    // The status line reports the plan's state; the disabled reason is the
    // single instruction, so the two never say the same thing (OGV-D-214).
    expect(vm.statusMessage).toBe("No plan yet.");
    expect(vm.routeCards).toEqual([]);
    expect(vm.errorMessage).toBeNull();
  });

  it("asks for a destination once a start exists", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({ start: endpoint("pt_start", "start", ORIGIN) }),
      }),
    );

    expect(vm.canPlan).toBe(false);
    expect(vm.disabledReason).toBe("Search for a destination, or press and hold the map.");
    expect(vm.finishLabel).toBe("No destination yet");
  });

  it("enables planning once both endpoints exist", () => {
    const vm = buildPlannerViewModel(input());

    expect(vm.canPlan).toBe(true);
    expect(vm.disabledReason).toBeNull();
    expect(vm.startLabel).toBe("Dropped pin");
    expect(vm.startCoordinateLabel).toBe("39.9500, -75.2000");
    expect(vm.finishLabel).toBe("Dropped pin");
    expect(vm.finishCoordinateLabel).toBe("40.2000, -74.8000");
  });

  it("names the rider's own location by its town, not the nearest business", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({
          start: { ...endpoint("pt_start", "start", ORIGIN), provenance: { type: "gps", accuracyMeters: 8, observedAt: "2026-12-12T12:00:00.000Z" } },
          finish: endpoint("pt_finish", "finish", DESTINATION),
        }),
        placeNameFor: () => "Centre Area Transit Authority, State College, PA",
      }),
    );

    expect(vm.startLabel).toBe("State College, PA");
    // A pin the rider dropped keeps the place the lookup found there.
    expect(vm.finishLabel).toBe("Centre Area Transit Authority, State College, PA");
  });

  it("keeps a foreign town, whose region is a state and a country", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({
          start: { ...endpoint("pt_start", "start", ORIGIN), provenance: { type: "gps", accuracyMeters: 8, observedAt: "2026-12-12T12:00:00.000Z" } },
          finish: endpoint("pt_finish", "finish", DESTINATION),
        }),
        placeNameFor: () => "Garmisch-Partenkirchen, Bavaria, Germany",
      }),
    );

    expect(vm.startLabel).toBe("Garmisch-Partenkirchen, Bavaria, Germany");
  });

  it("names a placed point the rider named, and never invents one", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({
          start: { ...endpoint("pt_start", "start", ORIGIN), label: "Home" },
          finish: endpoint("pt_finish", "finish", DESTINATION),
        }),
      }),
    );

    // The rider's own name wins; a pin without one is a dropped pin, and the
    // coordinate stays available as the secondary value either way.
    expect(vm.startLabel).toBe("Home");
    expect(vm.startCoordinateLabel).toBe("39.9500, -75.2000");
    expect(vm.finishLabel).toBe("Dropped pin");
    expect(vm.finishCoordinateLabel).toBe("40.2000, -74.8000");
  });

  it("does not require a destination on a loop ride", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({
          shape: "loop",
          start: endpoint("pt_start", "start", ORIGIN),
        }),
        session: session("idle"),
      }),
    );

    expect(vm.canPlan).toBe(true);
  });

  it("refuses a second commit while an attempt is in flight", () => {
    const vm = buildPlannerViewModel(input({ session: session("validating") }));

    expect(vm.canPlan).toBe(false);
    expect(vm.disabledReason).toBe("Your ride is on its way — one moment.");
    expect(vm.statusMessage).toBe("Finding your ride…");
  });

  it("says it is finding when the ride has no previous answer", () => {
    const vm = buildPlannerViewModel(
      input({ session: session("routing-primary") }),
    );

    expect(vm.statusMessage).toBe("Finding your ride…");
  });

  it("says it is updating when the attempt answers a newer revision", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("routing-primary", {
          identity: { rideId: RIDE_ID, rideRevision: 5, planningGeneration: 2 },
          lastGoodBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
        }),
      }),
    );

    expect(vm.statusMessage).toBe("Updating ride…");
  });

  it("reports alternatives loading without making the route look unusable", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("alternatives-loading", {
          committedBundle: bundle([BEST, FAST], BEST_ID, { "best-ride": BEST_ID }),
          lastGoodBundle: bundle([BEST, FAST], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(vm.statusMessage).toBe("Finding other roads…");
  });
});

describe("buildPlannerViewModel — failure and cancellation copy", () => {
  const cases: readonly { error: PlanningError; expected: string }[] = [
    {
      error: { code: "no-route", message: "no provider produced a usable route", recoverable: false },
      // The owner review's copy: it says what failed and what to do next, and the
      // primary CTA reads "Plan again" beside it rather than as a success claim.
      expected: "No legal route to this destination — try another point.",
    },
    {
      error: {
        code: "provider-unavailable",
        message: "no provider answered the planning request",
        recoverable: true,
      },
      expected: "The routing service is unavailable right now.",
    },
    {
      error: {
        code: "constraint-conflict",
        message: "no candidate satisfied hard eligibility",
        recoverable: true,
      },
      expected: "Your constraints leave no eligible route.",
    },
  ];

  it.each(cases)("maps $error.code to rider copy", ({ error, expected }) => {
    const vm = buildPlannerViewModel(
      input({ session: session("failed", { error }) }),
    );

    expect(vm.errorMessage).toBe(expected);
    expect(vm.statusMessage).toMatch(/failed/i);
    expect(vm.canPlan).toBe(true);
  });

  it("keeps the previous-ride notice when the failure had one", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("failed", {
          error: { code: "no-route", message: "x", recoverable: false },
          lastGoodBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
        }),
      }),
    );

    expect(vm.statusMessage).toMatch(/previous ride/i);
  });

  it("cancelling is not a failure and never invents an error", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("cancelled", {
          lastGoodBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
        }),
      }),
    );

    expect(vm.errorMessage).toBeNull();
    expect(vm.statusMessage).toMatch(/cancelled/i);
    expect(vm.canPlan).toBe(true);
  });
});

describe("buildPlannerViewModel — route cards", () => {
  it("projects the final-approach warning onto the route choices notice", () => {
    const message = "Ends 0.6 mi before Mountain Park — the last stretch isn't open to motorcycles.";
    const route = { ...BEST, warnings: [{ id: "approach", code: "destination-final-approach", severity: "warning" as const, message }] };
    const vm = buildPlannerViewModel(input({ session: session("ready", {
      committedBundle: bundle([route], BEST_ID), selectedRouteId: BEST_ID,
    }) }));
    expect(vm.routeCards[0]!.notices).toEqual([message]);
  });

  it("states a basic route's label as a sentence and a badge", () => {
    const message = "Basic route — OpenGravel's curvy and gravel tuning covers the Mid-Atlantic only, New York to northern Virginia.";
    const route = { ...BEST, warnings: [{ id: "provider:basic-routing", code: "basic-routing", severity: "info" as const, message }] };
    const vm = buildPlannerViewModel(input({ session: session("ready", {
      committedBundle: bundle([route], BEST_ID), selectedRouteId: BEST_ID,
    }) }));
    expect(vm.routeCards[0]!.notices).toEqual([message]);
    expect(vm.routeCards[0]!.badges).toContain("Basic routing");
    // QA-04: a basic route carries no evidence, so the card can make no curve or
    // surface promise — and says the surface is unknown instead.
    expect(vm.routeCards[0]!.curviness).toBeUndefined();
    expect(vm.routeCards[0]!.surfaceStrip).toBeUndefined();
    expect(vm.routeCards[0]!.badges).not.toContain("Few curves");
    expect(vm.routeCards[0]!.truth?.[0]?.text).toBe("Surface unknown");
  });

  const ready = (): PlanningSessionSnapshot =>
    session("ready", {
      committedBundle: bundle([BEST, FAST], BEST_ID, {
        "best-ride": BEST_ID,
        fastest: FAST_ID,
      }),
      lastGoodBundle: bundle([BEST, FAST], BEST_ID, {
        "best-ride": BEST_ID,
        fastest: FAST_ID,
      }),
      selectedRouteId: BEST_ID,
    });

  it("renders role, duration, distance and the added time versus fastest", () => {
    const vm = buildPlannerViewModel(input({ session: ready() }));

    expect(vm.routeCards).toHaveLength(2);
    const best = required(vm.routeCards[0]);
    expect(best.routeId).toBe(BEST_ID);
    expect(best.roleLabel).toBe("Best Ride");
    expect(best.durationLabel).toBe("1 h 48 min");
    expect(best.distanceLabel).toBe("78 mi");
    expect(best.addedTimeLabel).toBe("+12 min vs Fastest");
    // The same delta as a number, so a comparison can order the options
    // without reading the sentence back.
    expect(best.addedMinutes).toBe(12);
    expect(best.isSelected).toBe(true);

    const fast = required(vm.routeCards[1]);
    expect(fast.roleLabel).toBe("Fastest");
    expect(fast.durationLabel).toBe("1 h 36 min");
    expect(fast.addedTimeLabel).toBeNull();
    expect(fast.addedMinutes).toBe(0);
    expect(fast.isSelected).toBe(false);
  });

  it("projects the measured quantities the phone's one-word choice reads", () => {
    const source = { id: "osm", label: "OpenStreetMap road tags", category: "osm" } as const;
    const measuredRoute = candidate("route_measured", {
      evidence: {
        curvature: {
          value: { curvyMeters: 16_000, totalMeters: 120_000, unit: 0.7 },
          status: "estimated",
          confidence: 0.7,
          provenance: [source],
        },
        surfaceMix: {
          value: {
            surface: "paved",
            pavedMeters: 95_000,
            inferredPavedMeters: 0,
            gravelMeters: 5_000,
            dirtMeters: 20_000,
            unknownMeters: 0,
            unit: 1,
            unpavedShare: 0.2,
          },
          status: "estimated",
          confidence: 0.8,
          provenance: [source],
        },
        busyRoads: { value: 0.12, status: "estimated", confidence: 0.7, provenance: [source] },
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([measuredRoute, FAST], measuredRoute.id, { "best-ride": measuredRoute.id }),
          selectedRouteId: measuredRoute.id,
        }),
      }),
    );

    // Miles to the tenth the card prints, and the share as measured — the phone
    // compares these, it does not re-derive them from labels.
    expect(required(vm.routeCards[0]).measurements).toEqual({
      curvyMi: 9.9,
      unpavedMi: 15.5,
      busyShare: 0.12,
    });
    // No evidence means no measurement, never a zero that would win a comparison.
    expect(required(vm.routeCards[1]).measurements).toEqual({
      curvyMi: null,
      unpavedMi: null,
      busyShare: null,
    });
  });

  it("marks the automatically selected, unroled candidate as the placeholder Best Ride", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([BEST, FAST], BEST_ID),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).roleLabel).toBe("Best Ride");
  });

  it("never relabels a rider's own pick as the placeholder recommendation", () => {
    const riderChoice = {
      ...bundle([BEST, FAST], FAST_ID),
      selectionSource: "rider" as const,
    };
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: riderChoice,
          selectedRouteId: FAST_ID,
          selectionSource: "rider",
        }),
      }),
    );

    const selected = vm.routeCards.find((card) => card.isSelected);
    expect(selected?.roleLabel).toBe("Alternative");
    expect(vm.routeCards.some((card) => card.roleLabel === "Best Ride")).toBe(false);
  });

  it("lets the bundle's own role win over the placeholder", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([BEST], BEST_ID, { fastest: BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).roleLabel).toBe("Fastest");
  });

  it("surfaces role labels without letting any provider name into card text", () => {
    // Rule E / VNX-007: the provider that computed a candidate is provenance,
    // never rider copy. The provider ids below are the two engines the ledger
    // names, and neither may appear anywhere in the projected card text.
    const otherEngine = candidate("route_other_engine", {
      provider: { providerId: "valhalla", profile: "motorcycle_scenic" },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([BEST, otherEngine], BEST_ID, {
            "best-ride": BEST_ID,
            fastest: otherEngine.id,
          }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    // Exactly the fields `RouteDecisionCard` renders into the button's text.
    const cardText = vm.routeCards
      .flatMap((card) => [
        card.roleLabel,
        card.durationLabel,
        card.distanceLabel,
        card.addedTimeLabel ?? "",
        ...card.badges,
      ])
      .join(" | ");

    expect(cardText).toContain("Best Ride");
    expect(cardText).toContain("Fastest");
    expect(cardText).not.toMatch(/graphhopper|valhalla/i);
    expect(JSON.stringify(vm)).not.toMatch(/graphhopper|valhalla/i);
  });

  it("says nothing about an unverified surface instead of claiming one", () => {
    const vm = buildPlannerViewModel(input({ session: ready() }));

    expect(required(vm.routeCards[0]).badges).toEqual([]);
  });

  it("names the surface plainly once evidence supports it", () => {
    const known = candidate(BEST_ID, {
      evidence: {
        surfaceMix: knownEvidence(
          "paved",
          { id: "osm", label: "OSM", category: "osm" },
          0.9,
        ),
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([known], BEST_ID),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).badges).toEqual(["Likely paved"]);
  });

  it("keeps unknown metrics unknown rather than printing zero", () => {
    const unknown = candidate(BEST_ID, {
      durationSeconds: Number.NaN,
      distanceMeters: Number.NaN,
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([unknown], BEST_ID),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    const card = required(vm.routeCards[0]);
    expect(card.durationLabel).toBe("Unknown");
    expect(card.distanceLabel).toBe("Unknown");
    expect(card.addedTimeLabel).toBeNull();
  });

  it("shows at most three choices and always keeps the selected one", () => {
    const ids = ["route_1", "route_2", "route_3", "route_4"].map((id) =>
      asRouteCandidateId(id),
    );
    const candidates = ids.map((id, index) =>
      candidate(id, {
        durationSeconds: 6_000 + index * 60,
        distanceMeters: 100_000 + index * 1_000,
      }),
    );
    const selected = required(ids[3]);
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle(candidates, selected),
          selectedRouteId: selected,
        }),
      }),
    );

    expect(vm.routeCards).toHaveLength(3);
    expect(vm.routeCards.some((card) => card.routeId === selected)).toBe(true);
    expect(vm.routeCards.filter((card) => card.isSelected)).toHaveLength(1);
  });

  it("does not drop a ride a screen is holding when another is chosen", () => {
    const ids = ["route_1", "route_2", "route_3", "route_4"].map((id) => asRouteCandidateId(id));
    const candidates = ids.map((id) => candidate(id, { durationSeconds: 6_000, distanceMeters: 100_000 }));
    const [first, second, , fourth] = ids.map(required) as [typeof ids[number], typeof ids[number], typeof ids[number], typeof ids[number]];
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", { committedBundle: bundle(candidates, first), selectedRouteId: first }),
        heldRouteIds: [fourth, first, second],
      }),
    );
    expect(vm.routeCards.map((card) => card.routeId).sort()).toEqual([first, second, fourth].sort());
  });
});

describe("buildPlannerViewModel — the object list (04 §15)", () => {
  const STOP_A: StopPoint = {
    id: "stop_a" as unknown as StopPoint["id"],
    kind: "stop",
    coordinate: { lon: -75.1, lat: 39.98 },
    label: "Coffee",
    arrivalIntent: "food",
    provenance: { type: "map", selectedAt: FIXED },
  };
  const STOP_B: StopPoint = {
    id: "stop_b" as unknown as StopPoint["id"],
    kind: "stop",
    coordinate: { lon: -75.0, lat: 40.0 },
    provenance: { type: "map", selectedAt: FIXED },
  };
  const ANCHOR: ShapingPoint = {
    id: "shape_a" as unknown as ShapingPoint["id"],
    kind: "shape",
    coordinate: { lon: -75.05, lat: 39.99 },
    source: "map-drag",
  };

  it("lists start, the stops in order, then the finish", () => {
    const vm = buildPlannerViewModel(
      input({ document: documentWith({ ...READY_DOCUMENT.intent, stops: [STOP_A, STOP_B] }) }),
    );

    expect(vm.itinerary.map((row) => row.kind)).toEqual([
      "start",
      "stop",
      "stop",
      "finish",
    ]);
    expect(vm.itinerary.map((row) => row.position)).toEqual([null, 1, 2, null]);
    expect(vm.itinerary[1]?.label).toBe("Coffee");
    expect(vm.itinerary[1]?.arrivalIntent).toBe("food");
    // A stop without a name is a dropped pin, with its coordinate as the
    // secondary value — not the coordinate worn as the name.
    expect(vm.itinerary[2]?.label).toBe("Dropped pin");
    expect(vm.itinerary[2]?.coordinateLabel).toBe("40.0000, -75.0000");
    expect(vm.itinerary[2]?.arrivalIntent).toBeNull();
  });

  it("keeps shaping anchors out of the itinerary", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({
          ...READY_DOCUMENT.intent,
          stops: [STOP_A],
          shaping: [ANCHOR],
        }),
      }),
    );

    expect(vm.itinerary.some((row) => row.kind === "shaping")).toBe(false);
    expect(vm.shapingPoints).toHaveLength(1);
    expect(vm.shapingPoints[0]?.ref).toEqual({ kind: "shaping", shapingId: ANCHOR.id });
  });

  it("maps a map selection back onto the list row it addresses", () => {
    const document = documentWith({
      ...READY_DOCUMENT.intent,
      stops: [STOP_A],
      shaping: [ANCHOR],
    });

    expect(itineraryRefFor(document, { kind: "stop", stopId: STOP_A.id })).toEqual({
      kind: "stop",
      stopId: STOP_A.id,
    });
    expect(
      itineraryRefFor(document, { kind: "point", pointId: document.intent.start!.id }),
    ).toEqual({ kind: "start" });
    expect(itineraryRefFor(document, { kind: "point", pointId: ANCHOR.id })).toEqual({
      kind: "shaping",
      shapingId: ANCHOR.id,
    });
    // A route is not an authored point, and the open surface is not a selection.
    expect(
      itineraryRefFor(document, { kind: "route", routeId: asRouteCandidateId("route_x") }),
    ).toBeNull();
    expect(itineraryRefFor(document, null)).toBeNull();
  });

  it("resolves a list row back to the map object the document holds", () => {
    const document = documentWith({
      ...READY_DOCUMENT.intent,
      stops: [STOP_A],
      shaping: [ANCHOR],
    });

    expect(mapRefForItineraryRef(document, { kind: "start" })).toEqual({
      kind: "point",
      pointId: document.intent.start!.id,
    });
    expect(
      mapRefForItineraryRef(document, { kind: "stop", stopId: STOP_A.id }),
    ).toEqual({ kind: "stop", stopId: STOP_A.id });
    expect(
      mapRefForItineraryRef(document, { kind: "shaping", shapingId: ANCHOR.id }),
    ).toEqual({ kind: "point", pointId: ANCHOR.id });
    // An empty slot and a stale identity both resolve to nothing rather than to a
    // fabricated object.
    const empty = documentWith();
    expect(mapRefForItineraryRef(empty, { kind: "start" })).toBeNull();
    expect(
      mapRefForItineraryRef(empty, { kind: "stop", stopId: STOP_B.id }),
    ).toBeNull();
    expect(
      mapRefForItineraryRef(empty, { kind: "shaping", shapingId: ANCHOR.id }),
    ).toBeNull();
  });
});

describe("buildPlannerViewModel — commitment label and recovery (04 §8, §29)", () => {
  it("asks to create before any answer exists", () => {
    expect(buildPlannerViewModel(input()).planLabel).toBe("Create ride");
    expect(buildPlannerViewModel(input()).failed).toBe(false);
  });

  it("asks to update once an answer is on screen", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
        }),
      }),
    );

    expect(vm.planLabel).toBe("Update ride");
    expect(vm.failed).toBe(false);
  });

  it("never claims success beside an error: the label reads Plan again", () => {
    const vm = buildPlannerViewModel(
      input({
        // Even with a previous answer still on screen, a visible error means the
        // primary button must not read like a completed update.
        session: session("failed", {
          committedBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
          lastGoodBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
          error: { code: "no-route", message: "x", recoverable: false },
        }),
      }),
    );

    expect(vm.failed).toBe(true);
    expect(vm.planLabel).toBe("Plan again");
  });

  it("asks for the loop's one tap, and names it", () => {
    // A loop needs only its origin, so once that is set planning is unblocked —
    // and the button stays, because the rider accepts the shape and ride time by
    // pressing it.
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({ ...READY_DOCUMENT.intent, shape: "loop" }),
      }),
    );

    expect(vm.planLabel).toBe("Make my loop");
    expect(vm.showPlanAction).toBe(true);
  });

  it("offers the press only where a press still decides something", () => {
    // A ride with a destination plans itself on the pick, so the control is absent
    // — the composer hid a button that would re-ask the same question (04 §8).
    expect(buildPlannerViewModel(input({ document: READY_DOCUMENT })).showPlanAction).toBe(false);
    // A ride with no destination keeps it: its disabled state carries the single
    // instruction that says which point is missing.
    expect(buildPlannerViewModel(input({ document: documentWith() })).showPlanAction).toBe(true);
    // A failure does not (OG-04): its one Retry sits in the error row beside the
    // message, so the composer must not offer a second "Plan again" — not even
    // for a loop, which otherwise always keeps its press.
    for (const document of [READY_DOCUMENT, documentWith({ ...READY_DOCUMENT.intent, shape: "loop" })]) {
      expect(
        buildPlannerViewModel(
          input({
            document,
            session: session("failed", {
              error: { code: "no-route", message: "x", recoverable: false },
            }),
          }),
        ).showPlanAction,
      ).toBe(false);
    }
  });

  it("says a timed-out plan took too long, in words a rider can act on (OG-01)", () => {
    const vm = buildPlannerViewModel(
      input({
        session: session("failed", {
          error: { code: "provider-unavailable", message: "deadline", recoverable: true, timedOut: true },
        }),
      }),
    );
    expect(vm.errorMessage).toBe("Finding this ride took too long. Tap Retry to try again.");
    expect(vm.showPlanAction).toBe(false);
  });

  it("blames no destination on a loop, which has none", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({ ...READY_DOCUMENT.intent, shape: "loop" }),
        session: session("failed", {
          error: { code: "no-route", message: "x", recoverable: false },
        }),
      }),
    );

    expect(vm.errorMessage).toBe(
      "No loop found from this start with these settings. Move the start or change the road character, then try again.",
    );
  });

  it("says which loop could not be found, and what to change (QA-13)", () => {
    const vm = buildPlannerViewModel(
      input({
        document: documentWith({
          ...READY_DOCUMENT.intent,
          shape: "loop",
          time: { kind: "budget", targetMinutes: 180, toleranceMinutes: 20 },
        }),
        session: session("failed", {
          error: { code: "no-route", message: "x", recoverable: false },
        }),
      }),
    );

    expect(vm.errorMessage).toBe(
      "No 3 h loop found from this start with these settings. Try a shorter ride time, a different road character, or move the start.",
    );
  });
});

describe("buildPlannerViewModel — undo/redo labels (04 §20)", () => {
  const STOP: StopPoint = {
    id: "stop_history" as unknown as StopPoint["id"],
    kind: "stop",
    coordinate: { lon: -75.1, lat: 39.98 },
    provenance: { type: "map", selectedAt: FIXED },
  };

  it("names the entry each control would cross", () => {
    const base = documentWith({
      ...READY_DOCUMENT.intent,
      stops: [STOP],
    });
    const document: RideDocument = {
      ...base,
      history: {
        entries: [
          {
            entryId: "hist_1" as never,
            label: "Set start",
            revision: 5,
            intent: { ...base.intent, start: null },
          },
          {
            entryId: "hist_2" as never,
            label: "Moved coffee stop",
            revision: 6,
            intent: base.intent,
          },
        ],
        cursor: 1,
        baseIntent: { ...base.intent, start: null },
        appliedProposalIds: [],
      },
    };

    const vm = buildPlannerViewModel(input({ document }));

    expect(vm.undoLabel).toBe("Moved coffee stop");
    expect(vm.redoLabel).toBeNull();
  });

  it("offers no control before any history exists", () => {
    const vm = buildPlannerViewModel(input());
    expect(vm.undoLabel).toBeNull();
    expect(vm.redoLabel).toBeNull();
  });
});

describe("buildPlannerViewModel — evidence display (04 §11, 07 §5)", () => {
  const ready = (): PlanningSessionSnapshot =>
    session("ready", {
      committedBundle: bundle([BEST], BEST_ID, { "best-ride": BEST_ID }),
      selectedRouteId: BEST_ID,
    });

  const SURFACE_SOURCE = { id: "official", label: "State survey", category: "survey" } as const;

  const bandCases: readonly { readonly badge: string; readonly confidence: number }[] = [
    { badge: "Paved", confidence: 0.9 },
    { badge: "Likely paved", confidence: 0.6 },
    { badge: "Maybe paved", confidence: 0.2 },
  ];

  it.each(bandCases)("folds a $badge confidence report into the surface badge", ({ badge, confidence }) => {
    const verified = candidate(BEST_ID, {
      evidence: {
        surfaceMix: knownEvidence("paved", SURFACE_SOURCE, confidence),
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([verified], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    const card = required(vm.routeCards[0]);
    expect(card.badges).toEqual([badge]);
    // The report states no coverage share, so how much of the line it verifies
    // is not measurable — never rounded to "all of it".
    expect(card.unknownSurfaceMi).toBeNull();
  });

  it("asks a question on a partly-guessed surface mix instead of adding a line", () => {
    const mixed = candidate(BEST_ID, {
      evidence: {
        surfaceMix: {
          value: {
            surface: "paved",
            pavedMeters: 100_000,
            gravelMeters: 0,
            dirtMeters: 0,
            unknownMeters: 0,
          },
          status: "known",
          confidence: 0.2,
          provenance: [SURFACE_SOURCE],
        },
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([mixed], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).badges).toEqual(["Paved?"]);
  });

  it("folds an untagged remainder into the surface word instead of printing its miles", () => {
    const partlyTagged = candidate(BEST_ID, {
      evidence: {
        surfaceMix: {
          value: {
            surface: "paved",
            pavedMeters: 80_000,
            gravelMeters: 0,
            dirtMeters: 0,
            unknownMeters: 20_000,
          },
          status: "known",
          confidence: 0.8,
          coverage: 0.8,
          provenance: [SURFACE_SOURCE],
        },
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([partlyTagged], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    const card = required(vm.routeCards[0]);
    // A card badge is a word, not a measurement: the untagged remainder becomes
    // the question on the surface itself. The unverified mileage still exists for
    // the explanation ("Surface is unverified on N mi of this route"), it just
    // does not belong on a badge.
    expect(card.badges).toEqual(["Paved?"]);
    for (const badge of card.badges) expect(badge).not.toMatch(/mi unknown/);
    expect(card.unknownSurfaceMi).toBeCloseTo(15.6, 1);
  });

  it("folds an untagged remainder into a mixed surface word too", () => {
    const mixedUnpaved = candidate(BEST_ID, {
      evidence: {
        surfaceMix: {
          value: {
            surface: "gravel",
            pavedMeters: 60_000,
            gravelMeters: 4_000,
            dirtMeters: 0,
            unknownMeters: 20_000,
          },
          status: "known",
          confidence: 0.8,
          provenance: [SURFACE_SOURCE],
        },
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([mixedUnpaved], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).badges).toEqual(["Mostly paved?"]);
  });

  it("reports no unverified mileage when the evidence covers the whole line", () => {
    const covered = candidate(BEST_ID, {
      evidence: {
        surfaceMix: {
          value: "paved",
          status: "known",
          confidence: 0.9,
          coverage: 1,
          provenance: [SURFACE_SOURCE],
        },
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([covered], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).unknownSurfaceMi).toBe(0);
  });

  it("leaves an unknown surface unsaid while keeping its mileage measurable", () => {
    const vm = buildPlannerViewModel(input({ session: ready() }));
    const card = required(vm.routeCards[0]);

    expect(card.badges).toEqual([]);
    // 125 529 m of unverified line, measured from the evidence that is absent.
    expect(card.unknownSurfaceMi).toBe(78);
  });

  it("measures the unverified mileage from the evidence's own coverage", () => {
    const halfCovered = candidate(BEST_ID, {
      distanceMeters: 160_934,
      evidence: {
        surfaceMix: {
          value: "gravel",
          status: "known",
          confidence: 0.9,
          coverage: 0.5,
          provenance: [SURFACE_SOURCE],
        },
      },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([halfCovered], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).unknownSurfaceMi).toBe(50);
  });

  it("claims no unverified mileage when the coverage itself is not measured", () => {
    const verified = candidate(BEST_ID, {
      evidence: { surfaceMix: knownEvidence("paved", SURFACE_SOURCE, 0.9) },
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([verified], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    expect(required(vm.routeCards[0]).unknownSurfaceMi).toBeNull();
  });

  it("claims no unverified mileage for a route with no measurable metric", () => {
    const broken = candidate(BEST_ID, {
      durationSeconds: Number.NaN,
      distanceMeters: Number.NaN,
    });
    const vm = buildPlannerViewModel(
      input({
        session: session("ready", {
          committedBundle: bundle([broken], BEST_ID, { "best-ride": BEST_ID }),
          selectedRouteId: BEST_ID,
        }),
      }),
    );

    const card = required(vm.routeCards[0]);
    expect(card.unknownSurfaceMi).toBeNull();
  });

  it("keys the explanation region by the candidate it describes", () => {
    const vm = buildPlannerViewModel(input({ session: ready() }));

    expect(required(vm.routeCards[0]).whyKey).toBe(`why-${BEST_ID}`);
  });
});

describe("added time is measured against a ride the rider can see", () => {
  it("never reads '+1 min' on the fastest card shown because a faster one was left off", () => {
    const third = candidate("route_third", { durationSeconds: 7_000 });
    const unseen = candidate("route_unseen", { durationSeconds: 5_700 });
    const all = bundle([BEST, FAST, third, unseen], BEST_ID);
    const vm = buildPlannerViewModel(input({ session: session("ready", { committedBundle: all, lastGoodBundle: all, selectedRouteId: BEST_ID }) }));

    expect(vm.routeCards.map((card) => card.routeId)).not.toContain(unseen.id);
    const fast = required(vm.routeCards.find((card) => card.routeId === FAST_ID));
    expect(fast.addedMinutes).toBe(0);
    expect(fast.comparisonReference).toBe(true);
    expect(required(vm.routeCards.find((card) => card.routeId === BEST_ID)).addedMinutes).toBe(12);
  });
});

describe("fastestReference (06 §13)", () => {
  it("is the quickest measurable candidate, and ignores an unmeasurable one", () => {
    const unmeasurable = candidate(asRouteCandidateId("route_nan"), {
      durationSeconds: Number.NaN,
    });

    expect(fastestReference([BEST, FAST, unmeasurable])?.id).toBe(FAST_ID);
    expect(fastestReference([])).toBeNull();
    expect(fastestReference([unmeasurable])).toBeNull();
  });

  it("breaks a duration tie by distance and then by identity, like the role rule", () => {
    const tie = candidate(asRouteCandidateId("route_tie"), {
      distanceMeters: 100_000,
      durationSeconds: 6_480,
    });
    const longerTie = candidate(asRouteCandidateId("route_tie_long"), {
      distanceMeters: 200_000,
      durationSeconds: 6_480,
    });

    expect(fastestReference([BEST, tie, longerTie])?.id).toBe(tie.id);
  });
});

describe("visiblePlanningSession (UX audit PP-01)", () => {
  const answered = session("ready", {
    committedBundle: bundle([BEST, FAST], BEST_ID),
    lastGoodBundle: bundle([BEST, FAST], BEST_ID),
    selectedRouteId: BEST_ID,
  });

  it("hides the last answer once an edit leaves the ride without its start or finish", () => {
    const cleared = { ...documentWith({ finish: endpoint("pt_finish", "finish", DESTINATION) }), revision: 5 };
    const shown = visiblePlanningSession(cleared, answered);
    expect(shown.committedBundle).toBeNull();
    expect(shown.lastGoodBundle).toBeNull();
    expect(shown.phase).toBe("idle");
    const viewModel = buildPlannerViewModel({ document: cleared, session: shown });
    expect(viewModel.routeCards).toHaveLength(0);
    expect(viewModel.statusMessage).not.toBe("Ride ready.");
  });

  it("keeps the answer for a whole ride, and for the revision it answers", () => {
    expect(visiblePlanningSession(READY_DOCUMENT, answered)).toBe(answered);
    expect(visiblePlanningSession({ ...READY_DOCUMENT, revision: 6 }, answered)).toBe(answered);
  });

  it("does not show a cleared ride's answer while the next ride is being found", () => {
    // Bundles here answer revision 4; the clear produced 5 and a loop was asked for at 6.
    const finding = session("routing-primary", { committedBundle: null, lastGoodBundle: bundle([BEST, FAST], BEST_ID), selectedRouteId: BEST_ID });
    const next = { ...READY_DOCUMENT, revision: 6 };
    const shown = visiblePlanningSession(next, finding, { generations: [], drawing: false, clearedRevision: 5 });
    expect(shown.lastGoodBundle).toBeNull();
    expect(shown.phase).toBe("routing-primary");
    // An ordinary edit (no clear since that answer) keeps the old route on screen.
    expect(visiblePlanningSession(next, finding, { generations: [], drawing: false, clearedRevision: 3 })).toBe(finding);
  });

  it("shows a snap-as-you-go preview only while the pen is armed (OGV-D-285)", () => {
    const generation = answered.committedBundle?.planningGeneration ?? -1;
    const drawing = visiblePlanningSession(READY_DOCUMENT, answered, {
      generations: [generation],
      drawing: true,
    });
    expect(drawing).toBe(answered);
    const putAway = visiblePlanningSession(READY_DOCUMENT, answered, {
      generations: [generation],
      drawing: false,
    });
    expect(putAway.committedBundle).toBeNull();
    expect(putAway.lastGoodBundle).toBeNull();
    // An answer from any other generation is the ride's own and stays.
    expect(
      visiblePlanningSession(READY_DOCUMENT, answered, { generations: [generation + 1], drawing: false }),
    ).toBe(answered);
  });
});

describe("buildPlannerViewModel — the itinerary states each leg (04 §15)", () => {
  // A straight west-to-east ride: the line runs through all three points, so the
  // legs are the slices between them.
  const START: Coordinate = { lon: -75.2, lat: 40 };
  const STOP: Coordinate = { lon: -75.1, lat: 40 };
  const FINISH: Coordinate = { lon: -75.0, lat: 40 };
  const LINE = [START, STOP, FINISH];
  const TOTALS = {
    distanceMeters: haversine(START, STOP) + haversine(STOP, FINISH),
    durationSeconds: 3_600,
  };
  const STOP_ID = "stop_mid" as StopId;

  const STOP_POINT: StopPoint = {
    id: STOP_ID,
    kind: "stop",
    coordinate: STOP,
    label: "Lunch",
    arrivalIntent: "food",
    provenance: { type: "map", selectedAt: FIXED },
  };

  function rideDocument(): RideDocument {
    return documentWith({
      start: endpoint("pt_start", "start", START),
      stops: [STOP_POINT],
      finish: endpoint("pt_finish", "finish", FINISH),
    });
  }

  function legsOf(viewModel: ReturnType<typeof buildPlannerViewModel>): readonly RowLegVm[] {
    return viewModel.itinerary.map((row) => {
      if (row.leg === null) throw new Error("an itinerary row without a leg");
      return row.leg;
    });
  }

  it("measures each row's leg on the selected route and sums to its distance", () => {
    const viewModel = buildPlannerViewModel({
      document: rideDocument(),
      session: session("ready"),
      routeLine: { geometry: LINE, ...TOTALS, rideRevision: 4 },
    });

    expect(viewModel.itinerary.map((row) => row.kind)).toEqual(["start", "stop", "finish"]);
    const legs = legsOf(viewModel);
    expect(legs[0]?.state).toBe("start");
    expect(legs[1]?.state).toBe("measured");
    expect(legs[2]?.state).toBe("measured");
    const measured = legs.flatMap((leg) => (leg.state === "measured" ? [leg.distanceMeters] : []));
    expect(measured.reduce((sum, meters) => sum + meters, 0)).toBeCloseTo(TOTALS.distanceMeters, 3);
    // The first row states where the ride begins; no row claims a leg it has not
    // measured.
    expect(legLabel(legs[0] ?? null)).toBe("From your location");
    expect(legLabel(legs[1] ?? null)).toMatch(/mi · ~\d+ min from previous$/);
  });

  it("says the distance is not known rather than showing a number, with no route", () => {
    const viewModel = buildPlannerViewModel({
      document: rideDocument(),
      session: session("idle"),
    });

    const legs = legsOf(viewModel);
    expect(legs.map((leg) => leg.state)).toEqual(["start", "unknown", "unknown"]);
    expect(legLabel(legs[1] ?? null)).toBe("distance not known");
    expect(viewModel.itinerary.map((row) => row.leg)).not.toContainEqual(
      expect.objectContaining({ distanceMeters: 0 }),
    );
  });

  it("does not label the rows with a route that answers an older revision", () => {
    const viewModel = buildPlannerViewModel({
      document: { ...rideDocument(), revision: 5 },
      session: session("ready"),
      routeLine: { geometry: LINE, ...TOTALS, rideRevision: 4 },
    });

    expect(legsOf(viewModel).map((leg) => leg.state)).toEqual(["start", "unknown", "unknown"]);
  });

  it("says the route does not cover a stop it does not pass", () => {
    const movedAway: StopPoint = { ...STOP_POINT, coordinate: { lon: -75.1, lat: 40.06 } };
    const viewModel = buildPlannerViewModel({
      document: documentWith({
        start: endpoint("pt_start", "start", START),
        stops: [movedAway],
        finish: endpoint("pt_finish", "finish", FINISH),
      }),
      session: session("ready"),
      routeLine: { geometry: LINE, ...TOTALS, rideRevision: 4 },
    });

    const legs = legsOf(viewModel);
    expect(legs[1]?.state).toBe("off-route");
    expect(legs[2]?.state).toBe("off-route");
    expect(legLabel(legs[1] ?? null)).toBe("Not on the selected route");
  });

  it("does not call a start-less ride's first stop the rider's location", () => {
    // The start can be removed while stops remain; the first row is then a stop,
    // and "From your location" would be a claim the document does not support.
    const viewModel = buildPlannerViewModel({
      document: documentWith({
        stops: [STOP_POINT],
        finish: endpoint("pt_finish", "finish", FINISH),
      }),
      session: session("idle"),
    });

    expect(viewModel.itinerary[0]?.ref.kind).toBe("stop");
    expect(legsOf(viewModel).map((leg) => leg.state)).toEqual(["unknown", "unknown"]);
    expect(legLabel(legsOf(viewModel)[0] ?? null)).toBe("distance not known");
  });

  it("gives shaping anchors no leg at all", () => {
    const viewModel = buildPlannerViewModel({
      document: documentWith({
        start: endpoint("pt_start", "start", START),
        shaping: [
          {
            id: "shape_a" as never,
            kind: "shape",
            coordinate: { lon: -75.15, lat: 40 },
            source: "map-drag",
          },
        ],
        finish: endpoint("pt_finish", "finish", FINISH),
      }),
      session: session("ready"),
      routeLine: { geometry: LINE, ...TOTALS, rideRevision: 4 },
    });

    expect(viewModel.shapingPoints.map((row) => row.leg)).toEqual([null]);
  });
});

describe("the From / To card under a drawn route (owner, 2026-11-13)", () => {
  it("names the ends of a drawn route on screen instead of 'No start yet'", () => {
    const empty = documentWith();
    const ends = { start: ORIGIN, finish: DESTINATION };
    const shown = buildPlannerViewModel(input({ document: empty, sketchPreviewEndpoints: ends }));
    expect(shown.startLabel).toBe("From your sketch");
    expect(shown.finishLabel).toBe("From your sketch");
    // Labels only: an unkept drawing does not make the ride plannable.
    expect(shown.canPlan).toBe(buildPlannerViewModel(input({ document: empty })).canPlan);

    const none = buildPlannerViewModel(input({ document: empty }));
    expect(none.startLabel).toBe("No start yet");
    expect(none.finishLabel).toBe("No destination yet");
  });
});
