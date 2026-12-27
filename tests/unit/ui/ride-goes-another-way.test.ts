import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { RoutePlanRequestBody } from "@/application/planner/ports/route-plan-contract";
import { createClientPlanningService } from "@/application/planner/client-planning-service";
import { quietPlan } from "@/application/planner/quiet-plan";
import { defaultRideIntent } from "@/domain/ride/create";
import type { Coordinate } from "@/domain/ride/types";
import { asRouteCandidateId } from "@/domain/route/ids";
import { PA_NJ_ROUTE_POLICY_VNEXT_1 } from "@/domain/route/policy";
import { scoreCandidate } from "@/domain/route/scoring";
import { useRideAsk } from "@/ui/next/useRideAsk";
import { createPlannerUiStore } from "@/ui/stores/planner-ui-store";
import { createPlanningSessionStore } from "@/ui/stores/planning-session-store";
import { createRideDocumentStore, departureCommand, loopFromCommand } from "@/ui/stores/ride-document-store";

/** Turning a ride round and taking another way home: one tap back to exactly the ride there was, whatever the planner says. */

const at = (x: number, y: number): Coordinate => ({ lon: -75 + x / 10, lat: 40 + y / 10 });
const through = (...places: readonly Coordinate[]): Coordinate[] => places.slice(1).flatMap((to, leg) => {
  const from = places[leg]!;
  return Array.from({ length: 30 }, (_, step) => ({ lon: from.lon + ((to.lon - from.lon) * step) / 30, lat: from.lat + ((to.lat - from.lat) * step) / 30 }));
}).concat(places.at(-1)!);
const HOME = at(0, 0);
const LOOP = through(HOME, at(1, 0), at(1, 1), at(0, 1), HOME);
const TURNED = [...LOOP].reverse();
const WEST = through(HOME, at(1, 0), at(1, 1), at(-0.3, 1), at(-0.3, 0), HOME);
const WIDER = through(HOME, at(1, 0), at(1, 1), at(-0.5, 1), at(-0.5, 0), HOME);

/** What the planner answers a ride that is to follow a line; without one it finds LOOP. */
type Along = (line: readonly Coordinate[], first: boolean) => { readonly line: readonly Coordinate[]; readonly others?: readonly (readonly Coordinate[])[]; readonly warning?: string } | "down";
/** The other ride of the opening pair. */
const OTHER = through(HOME, at(0, -1), at(-1, -1), at(-1, 0), HOME);

function planner(along: Along) {
  const asks: RoutePlanRequestBody[] = [];
  const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const asked = JSON.parse(String(init?.body)) as RoutePlanRequestBody;
    asks.push(asked);
    const { keepLine } = asked.request;
    const answer = keepLine === undefined ? { line: LOOP, others: [OTHER] } : along(keepLine, asked.request.options.includeAlternatives === false);
    if (answer === "down") throw new TypeError("no signal");
    const id = asRouteCandidateId(`route_${asks.length}_0`);
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({
      identity: asked.identity, diagnostics: { optionalProvidersUnavailable: [] },
      bundle: { policyVersion: "T", graphVersion: "T", evidenceVersion: "T", selectedRouteId: id, roles: { "best-ride": id, fastest: id, "fast-and-fun": null, "more-twisties": null, "more-dirt": null, "lower-workload": null },
        candidates: [answer.line, ...(answer.others ?? [])].map((geometry, index) => ({ id: asRouteCandidateId(`route_${asks.length}_${index}`), provider: { providerId: "graphhopper", profile: "motorcycle_adventure" }, geometry, distanceMeters: 40_000, durationSeconds: 3_600, eligibility: { eligible: true, failures: [] }, evidence: {}, score: scoreCandidate({ candidate: { geometry, distanceMeters: 40_000, durationSeconds: 3_600 }, intent: { roadCharacter: "balanced", noveltyPreference: "balanced" }, policy: PA_NJ_ROUTE_POLICY_VNEXT_1, baselineDurationSeconds: 3_600, evidence: {} }), fingerprint: `fp_${geometry[5]!.lon}_${geometry[5]!.lat}_${geometry.at(-5)!.lon}`,
          warnings: answer.warning === undefined ? [] : [{ id: "w", code: answer.warning, severity: "warning", message: answer.warning }] })) },
    }) } as unknown as Response;
  }) as typeof fetch;
  return { asks, fetcher };
}

async function onLoop(along: Along = (line) => ({ line })) {
  const { asks, fetcher } = planner(along);
  const rides = createRideDocumentStore();
  const session = createPlanningSessionStore({ service: createClientPlanningService({ fetcher }) });
  rides.getState().dispatch(loopFromCommand(rides.getState().document, HOME));
  const riding = vi.fn(async () => false);
  const hook = renderHook(() => useRideAsk({
    document: rides.getState().document, rideDocumentStore: rides, planningSessionStore: session, plannerUiStore: createPlannerUiStore(),
    locateStart: vi.fn(), quietFix: async () => null, markRevisionAttempted: vi.fn(), riding, settled: false, leftBehind: false, idle: false,
  }));
  const { document } = rides.getState();
  await act(() => session.getState().begin({ rideId: document.rideId, rideRevision: document.revision, intent: document.intent }));
  hook.rerender();
  const shown = (): readonly Coordinate[] => {
    const { snapshot, geometry } = session.getState();
    const lead = snapshot.committedBundle?.candidates.find(({ id }) => id === snapshot.selectedRouteId);
    const drawn = lead === undefined ? undefined : geometry[lead.geometryRef];
    return drawn?.kind === "line" ? drawn.coordinates : [];
  };
  expect(shown()).toEqual(LOOP);
  const run = async (doing: () => Promise<void> | void): Promise<void> => { await act(async () => { await doing(); }); hook.rerender(); };
  return { asks, rides, session, riding, hook, shown, run };
}

