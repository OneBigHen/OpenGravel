import "fake-indexeddb/auto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createRideDocument } from "@/domain/ride/create";
import { createLibraryService } from "@/application/library/library-service";
import { createRideRepository } from "@/infrastructure/storage/ride-repository";
import { VNextDatabase } from "@/infrastructure/storage/db";
import { buildCorridorPackManifest } from "@/domain/offline/capabilities";
import { createIndexedDbGeometryStore } from "@/infrastructure/storage/indexeddb-geometry-store";
import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { createRecordingTelemetry } from "@/domain/recording/telemetry";
import { asRecordingId } from "@/domain/recording/ids";

let sequence = 0;

function database(): VNextDatabase {
  sequence += 1;
  return new VNextDatabase(`opengravel-vnext-library-${sequence}`);
}

const NOW = "2026-09-17T12:00:00.000Z";
const LATER = "2026-09-18T12:00:00.000Z";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LibraryService", () => {
  it("saves a named copy without moving the active draft pointer", async () => {
    const repository = createRideRepository({ database: database() });
    const draft = createRideDocument({ now: NOW });
    await repository.saveRide(draft, { writerToken: "draft" });
    const service = createLibraryService(repository, { now: () => LATER });

    const named = await service.saveNamed(draft, { title: "Pine Barrens Sunday" });

    expect(named.document.rideId).not.toBe(draft.rideId);
    expect(named.document.title).toBe("Pine Barrens Sunday");
    expect(named.savedAt).toBe(LATER);
    expect(await repository.loadDraftPointer()).toMatchObject({ rideId: draft.rideId });
    expect((await service.listRides())[0]).toMatchObject({
      rideId: named.document.rideId,
      title: "Pine Barrens Sunday",
      type: "planned",
      savedAt: LATER,
    });
  });

  it("finds an imported source hash only on saved SwitchBack rides", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });
    const sourceContentHash = "a".repeat(64);
    const switchBack = createRideDocument({
      now: NOW,
      title: "Saved loop",
      provenance: { type: "import", sourceId: "import_switchback", source: "SwitchBack" },
    });
    const otherImport = createRideDocument({
      now: NOW,
      title: "Other source",
      provenance: { type: "import", sourceId: "import_other" },
    });
    const importData = {
      originalRef: "geo_import_hash" as never,
      sourceContentHash,
      tracks: [],
      waypoints: [],
    } as const;
    const otherImportData = { ...importData, sourceContentHash: "b".repeat(64) };

    await service.saveNamed(switchBack, { title: "Saved loop", importData });
    await service.saveNamed(otherImport, { title: "Other source", importData: otherImportData });

    expect(await service.findImportedContentHash(sourceContentHash)).toEqual({ title: "Saved loop" });
    expect(await service.findImportedContentHash("b".repeat(64))).toBeNull();
  });

  it("atomically refuses concurrent saves with the same SwitchBack content hash", async () => {
    const repository = createRideRepository({ database: database() });
    const firstService = createLibraryService(repository, { now: () => LATER });
    const secondService = createLibraryService(repository, { now: () => LATER });
    const importData = {
      originalRef: "geo_import_race" as never,
      sourceContentHash: "c".repeat(64),
      tracks: [],
      waypoints: [],
    } as const;
    const uniqueKey = `switchback-import:${importData.sourceContentHash}`;
    const first = createRideDocument({
      now: NOW,
      title: "First title",
      provenance: { type: "import", sourceId: "import_race_first", source: "SwitchBack" },
    });
    const second = createRideDocument({
      now: NOW,
      title: "Second title",
      provenance: { type: "import", sourceId: "import_race_second", source: "SwitchBack" },
    });

    const results = await Promise.allSettled([
      firstService.saveNamed(first, { title: "First title", importData, uniqueKey }),
      secondService.saveNamed(second, { title: "Second title", importData, uniqueKey }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason)
      .toMatchObject({ name: "UniqueRideAlreadyExistsError" });
    const rows = await repository.listRideRecords();
    expect(rows).toHaveLength(1);
    await firstService.renameRide(rows[0]!.rideId, "Renamed ride");
    expect((await repository.listRideRecords())[0]?.document.title).toBe("Renamed ride");
    await expect(secondService.saveNamed(createRideDocument({ now: LATER }), {
      title: "Retry duplicate",
      importData,
      uniqueKey,
    })).rejects.toMatchObject({ name: "UniqueRideAlreadyExistsError" });
    expect(await repository.listRideRecords()).toHaveLength(1);
  });

  it("persists corridor pack presence with the saved ride and rebinds its ride identity", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });
    const draft = createRideDocument({ now: NOW });
    const pack = buildCorridorPackManifest({
      rideId: draft.rideId,
      routeRevision: draft.revision,
      geometry: [{ lon: -75.5, lat: 40 }, { lon: -75.4, lat: 40 }],
      createdAt: NOW,
    });

    const named = await service.saveNamed(draft, { title: "Packed ride", offlinePack: pack });
    const stored = await repository.loadRideRecord(named.document.rideId);

    expect(stored?.offlinePack).toMatchObject({ rideId: named.document.rideId, routeRevision: draft.revision });
    expect((await service.listRides())[0]).toMatchObject({ offlinePack: "present" });
  });

  it("saves one recorded envelope idempotently and exports its aligned trace", async () => {
    const name = `opengravel-vnext-recorded-library-${crypto.randomUUID()}`;
    const db = new VNextDatabase(name);
    const repository = createRideRepository({ database: db });
    const geometryStore = createIndexedDbGeometryStore({ databaseName: name });
    const service = createLibraryService(repository, { now: () => LATER, geometryStore });
    const input = {
      recordingId: asRecordingId("rec_library-idempotent"),
      coordinates: [
        { lon: -75.5, lat: 40 },
        { lon: -75.4, lat: 40.1 },
        { lon: -75.3, lat: 40.2 },
      ],
      timestamps: [NOW, LATER, "2026-09-19T12:00:00.000Z"],
      summary: { distanceMeters: 20_000, elapsedSeconds: 3_600, movingSeconds: 3_000, pointCount: 3 },
    } as const;

    const first = await service.saveRecorded(input);
    const second = await service.saveRecorded(input);
    const rows = await repository.listRideRecords();
    const listed = await service.listRides({ type: "recorded" });
    const explored = await service.listExploreRides?.();
    const exported = await service.loadExportSource?.(first.rideId);

    expect(second).toEqual(first);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.document.provenance).toEqual({ type: "recorded", sourceId: input.recordingId });
    expect(rows[0]?.recordedTrack?.timestamps).toEqual(input.timestamps);
    expect(listed[0]?.recordedTrack?.previewGeometry).toEqual(input.coordinates);
    expect(explored?.[0]?.geometry).toEqual(input.coordinates);
    expect(explored?.[0]?.riddenAt).toBe(input.timestamps.at(-1));
    expect(exported?.recordedTrack).toEqual({
      coordinates: input.coordinates,
      timestamps: input.timestamps,
      summary: input.summary,
    });
  });

  it("lists a recorded ride by its recap's distance, moving time and town until it is renamed", async () => {
    const name = `opengravel-vnext-recorded-recap-${crypto.randomUUID()}`;
    const repository = createRideRepository({ database: new VNextDatabase(name) });
    const service = createLibraryService(repository, { now: () => LATER, geometryStore: createIndexedDbGeometryStore({ databaseName: name }) });
    const { rideId } = await service.saveRecorded({
      recordingId: asRecordingId("rec_library-recap"),
      coordinates: [{ lon: -75.5, lat: 40 }, { lon: -75.4, lat: 40.1 }],
      timestamps: [NOW, LATER],
      summary: { distanceMeters: 805, elapsedSeconds: 48, movingSeconds: 48, pointCount: 2 },
      recap: {
        town: "Mahoning, PA", road: null, startedAt: NOW, endedAt: LATER, distanceMeters: 640, movingMs: 41_000,
        averageSpeedMps: 15.6, climbMeters: null, surface: { dirtMeters: 0, pavedMeters: 0, unknownMeters: 640, dirtShare: null },
      },
    });

    expect((await service.listRides())[0]).toMatchObject({
      title: "Mahoning, PA", distanceMeters: 640, durationSeconds: 41,
      recordedTrack: { summary: { distanceMeters: 640, movingSeconds: 41, elapsedSeconds: 48 } },
    });
    expect(await service.listRides({ text: "mahoning" })).toHaveLength(1);
    // The file a rider exports keeps the raw track's own totals.
    expect((await service.loadExportSource?.(rideId))?.recordedTrack?.summary.distanceMeters).toBe(805);

    await service.renameRide(rideId, "Sunday test");
    expect((await service.listRides())[0]?.title).toBe("Sunday test");
  });

  it("reports a missing store instead of exporting geometry as if there were none", async () => {
    const repository = createRideRepository({ database: database() });
    const writer = createLibraryService(repository, { now: () => LATER });
    const importData = {
      originalRef: "geo_original_missing-store" as never,
      tracks: [{
        name: "Planned",
        segments: [{ geometryRef: "geo_missing-store" as never, timestamps: [null, null], elevation: [null, null] }],
      }],
      waypoints: [],
    } as const;
    const named = await writer.saveNamed(createRideDocument({ now: NOW }), {
      title: "Imported without stores",
      importData,
      originalsRef: importData.originalRef,
    });

    const withoutStores = createLibraryService(repository, { now: () => LATER });

    await expect(withoutStores.loadExportSource(named.document.rideId)).rejects.toThrow(
      "Imported ride geometry storage is unavailable.",
    );
  });

  it("renames, filters, and deletes a named ride without touching another record", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });
    const first = await service.saveNamed(createRideDocument({ now: NOW }), {
      title: "Pine Loop",
    });
    const second = await service.saveNamed(createRideDocument({ now: LATER }), {
      title: "River Road",
    });

    await service.renameRide(first.document.rideId, "Pine Loop Renamed");
    expect(
      await service.listRides({ text: "renamed", dateRange: { from: LATER, to: LATER } }),
    ).toHaveLength(1);

    await service.deleteRide(first.document.rideId);
    expect(await repository.loadRide(second.document.rideId)).toMatchObject({
      ok: true,
      document: second.document,
    });
    expect(await repository.loadRide(first.document.rideId)).toBeNull();
  });

  it("creates a derivative with provenance and leaves its source untouched", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });
    const source = createRideDocument({
      now: NOW,
      provenance: { type: "catalog", sourceId: "catalog-7" },
      title: "Catalog source",
    });
    const named = await service.saveNamed(source, { title: "Catalog source" });
    const before = await repository.loadRide(named.document.rideId);

    const derivative = await service.createDerivative(
      "catalog",
      named.document.rideId,
      named.document,
    );

    expect(derivative.rideId).not.toBe(named.document.rideId);
    expect(derivative.provenance).toEqual({
      type: "catalog",
      sourceId: named.document.rideId,
    });
    expect(await repository.loadRide(named.document.rideId)).toEqual(before);
    expect(await repository.loadDraftPointer()).toMatchObject({ rideId: derivative.rideId });
  });

  it("refuses to delete a catalog source while allowing its derivative", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });
    const sourceDocument = createRideDocument({
      now: NOW,
      provenance: { type: "catalog", sourceId: "catalog-source" },
      title: "Protected source",
    });
    await repository.saveLibraryRide(sourceDocument, {
      writerToken: "catalog",
      savedAt: NOW,
    });

    await expect(service.deleteRide(sourceDocument.rideId)).rejects.toThrow(
      "Catalog source rides cannot be deleted",
    );
  });
});


