/**
 * The ride-document container (02-ARCHITECTURE-CONTRACT §5, §8).
 *
 * The container has exactly one mutation path — `dispatch(command)` → the domain
 * reducer — and these tests pin the three things that goes wrong: a stale
 * command must not move the document, a no-op must not bump the revision, and
 * the store must not hand out a raw setter.
 */

import { describe, expect, it, vi } from "vitest";

import { createRideDocument, defaultRideIntent } from "@/domain/ride/create";
import { newRideId, newPointId, type PointId } from "@/domain/ride/ids";
import type { RideCommand } from "@/domain/ride/commands";
import type { Coordinate, RideDocument, RidePoint } from "@/domain/ride/types";
import {
  createRideDocumentStore,
  bikeCommand,
  directionsCommand, surpriseLoopCommand, roadCharacterCommand, surfacePreferenceCommand,
  placeFinishCommand,
  placeStartCommand,
  clearRideCommand,
} from "@/ui/stores/ride-document-store";

const FIXED = "2026-09-17T00:00:00.000Z";
const now = (): string => FIXED;
const ORIGIN: Coordinate = { lon: -75.2, lat: 39.95 };
const DESTINATION: Coordinate = { lon: -74.8, lat: 40.2 };

describe("bike command builder", () => {
  it("switches the ride snapshot with one undoable command", () => {
    const store = createRideDocumentStore({ now });
    const snapshot = { ...store.getState().document.intent.bike, bikeId: "bike_short", fuelRangeMiles: 60, reserveMiles: 10 };
    const result = store.getState().dispatch(bikeCommand(store.getState().document, snapshot));
    expect(result.outcome).toBe("applied");
    expect(store.getState().document.intent.bike).toEqual(snapshot);
    expect(store.getState().document.history.entries.at(-1)?.label).toBe("Change bike");
  });
});

function endpoint(id: string, kind: "start" | "finish", coordinate: Coordinate): RidePoint {
  return {
    id: id as PointId,
    kind,
    coordinate,
    provenance: { type: "search", provider: "test", query: "x" },
  };
}

