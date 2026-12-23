/**
 * "Ride this" from Explore: the handoff that opens a catalog route in the
 * planner as that ride's own line.
 *
 * The behaviour these tests pin is what the rider gets: the ride keeps the
 * route's own name, its line is the answer the planner shows, Start ride is
 * available without another plan, and a ride that cannot be opened this way is
 * left to the planner rather than described by a guessed one.
 */

import "fake-indexeddb/auto";

import { describe, expect, it, vi } from "vitest";

import {
  canOpenAsItsOwnRoute,
  fetchCatalogRide,
  markRideToRestore,
  openCatalogRide,
  prepareExploreRoute,
  preparedRouteAnswer,
  preparedRouteSession,
  PREPARED_ROUTE_STORAGE_KEY,
  PREPARED_ROUTE_TTL_MS,
  KEPT_ROUTE_STORAGE_KEY,
  forgetKeptRoute,
  keepPlannedRoute,
  readKeptRoute,
  preparedRouteGeometryRefs,
  takePreparedRoute,
  takePreparedRouteOnce,
  takeRideToRestore,
  takeRideToRestoreRequestOnce,
  withPreparedRoute,
  type PreparedRoute,
  type PreparedRouteStorage,
} from "@/application/explore/ride-this";
import { createExploreDerivative, type CatalogEntry } from "@/application/explore/catalog";
import { buildPlannerViewModel } from "@/application/planner/planner-view-model";
import { deleteRiderReport, saveRiderReport } from "@/application/persistence/rider-report-repository";
import { RIDER_REPORT_LIFETIME_MS, type RiderReport } from "@/application/roads/rider-reports";
import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { validateSessionRouteBinding } from "@/domain/ride-session/validate";
import type { ClientPlanningService } from "@/application/planner/client-planning-service";
import { emptyPlanningSession, type PlanningSessionSnapshot } from "@/application/planner/planning-session";
import { createPlanningSessionStore } from "@/ui/stores/planning-session-store";
import type { GeometryPayload } from "@/domain/geometry/types";
import type { GeometryRef } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";

const NOW = "2026-10-25T12:00:00.000Z";

const LINE: readonly Coordinate[] = [
  { lon: -75.5, lat: 40.5 },
  { lon: -75.35, lat: 40.6 },
  { lon: -75.2, lat: 40.7 },
];

function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: "sample-ridge-loop",
    source: "catalog",
    name: "Sample Ridge Loop",
    region: "Demo area",
    summary: "A synthetic route.",
    distanceKm: 27.5,
    estimatedTimeMinutes: 58,
    bounds: { west: -75.5, south: 40.5, east: -75.2, north: 40.7 },
    geometry: LINE,
    provenance: "synthetic catalog",
    ...overrides,
  };
}

function memoryStorage(): PreparedRouteStorage & { readonly keys: () => readonly string[] } {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
    keys: () => [...values.keys()],
  };
}

/** A planning service with no answer of its own, which is what the app starts with. */
function idleService(geometry: GeometryPayload | null = { kind: "line", coordinates: LINE }): {
  readonly service: ClientPlanningService;
  readonly begin: ReturnType<typeof vi.fn>;
  readonly selectRoute: ReturnType<typeof vi.fn>;
} {
  let snapshot: PlanningSessionSnapshot = emptyPlanningSession();
  const begin = vi.fn(async (input: unknown) => { void input; });
  const selectRoute = vi.fn();
  const service: ClientPlanningService = {
    snapshot: () => snapshot,
    begin: async (input) => {
      await begin(input);
      snapshot = { ...snapshot, identity: { rideId: input.rideId, rideRevision: input.rideRevision, planningGeneration: 1 } };
    },
    cancel: () => undefined,
    selectRoute,
    dispose: () => undefined,
    subscribe: () => () => undefined,
    readGeometry: async (ref: GeometryRef) => (geometry === null ? null : { ...geometry, ref }),
  };
  return { service, begin, selectRoute };
}