describe("Free Ride summaries", () => {
  it("saves folded metrics and accepted plan lines once, without claiming a recorded track", async () => {
    const db = database();
    const repository = createRideRepository({ database: db });
    const geometryStore = createIndexedDbGeometryStore({ databaseName: db.name });
    const service = createLibraryService(repository, { geometryStore, now: () => LATER });
    const draft = createRideDocument({ now: NOW });
    const line = [{ lon: -75.5, lat: 40 }, { lon: -75.4, lat: 40.1 }];
    const geometry = await geometryStore.put({ kind: "line", coordinates: line }, { kind: "route", now: NOW });
    const accumulator = createRecordingTelemetry();
    for (let i = 0; i < 12; i += 1) accumulator.add({ coordinate: { lon: -75.5 + i * 0.0002, lat: 40 }, accuracyMeters: 5, observedAt: new Date(Date.parse(NOW) + i * 1000).toISOString(), speedMps: 17, altitudeMeters: 100 + i * 3, altitudeAccuracyMeters: 3 });
    const telemetry = accumulator.snapshot();
    expect(telemetry.acceptedDistanceMeters).toBeGreaterThan(0);
    expect(telemetry.elevation.gainMeters).toBeGreaterThan(0);
    const input = { document: draft, sessionId: "sess_summary", telemetry, acceptedGeometryRefs: [geometry.geometryRef] };
    const rideId = await service.saveFreeRideSummary(input);
    expect(await service.saveFreeRideSummary(input)).toBe(rideId);
    expect(await service.listRides()).toHaveLength(1);
    expect(await repository.loadRideRecord(rideId)).toMatchObject({ freeRideSummary: { telemetry, acceptedGeometryRefs: [geometry.geometryRef] } });
    expect((await service.listRides())[0]).toMatchObject({ distanceMeters: telemetry.acceptedDistanceMeters, durationSeconds: telemetry.movingMs / 1000, mapPreview: { line }, exportCapabilities: { recordedRide: false } });
    expect((await service.loadExportSource(rideId)).recordedTrack).toBeNull();
    expect((await service.listExploreRides())[0]?.geometry).toEqual([]);
    await service.renameRide(rideId, "Sunday wandering");
    expect((await repository.loadRideRecord(rideId))?.freeRideSummary?.telemetry).toEqual(telemetry);
    await repository.sweepUnreferencedGeometry();
    expect(await geometryStore.get(geometry.geometryRef)).not.toBeNull();
    db.close();
  });
});