describe("createRideDocumentStore", () => {
  it("builds ride.create with the client active-bike snapshot lazily", () => {
    const bike = { ...defaultRideIntent().bike, bikeId: "bike_active", fuelRangeMiles: 60, reserveMiles: 10 };
    const newRideBike = vi.fn(() => bike);
    const store = createRideDocumentStore({ newRideBike, now });
    expect(newRideBike).not.toHaveBeenCalled();
    const document = store.getState().document;
    const result = store.getState().dispatch({
      type: "ride.create",
      commandId: "cmd_new_ride" as RideCommand["commandId"],
      rideId: document.rideId,
      baseRevision: document.revision,
      source: "rider",
      label: "New ride",
    });
    expect(result.outcome).toBe("applied");
    expect(newRideBike).toHaveBeenCalledOnce();
    expect(store.getState().document.intent.bike).toEqual(bike);
  });

  it("does not read the active bike while building ride.create on the server", () => {
    vi.stubGlobal("window", undefined);
    try {
      const bike = { ...defaultRideIntent().bike, bikeId: "bike_active" };
      const newRideBike = vi.fn(() => bike);
      const store = createRideDocumentStore({ newRideBike, now });
      const document = store.getState().document;

      store.getState().dispatch({
        type: "ride.create",
        commandId: "cmd_server_new_ride" as RideCommand["commandId"],
        rideId: document.rideId,
        baseRevision: document.revision,
        source: "rider",
        label: "New ride",
      });

      expect(newRideBike).not.toHaveBeenCalled();
      expect(store.getState().document.intent.bike).toEqual(defaultRideIntent().bike);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("seeds an untouched draft with the active bike when no durable draft exists", async () => {
    const seed = createRideDocument({ now: now() });
    const bike = { ...defaultRideIntent().bike, bikeId: "bike_active", fuelRangeMiles: 60, reserveMiles: 10 };
    const newRideBike = vi.fn(() => bike);
    const repository = {
      saveRide: vi.fn().mockResolvedValue({ ok: true }),
      loadDraftPointer: vi.fn().mockResolvedValue(null),
      loadRide: vi.fn(),
      deleteRide: vi.fn(),
    };
    const bootstrapPointer = {
      read: vi.fn(() => ({ status: "absent" as const })),
      write: vi.fn(),
      invalidate: vi.fn(),
    };
    const store = createRideDocumentStore({ document: seed, repository, bootstrapPointer, newRideBike, now });

    expect(newRideBike).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(store.getState().document.intent.bike).toEqual(bike));
    expect(store.getState().document).not.toBe(seed);
    expect(store.getState().document.revision).toBe(0);
    expect(store.getState().document.history.entries).toEqual([]);
    expect(newRideBike).toHaveBeenCalledOnce();
  });

  it("names a ride opened from My rides instead of calling it a restored draft (R3-1)", async () => {
    const opened = createRideDocument({ now: now(), title: "Rothrock loop" });
    const repository = {
      saveRide: vi.fn().mockResolvedValue({ ok: true }),
      loadDraftPointer: vi.fn().mockResolvedValue(null),
      loadRide: vi.fn().mockResolvedValue({ ok: true, document: opened }),
      deleteRide: vi.fn(),
    };

    const named = createRideDocumentStore({ document: createRideDocument({ now: now() }), repository, now, restoreRideId: opened.rideId });
    await vi.waitFor(() => expect(named.getState().document.rideId).toBe(opened.rideId));
    expect(named.getState().restoreStatus.message).toBe("Opened “Rothrock loop”");

    const replanned = createRideDocumentStore({
      document: createRideDocument({ now: now() }),
      repository,
      now,
      restoreRideId: opened.rideId,
      restoreMessage: "Planned again: the saved line was not stored.",
    });
    await vi.waitFor(() => expect(replanned.getState().document.rideId).toBe(opened.rideId));
    expect(replanned.getState().restoreStatus.message).toBe("Planned again: the saved line was not stored.");
  });

  it("restores the persisted draft with its own bike snapshot", async () => {
    const savedBike = { ...defaultRideIntent().bike, bikeId: "bike_saved", fuelRangeMiles: 230, reserveMiles: 20 };
    const saved = createRideDocument({ now: now(), bike: savedBike });
    const seeded = createRideDocument({
      now: now(),
      bike: { ...defaultRideIntent().bike, bikeId: "bike_active", fuelRangeMiles: 60 },
    });
    const repository = {
      saveRide: vi.fn().mockResolvedValue({ ok: true }),
      loadDraftPointer: vi.fn().mockResolvedValue({
        id: "active" as const,
        rideId: saved.rideId,
        updatedAt: saved.updatedAt,
      }),
      loadRide: vi.fn().mockResolvedValue({ ok: true, document: saved }),
      deleteRide: vi.fn(),
    };

    const store = createRideDocumentStore({ document: seeded, repository, now });

    await vi.waitFor(() => expect(store.getState().document.rideId).toBe(saved.rideId));
    expect(store.getState().document.intent.bike).toEqual(savedBike);
    expect(store.getState().restoreStatus.message).toBe("Restored your ride");
  });

  it("bumps the document revision for an applied command", () => {
    const store = createRideDocumentStore({ now });
    const before = store.getState().document;

    const result = store.getState().dispatch(placeStartCommand(before, ORIGIN, now));

    expect(result.outcome).toBe("applied");
    const after = store.getState().document;
    expect(after.revision).toBe(before.revision + 1);
    expect(after.intent.start?.coordinate).toEqual(ORIGIN);
    expect(store.getState().lastResult).toEqual(result);
  });

  it("refuses a stale command and leaves the document where it was", () => {
    const store = createRideDocumentStore({ now });
    const applied = store.getState().document;
    const stale = placeStartCommand(applied, ORIGIN, now);
    store.getState().dispatch(stale);
    const current = store.getState().document;

    // The same command replayed at a newer revision is stale.
    const result = store.getState().dispatch(stale);

    expect(result.outcome).toBe("stale");
    expect(store.getState().document).toBe(current);
    expect(store.getState().document.revision).toBe(1);
  });

  it("does not bump the revision for a no-op", () => {
    const store = createRideDocumentStore({ now });
    const document = store.getState().document;
    const command: RideCommand = {
      type: "ride.create",
      commandId: "cmd_test" as RideCommand["commandId"],
      rideId: document.rideId,
      baseRevision: document.revision,
      source: "rider",
      label: "New ride",
    };

    const result = store.getState().dispatch(command);

    expect(result.outcome).toBe("noop");
    expect(store.getState().document.revision).toBe(document.revision);
  });

  it("surfaces an invalid command without moving the document", () => {
    const store = createRideDocumentStore({ now });
    const document = store.getState().document;
    const command: RideCommand = {
      type: "start.set",
      commandId: "cmd_bad" as RideCommand["commandId"],
      rideId: newRideId(),
      baseRevision: document.revision,
      source: "map",
      label: "Set start",
      point: endpoint("pt_other", "start", ORIGIN),
    };

    const result = store.getState().dispatch(command);

    expect(result.outcome).toBe("invalid");
    expect(store.getState().document).toBe(document);
  });

  it("places a start and a destination as ordinary map-authored commands", () => {
    const store = createRideDocumentStore({ now });
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(
      placeFinishCommand(store.getState().document, DESTINATION, now),
    );

    const { intent } = store.getState().document;
    expect(intent.start?.provenance).toEqual({ type: "map", selectedAt: FIXED });
    expect(intent.finish?.coordinate).toEqual(DESTINATION);
    expect(intent.start?.id).not.toBe(intent.finish?.id);
  });

  it("exposes no raw setter", () => {
    const store = createRideDocumentStore({ now });

    expect(Object.keys(store).sort()).toEqual([
      "getInitialState",
      "getState",
      "subscribe",
    ]);
    expect(store.getState().dispatch).toBeTypeOf("function");
    expect(store.getState().document.intent).toEqual(defaultRideIntent());
  });

  it("notifies subscribers once per applied command", () => {
    const store = createRideDocumentStore({ now });
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    store.getState().dispatch(
      placeStartCommand(store.getState().document, ORIGIN, now),
    );
    unsubscribe();

    expect(notifications).toBe(1);
  });

  it("mints a fresh point id per placement, never reusing one", () => {
    const store = createRideDocumentStore({ now });
    const first = placeStartCommand(store.getState().document, ORIGIN, now);
    const second = placeStartCommand(store.getState().document, ORIGIN, now);

    expect(newPointId()).not.toBe(first.point.id);
    expect(first.point.id).not.toBe(second.point.id);
  });
});

it("authors a GPS Surprise in one revision while keeping the rider's settings", () => {
  const store = createRideDocumentStore({ now });
  store.getState().dispatch(roadCharacterCommand(store.getState().document, "curvy"));
  store.getState().dispatch(surfacePreferenceCommand(store.getState().document, "pavement"));
  const previous = store.getState().document;
  const command = surpriseLoopCommand(previous, { coordinate: ORIGIN, accuracyMeters: 10, observedAt: FIXED },
    { heading: "east", targetMinutes: 40, toleranceMinutes: 5 });
  expect(store.getState().dispatch(command).outcome).toBe("applied");
  const { intent, revision } = store.getState().document;
  expect(revision).toBe(previous.revision + 1);
  expect(intent).toMatchObject({ shape: "loop", loopHeading: "east", start: { coordinate: ORIGIN, provenance: { type: "gps" } },
    time: { kind: "budget", targetMinutes: 40, toleranceMinutes: 5 }, roadCharacter: "curvy", surface: previous.intent.surface });
});

describe("Clear route takes the ride's name with it", () => {
  it("drops a named ride's name, Undo clear brings it back and Redo drops it again", () => {
    // QA 2026-12-15: close NightRide 2.0, plan a 1 h loop from home, and the
    // new loop was still called "NightRide 2.0".
    const named = { ...createRideDocument({ now: FIXED }), title: "NightRide 2.0" };
    const store = createRideDocumentStore({ now, document: named });
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(placeFinishCommand(store.getState().document, DESTINATION, now));
    expect(store.getState().document.title).toBe("NightRide 2.0");

    const cleared = store.getState().dispatch(clearRideCommand(store.getState().document));
    expect(cleared.outcome).toBe("applied");
    expect(store.getState().document.title).toBeNull();

    expect(store.getState().undo()?.label).toBe("Clear route");
    expect(store.getState().document.title).toBe("NightRide 2.0");
    expect(store.getState().document.intent.finish).not.toBeNull();

    store.getState().redo();
    expect(store.getState().document.title).toBeNull();
  });

  it("never hands one ride's name to another ride's Undo clear", () => {
    const named = { ...createRideDocument({ now: FIXED }), title: "NightRide 2.0" };
    const store = createRideDocumentStore({ now, document: named });
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(placeFinishCommand(store.getState().document, DESTINATION, now));
    store.getState().dispatch(clearRideCommand(store.getState().document));
    // A new, unnamed ride, cleared too.
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(placeFinishCommand(store.getState().document, DESTINATION, now));
    store.getState().dispatch(clearRideCommand(store.getState().document));

    store.getState().undo();
    expect(store.getState().document.title).toBeNull();
  });

  it.each([
    ["a new loop", (ride: RideDocument) => surpriseLoopCommand(ride, { coordinate: ORIGIN, accuracyMeters: 10, observedAt: FIXED }, { heading: "north", targetMinutes: 120, toleranceMinutes: 20 })],
    ["directions somewhere else", (ride: RideDocument) => directionsCommand(ride, { label: "Jim Thorpe", coordinate: DESTINATION, provider: "test" }, { coordinate: ORIGIN, accuracyMeters: 10, observedAt: FIXED })],
  ])("%s does not keep the old ride's name, and Undo brings the ride back named", (_what, replace) => {
    // QA 2026-12-22: a loop asked for over "Lunch Run to Hermy's" was still called that.
    const store = createRideDocumentStore({ now, document: { ...createRideDocument({ now: FIXED }), title: "Lunch Run" } });
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(replace(store.getState().document));
    expect(store.getState().document.title).toBeNull();
    store.getState().undo();
    expect(store.getState().document.title).toBe("Lunch Run");
  });

  it("a new ride planned over one that is still open is its own ride, and Undo and Redo cross between the two", () => {
    // QA 2026-12-22: the new loop said Resume and was added to the open ride's recording.
    const open = { ...createRideDocument({ now: FIXED }), title: "Lunch Run" };
    const store = createRideDocumentStore({ now, document: open, openRideId: () => open.rideId });
    const loop = (minutes: number): void => { store.getState().dispatch(surpriseLoopCommand(store.getState().document, { coordinate: ORIGIN, accuracyMeters: 10, observedAt: FIXED }, { heading: "north", targetMinutes: minutes, toleranceMinutes: 20 })); };
    // An edit is still the same ride.
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    expect(store.getState().document.rideId).toBe(open.rideId);

    loop(120);
    const first = store.getState().document.rideId;
    expect(first).not.toBe(open.rideId);
    // The new ride is not the open one, so replacing it again keeps its id.
    loop(180);
    expect(store.getState().document.rideId).toBe(first);

    store.getState().undo();
    expect(store.getState().document.rideId).toBe(first);
    store.getState().undo();
    expect([store.getState().document.rideId, store.getState().document.title]).toEqual([open.rideId, "Lunch Run"]);
    store.getState().redo();
    expect([store.getState().document.rideId, store.getState().document.title]).toEqual([first, null]);
  });

  it("keeps a ride's identity when nothing is open", () => {
    const store = createRideDocumentStore({ now, openRideId: () => null });
    const { rideId } = store.getState().document;
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(clearRideCommand(store.getState().document));
    expect(store.getState().document.rideId).toBe(rideId);
  });

  it("stores nothing while saving is held, and the ride as it then is once let go", async () => {
    // A page iOS closed with the pen out came back on another ride: the blank map under the drawing had been saved.
    vi.useFakeTimers();
    try {
      const saveRide = vi.fn<(ride: RideDocument) => Promise<{ ok: true; savedAt: string }>>(async () => ({ ok: true, savedAt: FIXED }));
      const repository = { saveRide, loadDraftPointer: vi.fn(async () => null), loadRide: vi.fn(async () => null), deleteRide: vi.fn() } as unknown as NonNullable<Parameters<typeof createRideDocumentStore>[0]>["repository"];
      const store = createRideDocumentStore({ document: createRideDocument({ now: FIXED }), repository, now });
      await vi.advanceTimersByTimeAsync(10);
      const saved = (): RideDocument | undefined => saveRide.mock.calls.at(-1)?.[0];
      store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
      store.getState().holdSaving(true);
      store.getState().dispatch(clearRideCommand(store.getState().document));
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(saved()?.intent.start?.coordinate).toEqual(ORIGIN);

      store.getState().dispatch(placeStartCommand(store.getState().document, DESTINATION, now));
      store.getState().holdSaving(false);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(saved()?.intent.start?.coordinate).toEqual(DESTINATION);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves an unnamed ride unnamed", () => {
    const store = createRideDocumentStore({ now });
    store.getState().dispatch(placeStartCommand(store.getState().document, ORIGIN, now));
    store.getState().dispatch(clearRideCommand(store.getState().document));
    store.getState().undo();
    expect(store.getState().document.title).toBeNull();
  });
});