async function prepared(overrides: Partial<CatalogEntry> = {}): Promise<{
  readonly prepared: PreparedRoute;
  readonly document: ReturnType<typeof createExploreDerivative>;
  readonly storage: ReturnType<typeof memoryStorage>;
  readonly geometryStore: ReturnType<typeof createMemoryGeometryStore>;
}> {
  const geometryStore = createMemoryGeometryStore();
  const storage = memoryStorage();
  const document = createExploreDerivative(entry(overrides), NOW);
  const record = await prepareExploreRoute(entry(overrides), document, geometryStore, {
    now: () => NOW,
    storage,
  });
  expect(record).not.toBeNull();
  return { prepared: record!, document, storage, geometryStore };
}

describe("Explore ride-this handoff", () => {
  it("carries the ride's published surface and curves into the plan, not 'Surface unknown' (QA-07)", async () => {
    const { prepared: record, document } = await prepared({
      surfaceSummary: "Mostly paved · 1.6 mi dirt",
      curvatureSummary: "2.1 mi of curves",
    });
    const answer = preparedRouteAnswer(record);
    expect(answer.candidates[0]?.publishedFacts).toEqual({
      surfaceSummary: "Mostly paved · 1.6 mi dirt",
      curvatureSummary: "2.1 mi of curves",
    });

    const viewModel = buildPlannerViewModel({ document, session: preparedRouteSession(record) });
    const card = viewModel.routeCards[0];
    expect(card?.badges).toEqual(expect.arrayContaining([
      "Mostly paved · 1.6 mi dirt",
      "2.1 mi of curves",
    ]));
    // The truth line speaks the ride's own mileage, never "unknown".
    expect(card?.truth?.[0]).toEqual({ tone: "good", text: "1.6 mi dirt" });
    // The redesigned home's card reads this one; it said "surface unknown" for the ride its own page had measured.
    expect(card?.publishedSurface).toBe("Mostly paved · 1.6 mi dirt");
  });

  it("says what its line measured once that is known, in the words and on the strip alike", async () => {
    const { prepared: record, document } = await prepared({ surfaceSummary: "Mostly paved · 0.3 mi gravel", curvatureSummary: "2.1 mi of curves" });
    const meters = { pavedMeters: 20_000, inferredPavedMeters: 0, gravelMeters: 24_140, dirtMeters: 0, unknownMeters: 0 };
    const measured = { status: "estimated", confidence: 0.8, coverage: 1, provenance: [{ id: "osm-surface", label: "OpenStreetMap", category: "osm", authoritativeFor: ["surface"] }] } as const;
    const session = preparedRouteSession({
      ...record,
      evidence: {
        surfaceMix: { ...measured, value: { ...meters, surface: "gravel", unit: 1, unpavedShare: 0.55, runs: [[20_000, "paved"], [24_140, "gravel"]] } },
        curvature: { ...measured, value: { curvyMeters: 8_046, totalMeters: 44_140, unit: 1 } },
      },
    });
    const card = buildPlannerViewModel({ document, session }).routeCards[0];
    expect(card?.badges).toEqual(expect.arrayContaining(["Mixed · 15 mi unpaved?", "5 mi of curves"]));
    expect(JSON.stringify(card)).not.toContain("0.3 mi");
    expect(card?.surfaceRuns).toHaveLength(2);
  });

  it("labels a published line that comes back to its start as a loop (QA-07)", () => {
    const closed = [...LINE, LINE[0]!];
    const document = createExploreDerivative(entry({ geometry: closed }), NOW);
    expect(document.intent.shape).toBe("loop");
    // An open line is still a destination ride.
    expect(createExploreDerivative(entry(), NOW).intent.shape).toBe("destination");
  });

  it("opens a published catalog route as it is, and only a published catalog route", () => {
    expect(canOpenAsItsOwnRoute(entry())).toBe(true);
    expect(canOpenAsItsOwnRoute(entry({ geometry: LINE.slice(0, 1) }))).toBe(false);
    // A saved or imported ride's line is a record or a track, not an answer.
    expect(canOpenAsItsOwnRoute(entry({ source: "personal" }))).toBe(false);
    expect(canOpenAsItsOwnRoute(entry({ source: "import" }))).toBe(false);
  });

  it("keeps the route's own name on the ride it opens, with no 'copy'", () => {
    const document = createExploreDerivative(entry(), NOW);
    expect(document.title).toBe("Sample Ridge Loop");
    expect(document.provenance).toEqual({ type: "catalog", sourceId: "sample-ridge-loop" });
    // The derived ride still routes through the route's own points.
    expect(document.intent.start?.coordinate).toEqual(LINE[0]);
    expect(document.intent.finish?.coordinate).toEqual(LINE.at(-1));
    expect(document.intent.shaping.length).toBeGreaterThan(0);
  });

  it("hands over the route's line, distance and published time", async () => {
    const { prepared: record, document, geometryStore, storage } = await prepared();

    const stored = await geometryStore.get(record.geometryRef);
    expect(stored?.payload.kind).toBe("line");
    expect(stored?.payload.kind === "line" ? stored.payload.coordinates : []).toEqual([...LINE]);
    expect(record).toMatchObject({
      version: 1,
      rideId: document.rideId,
      rideRevision: document.revision,
      distanceMeters: 27_500,
      durationSeconds: 58 * 60,
    });
    expect(storage.keys()).toEqual([PREPARED_ROUTE_STORAGE_KEY]);
  });

  it("states the route page's own estimate when the catalog carries no ride time", async () => {
    const geometryStore = createMemoryGeometryStore();
    const record = await prepareExploreRoute(
      entry({ estimatedTimeMinutes: undefined }),
      createExploreDerivative(entry(), NOW),
      geometryStore,
      { now: () => NOW, storage: memoryStorage() },
    );
    // 27.5 km at the 28 mph the route page states is 37 min; the estimate is
    // rounded to the nearest five minutes on both surfaces, so the planner
    // gets the route page's own 35 min.
    expect(record?.durationSeconds).toBe(35 * 60);
  });

  it("writes nothing for a route it cannot ride as it is", async () => {
    const geometryStore = createMemoryGeometryStore();
    const storage = memoryStorage();
    const imported = entry({ source: "import" });
    await expect(prepareExploreRoute(imported, createExploreDerivative(imported, NOW), geometryStore, { now: () => NOW, storage }))
      .resolves.toBeNull();
    const noDistance = entry({ distanceKm: null });
    await expect(prepareExploreRoute(noDistance, createExploreDerivative(noDistance, NOW), geometryStore, { now: () => NOW, storage }))
      .resolves.toBeNull();
    expect(storage.keys()).toEqual([]);
  });

  it("is read exactly once, and never after it has gone stale", async () => {
    const { storage, document } = await prepared();
    const read = takePreparedRoute({ now: () => NOW, storage });
    expect(read?.rideId).toBe(document.rideId);
    // Spent: a later page view cannot reopen a route the rider did not ask for.
    expect(takePreparedRoute({ now: () => NOW, storage })).toBeNull();
  });

  it("ignores a record older than its window, and one that is not a record at all", async () => {
    const { storage } = await prepared();
    const later = new Date(Date.parse(NOW) + PREPARED_ROUTE_TTL_MS + 1).toISOString();
    expect(takePreparedRoute({ now: () => later, storage })).toBeNull();

    const garbage = memoryStorage();
    garbage.setItem(PREPARED_ROUTE_STORAGE_KEY, "{\"version\":1,");
    expect(takePreparedRoute({ now: () => NOW, storage: garbage })).toBeNull();
    expect(garbage.keys()).toEqual([]);
  });

  it("reads the handoff once per page load even if a render runs twice", () => {
    window.sessionStorage.setItem(PREPARED_ROUTE_STORAGE_KEY, JSON.stringify({
      version: 1,
      rideId: "ride-1",
      rideRevision: 1,
      geometryRef: "geometry-1",
      distanceMeters: 1000,
      durationSeconds: 600,
      preparedAt: new Date().toISOString(),
    }));
    const first = takePreparedRouteOnce();
    const second = takePreparedRouteOnce();
    expect(first?.geometryRef).toBe("geometry-1");
    expect(second).toBe(first);
    // The ride session holds this line rather than a library row, so storage is
    // told to keep it instead of reclaiming it as an orphan.
    expect(preparedRouteGeometryRefs()).toEqual(["geometry-1"]);
    window.sessionStorage.clear();
    window.localStorage.removeItem(KEPT_ROUTE_STORAGE_KEY);
  });

  it("takes a fresh handoff even when the map already read one earlier in this page life", () => {
    // QA 2026-12-15: open the map, go to Explore, press Ride this. Client-side
    // navigation keeps this module, so the map's first "nothing to open" answer
    // was reused and the ride was lost (the planner made a loop from here).
    const record = (geometryRef: string): string => JSON.stringify({
      version: 1,
      rideId: "ride-1",
      rideRevision: 1,
      geometryRef,
      distanceMeters: 1000,
      durationSeconds: 600,
      preparedAt: new Date().toISOString(),
    });
    window.sessionStorage.setItem(PREPARED_ROUTE_STORAGE_KEY, record("geometry-a"));
    expect(takePreparedRouteOnce()?.geometryRef).toBe("geometry-a");
    window.sessionStorage.setItem(PREPARED_ROUTE_STORAGE_KEY, record("geometry-b"));
    expect(takePreparedRouteOnce()?.geometryRef).toBe("geometry-b");
    // ...and a second render of that same visit still sees it.
    expect(takePreparedRouteOnce()?.geometryRef).toBe("geometry-b");

    markRideToRestore("ride_new" as never);
    expect(takeRideToRestoreRequestOnce()?.rideId).toBe("ride_new");
    expect(takeRideToRestoreRequestOnce()?.rideId).toBe("ride_new");
    window.sessionStorage.clear();
    window.localStorage.removeItem(KEPT_ROUTE_STORAGE_KEY);
  });

  it("answers with the prepared route, and claims no score or evidence for it", async () => {
    const { prepared: record } = await prepared();
    const answer = preparedRouteAnswer(record);
    const candidate = answer.candidates[0]!;

    expect(answer.rideRevision).toBe(record.rideRevision);
    expect(answer.selectedRouteId).toBe(candidate.id);
    expect(candidate.geometryRef).toBe(record.geometryRef);
    // Unknown stays unknown: nothing measured this route here.
    expect(candidate.evidence).toEqual({});
    expect(candidate.score.policyVersion).toBe("unscored-stub");
    expect(Object.values(candidate.score.components).every((component) => component.input === null)).toBe(true);
    expect(candidate.warnings).toEqual([]);
  });

  it("names the prepared route so a ride session will bind it", async () => {
    const { prepared: record } = await prepared();
    const answer = preparedRouteAnswer(record);

    // Live bug 2026-10-26: Start ride refused "route.routeId must be a route_ identifier".
    expect(validateSessionRouteBinding({ planningGeneration: answer.planningGeneration, routeId: answer.selectedRouteId })).toEqual([]);
  });

  it("shows the prepared route until a real attempt owns the session", async () => {
    const { prepared: record } = await prepared();
    const inner = idleService();
    const service = withPreparedRoute(inner.service, record);

    expect(service.snapshot().committedBundle?.candidates).toHaveLength(1);
    expect(service.snapshot().phase).toBe("ready");

    // A selection is still the controller's business, so it is forwarded.
    service.selectRoute(preparedRouteAnswer(record).selectedRouteId);
    expect(inner.selectRoute).toHaveBeenCalledOnce();

    // The first real attempt takes over completely.
    await service.begin({ rideId: record.rideId, rideRevision: 2, intent: createExploreDerivative(entry(), NOW).intent });
    expect(inner.begin).toHaveBeenCalledOnce();
    expect(service.snapshot().committedBundle).toBeNull();
    expectedEmpty(service.snapshot());
  });

  // Live bug 2026-10-27 (mobile UX handoff): Loyalsock State Forest Loop opened
  // at the catalog's 96 mi / 3 h 30, and a reload re-planned the unchanged ride
  // through its checkpoints into 92 mi / 4 h 33 / 62 % dirt, replacing the
  // published line without a word.
  it("keeps the catalog line through a reload while the ride is unchanged", async () => {
    const { storage, document } = await prepared();
    const kept = memoryStorage();
    const first = takePreparedRoute({ now: () => NOW, storage, keep: kept });
    expect(first).not.toBeNull();
    // Reload: the session handoff is spent, the kept line is not.
    expect(takePreparedRoute({ now: () => NOW, storage, keep: kept })).toBeNull();
    const again = readKeptRoute(document.rideId, { storage: kept });
    expect(again).toEqual(first);
    // Only for the ride it was prepared for.
    expect(readKeptRoute("ride-other", { storage: kept })).toBeNull();
    expect(readKeptRoute(null, { storage: kept })).toBeNull();

    // The restored ride asks to plan itself at the same revision: no replan.
    const inner = idleService();
    const diverged = vi.fn();
    const service = withPreparedRoute(inner.service, again, { onDiverged: diverged });
    await service.begin({ rideId: document.rideId, rideRevision: again!.rideRevision, intent: document.intent });
    expect(inner.begin).not.toHaveBeenCalled();
    expect(diverged).not.toHaveBeenCalled();
    expect(service.snapshot().committedBundle?.candidates[0]?.distanceMeters).toBe(27_500);
  });

  it("tells the storage sweep to spare the kept line, so a reload still has it", () => {
    window.localStorage.setItem(KEPT_ROUTE_STORAGE_KEY, JSON.stringify({
      version: 1, rideId: "ride-kept", rideRevision: 0, geometryRef: "geometry-kept",
      distanceMeters: 154_478, durationSeconds: 12_600, preparedAt: NOW,
    }));
    expect(preparedRouteGeometryRefs()).toContain("geometry-kept");
    window.localStorage.removeItem(KEPT_ROUTE_STORAGE_KEY);
  });

  it("drops the kept line once the ride is edited, and plans the edit", async () => {
    const { storage, document } = await prepared();
    const kept = memoryStorage();
    const record = takePreparedRoute({ now: () => NOW, storage, keep: kept })!;
    const inner = idleService();
    const service = withPreparedRoute(inner.service, record, { onDiverged: () => forgetKeptRoute({ storage: kept }) });
    await service.begin({ rideId: document.rideId, rideRevision: record.rideRevision + 1, intent: document.intent });
    expect(inner.begin).toHaveBeenCalledOnce();
    expect(kept.getItem(KEPT_ROUTE_STORAGE_KEY)).toBeNull();
    expect(readKeptRoute(document.rideId, { storage: kept })).toBeNull();
  });

  it("shows the ride's own line again when the rider goes back to it, never a new plan of it", async () => {
    // QA 2026-12-22: back to "Lunch Run to Hermy's" gave 62 mi / 2 h 40 under that name, not its 63 mi / 2 h 15.
    const { prepared: record } = await prepared();
    const intent = createExploreDerivative(entry(), NOW).intent;
    const inner = idleService();
    const service = withPreparedRoute(inner.service, record);
    const ask = (rideRevision: number, backTo?: number) => service.begin({ rideId: record.rideId, rideRevision, intent, ...(backTo === undefined ? {} : { backTo }) });
    const heard = vi.fn();
    service.subscribe(heard);
    const { rideRevision: opened } = record;
    await ask(opened + 6);
    expect(service.snapshot().committedBundle).toBeNull();

    await ask(opened + 12, opened);
    expect(inner.begin).toHaveBeenCalledOnce();
    expect(heard).toHaveBeenCalled();
    const back = service.snapshot().committedBundle!;
    expect([back.candidates[0]!.geometryRef, back.rideRevision]).toEqual([record.geometryRef, opened + 12]);

    // Going back to anything else, or a later edit, is planned as always.
    await ask(opened + 13);
    await ask(opened + 14, opened + 6);
    expect(inner.begin).toHaveBeenCalledTimes(3);
    expect(service.snapshot().committedBundle).toBeNull();
  });

  it("keeps the ride's own line when only its time changes, however often", async () => {
    const { prepared: record } = await prepared();
    const intent = createExploreDerivative(entry(), NOW).intent;
    const inner = idleService();
    const service = withPreparedRoute(inner.service, record);
    const { rideRevision: opened } = record;
    for (const step of [1, 2, 3]) {
      await service.begin({ rideId: record.rideId, rideRevision: opened + step, intent, backTo: opened + step - 1 });
      const bundle = service.snapshot().committedBundle!;
      expect([bundle.candidates[0]!.geometryRef, bundle.rideRevision]).toEqual([record.geometryRef, opened + step]);
    }
    expect(inner.begin).not.toHaveBeenCalled();
  });

  it("shows the surface once the line is measured, and keeps it for the next time it opens", async () => {
    const { prepared: record } = await prepared();
    const local = memoryStorage();
    local.setItem(KEPT_ROUTE_STORAGE_KEY, JSON.stringify(record));
    vi.stubGlobal("window", { localStorage: local, sessionStorage: memoryStorage() });
    try {
      const surfaceMix = { value: { runs: [] }, status: "estimated", confidence: 0.8, provenance: [] } as const;
      const measure = vi.fn(async () => ({ surfaceMix }));
      const store = createPlanningSessionStore({ service: withPreparedRoute(idleService().service, record, { measure }) });
      const evidence = () => store.getState().snapshot.committedBundle?.candidates[0]?.evidence;
      expect(evidence()).toEqual({});
      await vi.waitFor(() => expect(evidence()).toEqual({ surfaceMix }));
      const again = readKeptRoute(record.rideId, { storage: local })!;
      expect(again.evidence).toEqual({ surfaceMix });
      createPlanningSessionStore({ service: withPreparedRoute(idleService().service, again, { measure }) });
      await Promise.resolve();
      expect(measure).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("plans the ride again when its line is no longer on the phone, once, and stops keeping it", async () => {
    const { prepared: record } = await prepared();
    const inner = idleService();
    const diverged = vi.fn();
    const service = withPreparedRoute({ ...inner.service, readGeometry: async () => null }, record, { onDiverged: diverged });
    const attempt = { rideId: record.rideId, rideRevision: record.rideRevision, intent: createExploreDerivative(entry(), NOW).intent };
    await service.begin(attempt);
    expect(inner.begin).not.toHaveBeenCalled();

    expect(await service.readGeometry(record.geometryRef)).toBeNull();
    expect(await service.readGeometry(record.geometryRef)).toBeNull();
    expect(inner.begin).toHaveBeenCalledExactlyOnceWith(attempt);
    expect(diverged).toHaveBeenCalledOnce();
    expectedEmpty(service.snapshot());
  });

  it("keeps answering plainly when no route was prepared", () => {
    const inner = idleService();
    expect(withPreparedRoute(inner.service, null)).toBe(inner.service);
  });

  it("feeds the planner container the prepared answer and its line in the same tick", async () => {
    const { prepared: record } = await prepared();
    const inner = idleService({ kind: "line", coordinates: LINE });
    const store = createPlanningSessionStore({ service: withPreparedRoute(inner.service, record) });

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const state = store.getState();
    expect(state.snapshot.committedBundle?.rideRevision).toBe(record.rideRevision);
    const candidate = state.snapshot.committedBundle?.candidates[0];
    expect(candidate).toBeDefined();
    const line = state.geometry[candidate!.geometryRef];
    expect(line?.kind).toBe("line");
    expect(line?.kind === "line" ? line.coordinates : []).toEqual([...LINE]);
  });
});

function expectedEmpty(snapshot: PlanningSessionSnapshot): void {
  expect(snapshot.lastGoodBundle).toBeNull();
  expect(snapshot.phase).toBe("idle");
}

describe("Explore ride-this session", () => {
  it("says the ride is ready, because an answer is on screen", async () => {
    const { prepared: record } = await prepared();
    const session = preparedRouteSession(record);
    expect(session.phase).toBe("ready");
    expect(session.settledAt).toBe(NOW);
    expect(session.diagnostics).toEqual([]);
  });
});

/**
 * The map card's "Ride this" (first-minute wow, W5) takes the same path: a
 * derivative ride document, the catalog line as its answer, and a one-boot
 * marker so the planner restores the ride the rider just tapped.
 */
describe("the map card's Ride this", () => {
  it("opens the route as its own line and asks the next boot to restore it", async () => {
    const geometryStore = createMemoryGeometryStore();
    const created: { readonly title: string | undefined }[] = [];
    const library = {
      createDerivative: async (
        _kind: "catalog" | "import" | "ride",
        _sourceId: string,
        document: ReturnType<typeof createExploreDerivative>,
        options?: { readonly title?: string },
      ) => {
        created.push({ title: options?.title });
        return document;
      },
    };
    const opened = await openCatalogRide(entry(), library, geometryStore, { now: () => NOW });
    expect(created).toEqual([{ title: "Sample Ridge Loop" }]);
    expect(opened.prepared).toBe(true);

    const storage = memoryStorage();
    markRideToRestore(opened.rideId, { now: () => NOW, storage });
    expect(takeRideToRestore({ now: () => NOW, storage })).toBe(opened.rideId);
    // Read once: a later page load must not keep opening this ride.
    expect(takeRideToRestore({ now: () => NOW, storage })).toBeNull();
  });

  it("still opens a route it cannot hand over as a line", async () => {
    const library = { createDerivative: async (_kind: string, _sourceId: string, document: ReturnType<typeof createExploreDerivative>) => document };
    const opened = await openCatalogRide(entry({ distanceKm: null }), library as never, null, { now: () => NOW });
    expect(opened.prepared).toBe(false);
  });

  it("ignores an expired marker", () => {
    const storage = memoryStorage();
    markRideToRestore("ride_old" as never, { now: () => NOW, storage });
    const later = new Date(Date.parse(NOW) + PREPARED_ROUTE_TTL_MS + 1_000).toISOString();
    expect(takeRideToRestore({ now: () => later, storage })).toBeNull();
  });

  it("reads a catalog route through our own endpoint, and nothing when it cannot", async () => {
    const route = {
      id: "sample-ridge-loop",
      name: "Sample Ridge Loop",
      region: "Demo area",
      summary: "A synthetic route.",
      distanceKm: 27.5,
      geometry: LINE,
      provenance: "synthetic catalog",
    };
    const found = await fetchCatalogRide("sample-ridge-loop", {
      fetch: (async () => Response.json({ route })) as typeof fetch,
    });
    expect(found?.name).toBe("Sample Ridge Loop");
    const missing = await fetchCatalogRide("nope", {
      fetch: (async () => new Response("{}", { status: 404 })) as typeof fetch,
    });
    expect(missing).toBeNull();
  });
});

describe("keepPlannedRoute (reopening the app keeps the ride)", () => {
  const planned = (overrides: Partial<PlanningSessionSnapshot> = {}): PlanningSessionSnapshot => {
    const answer = preparedRouteAnswer({
      version: 1, rideId: "ride-loop" as PreparedRoute["rideId"], rideRevision: 4,
      geometryRef: "geo-planned" as GeometryRef, distanceMeters: 86_000, durationSeconds: 7_860, preparedAt: NOW,
    });
    const candidate = { ...answer.candidates[0]!, provider: { providerId: "graphhopper", profile: "motorcycle_twisty" } };
    const bundle = { ...answer, candidates: [candidate], createdAt: new Date().toISOString() };
    return {
      ...emptyPlanningSession(),
      identity: { rideId: bundle.rideId, rideRevision: 4, planningGeneration: 1 },
      phase: "ready",
      committedBundle: bundle,
      lastGoodBundle: bundle,
      selectedRouteId: bundle.selectedRouteId,
      ...overrides,
    } as PlanningSessionSnapshot;
  };

  it("keeps the settled route so a reload opens the same ride", () => {
    const kept = memoryStorage();
    keepPlannedRoute(planned(), { storage: kept });
    const again = readKeptRoute("ride-loop", { storage: kept });
    expect(again?.geometryRef).toBe("geo-planned");
    expect(again?.rideRevision).toBe(4);
    expect(again?.origin).toBe("planned");
    const reopened = preparedRouteAnswer(again!);
    expect(reopened.candidates[0]?.distanceMeters).toBe(86_000);
  });

  it("plans again once a kept plan is older than six hours", () => {
    const kept = memoryStorage();
    const old = planned();
    const bundle = { ...old.committedBundle!, createdAt: new Date(Date.now() - 7 * 3600_000).toISOString() };
    keepPlannedRoute({ ...old, committedBundle: bundle, lastGoodBundle: bundle }, { storage: kept });
    expect(readKeptRoute("ride-loop", { storage: kept })).toBeNull();
  });

  it("brings the route's warnings back and leaves hikes alone", () => {
    const kept = memoryStorage();
    const base = planned();
    const warning = { id: "w1", code: "road-work", severity: "warning", message: "Road work on PA-61" } as const;
    const withWarning = { ...base.committedBundle!, candidates: [{ ...base.committedBundle!.candidates[0]!, warnings: [warning] }] };
    keepPlannedRoute({ ...base, committedBundle: withWarning, lastGoodBundle: withWarning }, { storage: kept });
    expect(preparedRouteAnswer(readKeptRoute("ride-loop", { storage: kept })!).candidates[0]?.warnings).toEqual([warning]);
    const hikes = memoryStorage();
    const hike = { ...base.committedBundle!, candidates: [{ ...base.committedBundle!.candidates[0]!, provider: { providerId: "graphhopper", profile: "hike" } }] };
    keepPlannedRoute({ ...base, committedBundle: hike, lastGoodBundle: hike }, { storage: hikes });
    expect(hikes.keys()).toHaveLength(0);
  });

  it("keeps the first ride shown for a quick reopen only, until the plan settles", () => {
    const kept = memoryStorage();
    keepPlannedRoute(planned({ phase: "routing-primary" }), { storage: kept });
    expect(kept.keys()).toHaveLength(0);

    const at = (minutes: number, phase: PlanningSessionSnapshot["phase"]): PlanningSessionSnapshot => {
      const session = planned({ phase });
      const bundle = { ...session.committedBundle!, createdAt: new Date(Date.now() - minutes * 60_000).toISOString() };
      return { ...session, committedBundle: bundle, lastGoodBundle: bundle };
    };
    keepPlannedRoute(at(2, "alternatives-loading"), { storage: kept });
    expect(readKeptRoute("ride-loop", { storage: kept })?.geometryRef).toBe("geo-planned");

    const older = memoryStorage();
    keepPlannedRoute(at(20, "alternatives-loading"), { storage: older });
    expect(readKeptRoute("ride-loop", { storage: older })).toBeNull();
    keepPlannedRoute(at(20, "ready"), { storage: older });
    expect(readKeptRoute("ride-loop", { storage: older })?.settled).toBeUndefined();
    expect(readKeptRoute("ride-loop", { storage: older })?.geometryRef).toBe("geo-planned");
  });

  it("never reopens on the old line once a gate is marked closed, or the mark is taken off", () => {
    const device = memoryStorage();
    vi.stubGlobal("window", { localStorage: device, sessionStorage: memoryStorage() });
    try {
      const report: RiderReport = {
        id: "gate", point: { lon: -75.35, lat: 40.6 }, headingDegrees: null, kind: "gate-closed",
        reportedAtMs: Date.now(), expiresAtMs: Date.now() + RIDER_REPORT_LIFETIME_MS,
      };
      keepPlannedRoute(planned());
      expect(readKeptRoute("ride-loop")).not.toBeNull();
      saveRiderReport(report, Date.now());
      expect(readKeptRoute("ride-loop")).toBeNull();
      keepPlannedRoute(planned());
      expect(readKeptRoute("ride-loop")).not.toBeNull();
      deleteRiderReport("gate", Date.now());
      expect(readKeptRoute("ride-loop")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("does not overwrite an Explore line with itself", () => {
    const kept = memoryStorage();
    const session = preparedRouteSession({
      version: 1, rideId: "ride-loop" as PreparedRoute["rideId"], rideRevision: 1,
      geometryRef: "geo-explore" as GeometryRef, distanceMeters: 50_000, durationSeconds: 4_000, preparedAt: NOW,
    });
    keepPlannedRoute(session, { storage: kept });
    expect(kept.keys()).toHaveLength(0);
  });

  it("a reload at the kept revision shows the kept ride and does not plan again", async () => {
    const kept = memoryStorage();
    keepPlannedRoute(planned(), { storage: kept });
    const { service } = idleService();
    const begin = vi.spyOn(service, "begin");
    const wrapped = withPreparedRoute(service, readKeptRoute("ride-loop", { storage: kept }));
    await wrapped.begin({ rideId: "ride-loop" as PreparedRoute["rideId"], rideRevision: 4, intent: {} as never });
    expect(begin).not.toHaveBeenCalled();
    expect(wrapped.snapshot().committedBundle?.candidates[0]?.geometryRef).toBe("geo-planned");
  });
});