it("does not let a malformed Free Ride summary break My rides", async () => {
  const db = database();
  const repository = createRideRepository({ database: db });
  const service = createLibraryService(repository);
  const saved = await service.saveNamed(createRideDocument({ now: NOW }), { title: "Broken summary" });
  const record = (await repository.loadRideRecord(saved.document.rideId))!;
  await db.rides.put({ ...record, freeRideSummary: { telemetry: null, acceptedGeometryRefs: null } } as never);
  await expect(service.listRides()).resolves.toEqual([]);
  db.close();
});
describe("LibraryService planned-route geometry", () => {
  const geometry = [
    { lon: -75.5, lat: 40 },
    { lon: -75.4, lat: 40.1 },
    { lon: -75.3, lat: 40.2 },
  ] as const;

  it("saves the selected route line so My rides can export it later", async () => {
    const name = `opengravel-vnext-planned-route-${crypto.randomUUID()}`;
    const db = new VNextDatabase(name);
    const repository = createRideRepository({ database: db });
    const geometryStore = createIndexedDbGeometryStore({ databaseName: name });
    const service = createLibraryService(repository, { now: () => LATER, geometryStore });

    const named = await service.saveNamed(createRideDocument({ now: NOW }), {
      title: "Pine Barrens Sunday",
      plannedRoute: { geometry },
    });

    const [listed] = await service.listRides();
    const exported = await service.loadExportSource(named.document.rideId);

    expect(listed?.exportCapabilities?.plannedRoute).toBe(true);
    expect(exported.plannedRoute?.geometry).toEqual(geometry);
    expect(listed?.mapPreview?.line.length).toBeGreaterThan(1);
  });

  it("keeps the planned route through a rename and a geometry sweep", async () => {
    const name = `opengravel-vnext-planned-route-sweep-${crypto.randomUUID()}`;
    const db = new VNextDatabase(name);
    const repository = createRideRepository({ database: db });
    const geometryStore = createIndexedDbGeometryStore({ databaseName: name });
    const service = createLibraryService(repository, { now: () => LATER, geometryStore });

    const named = await service.saveNamed(createRideDocument({ now: NOW }), {
      title: "Pine Loop",
      plannedRoute: { geometry },
    });
    await service.renameRide(named.document.rideId, "Pine Loop Renamed");
    await repository.sweepUnreferencedGeometry();

    const exported = await service.loadExportSource(named.document.rideId);
    expect(exported.title).toBe("Pine Loop Renamed");
    expect(exported.plannedRoute?.geometry).toEqual(geometry);
  });

  it("rebuilds planned-route waypoints from the ride intent", async () => {
    const name = `opengravel-vnext-planned-route-waypoints-${crypto.randomUUID()}`;
    const db = new VNextDatabase(name);
    const repository = createRideRepository({ database: db });
    const geometryStore = createIndexedDbGeometryStore({ databaseName: name });
    const service = createLibraryService(repository, { now: () => LATER, geometryStore });
    const base = createRideDocument({ now: NOW });
    const document = {
      ...base,
      intent: {
        ...base.intent,
        start: {
          id: "pt_start" as never,
          kind: "start" as const,
          coordinate: geometry[0],
          label: "Ranger station",
          provenance: { type: "search" as const, provider: "test", query: "ranger" },
        },
        stops: [{
          id: "stop_fuel" as never,
          kind: "stop" as const,
          coordinate: geometry[1],
          label: "Fuel",
          provenance: { type: "search" as const, provider: "test", query: "fuel" },
        }],
        finish: {
          id: "pt_finish" as never,
          kind: "finish" as const,
          coordinate: geometry[2],
          provenance: { type: "map" as const, selectedAt: NOW },
        },
      },
    };

    const named = await service.saveNamed(document, { title: "Waypoint ride", plannedRoute: { geometry } });
    const exported = await service.loadExportSource(named.document.rideId);

    expect(exported.plannedRoute?.waypoints).toEqual([
      { name: "Ranger station", coordinate: geometry[0] },
      { name: "Fuel", coordinate: geometry[1] },
      { name: null, coordinate: geometry[2] },
    ]);
  });

  it("reports missing planned-route storage instead of pretending there is no line", async () => {
    const name = `opengravel-vnext-planned-route-no-store-${crypto.randomUUID()}`;
    const db = new VNextDatabase(name);
    const repository = createRideRepository({ database: db });
    const geometryStore = createIndexedDbGeometryStore({ databaseName: name });
    const writer = createLibraryService(repository, { now: () => LATER, geometryStore });
    const named = await writer.saveNamed(createRideDocument({ now: NOW }), {
      title: "Stored line",
      plannedRoute: { geometry },
    });

    const withoutStore = createLibraryService(repository, { now: () => LATER });
    await expect(withoutStore.loadExportSource(named.document.rideId)).rejects.toThrow(
      "Planned route geometry storage is unavailable.",
    );
  });

  it("refuses a planned route shorter than two points", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });

    await expect(service.saveNamed(createRideDocument({ now: NOW }), {
      title: "No line",
      plannedRoute: { geometry: [{ lon: -75, lat: 40 }] },
    })).rejects.toThrow(/at least two/i);
  });

  it("keeps older rows without a planned route readable", async () => {
    const repository = createRideRepository({ database: database() });
    const service = createLibraryService(repository, { now: () => LATER });
    const named = await service.saveNamed(createRideDocument({ now: NOW }), { title: "Old row" });

    const record = await repository.loadRideRecord(named.document.rideId);
    const [listed] = await service.listRides();

    expect(record?.plannedRoute).toBeUndefined();
    expect(listed?.exportCapabilities?.plannedRoute).toBe(false);
    expect(listed?.title).toBe("Old row");
  });

  describe("opening a saved ride (R3-1, saved means exact)", () => {
    const LINE = [
      { lon: -77.9, lat: 40.7 },
      { lon: -77.85, lat: 40.75 },
      { lon: -77.8, lat: 40.7 },
      { lon: -77.9, lat: 40.701 },
    ];
    const surfaceMix = {
      value: { pavedMeters: 30_000, gravelMeters: 20_000, dirtMeters: 3_000, unknownMeters: 0, runs: [[30_000, "paved"], [23_000, "gravel"]] },
      status: "known",
      confidence: 0.9,
      provenance: [{ id: "graphhopper", label: "Road data", category: "routing" }],
    } as const;
    const closures = {
      value: 0,
      status: "known",
      confidence: 1,
      provenance: [{ id: "511pa", label: "511PA", category: "other", observedAt: NOW }],
    } as const;

    it("opens on the stored line with the saved card's numbers and lasting facts", async () => {
      const repository = createRideRepository({ database: database() });
      const geometryStore = createMemoryGeometryStore();
      const service = createLibraryService(repository, { now: () => LATER, geometryStore });
      const named = await service.saveNamed(createRideDocument({ now: NOW, title: "Rothrock loop" }), {
        title: "Rothrock loop",
        bundleSummary: { distanceMeters: 85_295, durationSeconds: 7_920 },
        plannedRoute: {
          geometry: LINE,
          distanceMeters: 85_295,
          durationSeconds: 7_920,
          evidence: { surfaceMix, closures } as never,
          instructions: [{ text: "Turn left", distanceMeters: 100, durationSeconds: 10, type: "turn", maneuver: "left" }],
        },
      });

      const opened = await service.openSavedRide(named.document.rideId);

      expect(opened.lineMissing).toBe(false);
      expect(opened.document.rideId).not.toBe(named.document.rideId);
      expect(opened.document.title).toBe("Rothrock loop");
      expect(opened.line).toMatchObject({
        origin: "saved",
        geometry: LINE,
        distanceMeters: 85_295,
        durationSeconds: 7_920,
        instructions: [{ text: "Turn left" }],
      });
      expect(opened.line?.evidence["surfaceMix"]).toEqual(surfaceMix);
      // A closure check belongs to the day it was asked: never kept as if current.
      expect(opened.line?.evidence["closures"]).toBeUndefined();
    });

    it("says the line was not stored for a planned ride saved without one", async () => {
      const repository = createRideRepository({ database: database() });
      const geometryStore = createMemoryGeometryStore();
      const service = createLibraryService(repository, { now: () => LATER, geometryStore });
      const named = await service.saveNamed(createRideDocument({ now: NOW }), { title: "Old row" });

      const opened = await service.openSavedRide(named.document.rideId);

      expect(opened.line).toBeNull();
      expect(opened.lineMissing).toBe(true);
    });

    it("opens a ridden ride to ride again: its own trace, without the dots of a stop", async () => {
      const repository = createRideRepository({ database: database() });
      const service = createLibraryService(repository, { now: () => LATER, geometryStore: createMemoryGeometryStore() });
      const stop = { lon: -75.2, lat: 40.2 };
      const trace = [{ lon: -75.1, lat: 40.18 }, stop, { lon: stop.lon + 2e-5, lat: stop.lat }, stop, { lon: -75.3, lat: 40.3 }];
      const saved = await service.saveRecorded({
        recordingId: "rec_again" as never,
        coordinates: trace,
        timestamps: trace.map((_, index) => `2026-07-22T10:0${index}:00.000Z`),
        summary: { distanceMeters: 21_000, elapsedSeconds: 1_500, movingSeconds: 1_200, pointCount: trace.length },
      });

      const opened = await service.openSavedRide(saved.rideId);

      expect(opened.document.rideId).not.toBe(saved.rideId);
      expect(opened.line).toMatchObject({ origin: "import", geometry: [trace[0], stop, trace[4]], durationSeconds: 1_200 });
      expect(opened.document.intent.start?.coordinate).toEqual(trace[0]);
      expect(opened.document.intent.finish?.coordinate).toEqual(trace[4]);
      // The recording itself is proof of a ride: riding it again never touches it.
      expect((await repository.loadRideRecord(saved.rideId))?.recordedTrack?.summary.pointCount).toBe(trace.length);
    });

    const recorded = async (trace: readonly { readonly lon: number; readonly lat: number }[]) => {
      const repository = createRideRepository({ database: database() });
      const geometryStore = createMemoryGeometryStore();
      const service = createLibraryService(repository, { now: () => LATER, geometryStore });
      const saved = await service.saveRecorded({
        recordingId: "rec_short" as never,
        coordinates: trace,
        timestamps: trace.map((_, index) => `2026-07-22T10:0${index}:00.000Z`),
        summary: { distanceMeters: 5, elapsedSeconds: 60, movingSeconds: 10, pointCount: trace.length },
      });
      return { repository, geometryStore, service, saved };
    };

    it("a ridden ride ends where the rider did, even when the last bit is 4 metres", async () => {
      const trace = [{ lon: -75.1, lat: 40.18 }, { lon: -75.2, lat: 40.2 }, { lon: -75.2 + 5e-5, lat: 40.2 }];
      const { service, saved } = await recorded(trace);
      const opened = await service.openSavedRide(saved.rideId);
      expect(opened.line?.geometry).toEqual(trace);
      expect(opened.document.intent.finish?.coordinate).toEqual(trace[2]);
    });

    it("a 4-metre recording says why it can't be ridden again, and nothing new becomes the draft", async () => {
      const { repository, service, saved } = await recorded([{ lon: -75.1, lat: 40.18 }, { lon: -75.1 + 5e-5, lat: 40.18 }]);
      const saves = vi.spyOn(repository, "saveRide");
      await expect(service.openSavedRide(saved.rideId)).rejects.toThrow("too short to ride again");
      expect(saves).not.toHaveBeenCalled();
      expect((await repository.loadRideRecord(saved.rideId))?.recordedTrack).toBeDefined();
    });

    it("a recording whose track is gone says so, and nothing new becomes the draft", async () => {
      const { repository, geometryStore, service, saved } = await recorded([{ lon: -75.1, lat: 40.18 }, { lon: -75.2, lat: 40.2 }]);
      vi.spyOn(geometryStore, "get").mockResolvedValue(null);
      const saves = vi.spyOn(repository, "saveRide");
      await expect(service.openSavedRide(saved.rideId)).rejects.toThrow("not on this phone");
      expect(saves).not.toHaveBeenCalled();
    });

    it("opens an imported loop track as its own line, as a loop from its start", async () => {
      const repository = createRideRepository({ database: database() });
      const geometryStore = createMemoryGeometryStore();
      const service = createLibraryService(repository, { now: () => LATER, geometryStore });
      const stored = await geometryStore.put({ kind: "line", coordinates: LINE }, { kind: "import-track", now: NOW });
      const base = createRideDocument({ now: NOW, title: "Imported loop", provenance: { type: "import", sourceId: "import_loop" } });
      const start = { id: "pt_start" as never, kind: "start" as const, coordinate: LINE[0]!, provenance: { type: "import" as const, sourceId: "import_loop" } };
      const finish = { ...start, id: "pt_finish" as never, kind: "finish" as const, coordinate: LINE.at(-1)! };
      const document = { ...base, intent: { ...base.intent, start, finish } };
      const named = await service.saveNamed(document, {
        title: "Imported loop",
        importData: {
          originalRef: "geo_original_loop" as never,
          tracks: [{ name: "Loop", segments: [{ geometryRef: stored.geometryRef, timestamps: [null, null, null, null], elevation: [null, null, null, null] }] }],
          waypoints: [],
        },
        bundleSummary: { distanceMeters: 12_000 },
      });

      const opened = await service.openSavedRide(named.document.rideId);

      expect(opened.line).toMatchObject({ origin: "import", geometry: LINE, distanceMeters: 12_000, durationSeconds: null });
      expect(opened.document.intent.shape).toBe("loop");
      expect(opened.document.intent.finish).toBeNull();
      expect(opened.document.intent.start?.coordinate).toEqual(LINE[0]);
      expect(opened.lineMissing).toBe(false);
    });
  });
});