describe("a ride turned round", () => {
  it("is one tap away from the ride as it was, the very same answer", async () => {
    const { asks, rides, hook, shown, run } = await onLoop();
    const before = rides.getState().document;
    await run(() => hook.result.current.turnRound(TURNED, LOOP));
    expect(shown()[5]!.lat).toBeGreaterThan(HOME.lat);
    expect(hook.result.current.replaced).toBe("the other way round");
    const planned = asks.length;
    await run(() => hook.result.current.goBack());
    expect(shown()).toEqual(LOOP);
    expect(rides.getState().document.intent).toEqual(before.intent);
    // The ride the rider had, not a new plan of it.
    expect(asks).toHaveLength(planned);
    expect(hook.result.current.replaced).toBeNull();
  });

  it.each([["another ride", () => ({ line: LOOP, warning: "kept-line-unanswered" })], ["no answer", () => "down" as const]])("stays as it was, and says so, when the planner comes back with %s", async (_, along) => {
    const { rides, hook, shown, run } = await onLoop(along);
    const before = rides.getState().document;
    await run(() => hook.result.current.turnRound(TURNED, LOOP));
    expect(shown()).toEqual(LOOP);
    expect(rides.getState().document.intent).toEqual(before.intent);
    expect(hook.result.current.failure).toContain("your ride as it was");
    expect(hook.result.current.replaced).toBeNull();
  });

  it("does nothing to a ride that changed while the tap was being handled", async () => {
    const { asks, rides, riding, hook, run } = await onLoop();
    const planned = asks.length;
    riding.mockImplementationOnce(async () => {
      rides.getState().dispatch(departureCommand(rides.getState().document, { kind: "future", at: "2027-01-02T15:00:00.000Z" }));
      return false;
    });
    const { intent } = rides.getState().document;
    await run(() => hook.result.current.turnRound(TURNED, LOOP));
    expect(rides.getState().document.intent).toEqual({ ...intent, departure: { kind: "future", at: "2027-01-02T15:00:00.000Z" } });
    expect(asks).toHaveLength(planned);
  });

  it("keeps going the new way round when a stop from before is taken out", async () => {
    const { asks, rides, hook, run } = await onLoop();
    await run(() => hook.result.current.addStop(at(1, 0.5), LOOP, "Coffee"));
    const withStop = asks.at(-1)!.request.keepLine!;
    await run(() => hook.result.current.turnRound([...withStop].reverse(), withStop));
    await run(() => hook.result.current.removeStop(rides.getState().document.intent.stops[0]!.id, [...withStop].reverse()));
    // North first: the way round it goes now, not the way it went when the stop was added.
    expect(asks.at(-1)!.request.keepLine![5]!.lat).toBeGreaterThan(HOME.lat);
    expect(asks.at(-1)!.request.stops).toEqual([]);
  });
});

describe("another way home taken", () => {
  it.each([["from the first answer on", () => true], ["only once every road was checked", (first: boolean) => !first]] as const)("is the ride on the screen %s, over one the rider picked before", async (_, along) => {
    const { session, hook, shown, run } = await onLoop((line, first) => (along(first) ? { line, others: [LOOP, OTHER] } : { line: OTHER, others: [LOOP] }));
    // The other ride by hand, then back to this one: a pick that sticks.
    for (const which of [1, 0]) await run(() => session.getState().selectRoute(session.getState().snapshot.committedBundle!.candidates[which]!.id));
    expect(shown()).toEqual(LOOP);
    await run(() => hook.result.current.takeHome(WEST, LOOP));
    expect(Math.min(...shown().map(({ lon }) => lon))).toBeCloseTo(at(-0.3, 0).lon, 3);
    expect(hook.result.current.failure).toBeNull();
  });

  it("is not taken back from a rider who has started", async () => {
    const { riding, hook, run } = await onLoop(() => { riding.mockResolvedValue(true); return { line: OTHER }; });
    await run(() => hook.result.current.takeHome(WEST, LOOP));
    expect(hook.result.current.failure).toBeNull();
  });

  it("goes back to the way home there was, the second time too", async () => {
    const { asks, hook, shown, run } = await onLoop();
    await run(() => hook.result.current.takeHome(WEST, LOOP));
    const west = shown();
    await run(() => hook.result.current.takeHome(WIDER, west));
    expect(Math.min(...shown().map(({ lon }) => lon))).toBeCloseTo(at(-0.5, 0).lon, 3);
    const planned = asks.length;
    await run(() => hook.result.current.goBack());
    expect(shown()).toEqual(west);
    expect(asks).toHaveLength(planned);
  });

  it("stays as it was when the planner comes back with another ride", async () => {
    const { hook, shown, run } = await onLoop(() => ({ line: LOOP }));
    await run(() => hook.result.current.takeHome(WEST, LOOP));
    expect(shown()).toEqual(LOOP);
    expect(hook.result.current.failure).toContain("your ride as it was");
  });
});

describe("asking quietly along a line", () => {
  it.each([["kept-line-unanswered", "failed"], ["basic-routing", "failed"], ["offline-routing", "failed"], ["kept-line-left", "ride"]])("an answer marked %s is told as %s", async (warning, told) => {
    const { fetcher } = planner(() => ({ line: LOOP, warning }));
    vi.stubGlobal("fetch", fetcher);
    const store = createRideDocumentStore();
    store.getState().dispatch(loopFromCommand(store.getState().document, HOME));
    const answer = await quietPlan({ ...defaultRideIntent(), ...store.getState().document.intent }, new AbortController().signal, TURNED);
    vi.unstubAllGlobals();
    expect(typeof answer === "string" ? answer : "ride").toBe(told);
  });
});
