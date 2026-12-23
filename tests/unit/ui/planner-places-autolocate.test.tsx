import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";

import type { PositionSource } from "@/application/ride-session/position-pipeline";
import { createGarage, snapshotOf } from "@/application/garage/garage-model";
import { createRideDocument } from "@/domain/ride/create";
import { usePlannerPlaces } from "@/ui/planner/usePlannerPlaces";
import { createPlannerUiStore } from "@/ui/stores/planner-ui-store";
import { createRideDocumentStore, roadCharacterCommand } from "@/ui/stores/ride-document-store";

const HERE = { lon: -75.3851, lat: 40.0948 };

function source(permission: "granted" | "prompt" | "denied", fixDelayMs = 0): PositionSource & { watch: ReturnType<typeof vi.fn> } {
  return {
    permission: vi.fn(async () => permission),
    watch: vi.fn((observer) => {
      setTimeout(() => observer.position({
        coordinate: HERE, observedAt: new Date().toISOString(), accuracyMeters: 8, headingDegrees: null, speedMps: null,
      }), fixDelayMs);
      return { stop: () => undefined };
    }),
  };
}

function mount(permission: "granted" | "prompt" | "denied", document = createRideDocument(), fixDelayMs = 0, autoLocate?: "ask") {
  const rideDocumentStore = createRideDocumentStore({ document });
  const plannerUiStore = createPlannerUiStore();
  const position = source(permission, fixDelayMs);
  const places = { search: { search: vi.fn(), reverse: vi.fn() }, names: { request: vi.fn(), nameFor: vi.fn(() => null), subscribe: () => () => undefined, version: () => 0 }, position, ...(autoLocate === undefined ? {} : { autoLocate }) } as never;
  const hook = renderHook(() => usePlannerPlaces({ document: rideDocumentStore.getState().document, rideDocumentStore, plannerUiStore, places }));
  return { rideDocumentStore, position, unmount: hook.unmount };
}

describe("a fresh ride opens on the rider", () => {
  it("sets Start to the current location when location is already granted", async () => {
    const { rideDocumentStore } = mount("granted");
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(HERE));
  });

  it("leaves a ride with a breadcrumb alone (a trail opened from Explore keeps its frame and has no Start)", async () => {
    const base = createRideDocument();
    const line = [{ lon: -75.99, lat: 40.63 }, { lon: -75.98, lat: 40.64 }];
    const document = { ...base, intent: { ...base.intent, breadcrumb: { waypoints: [{ id: "a", coordinate: line[0]! }, { id: "b", coordinate: line[1]! }], legs: [{ kind: "recorded" as const, geometry: line }] } } };
    const { rideDocumentStore, position } = mount("granted", document);
    await waitFor(() => expect(position.permission).not.toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(rideDocumentStore.getState().document.intent.start).toBeNull();
  });

  it("never prompts for location on load", async () => {
    const { rideDocumentStore, position } = mount("prompt");
    await waitFor(() => expect(position.permission).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(position.watch).not.toHaveBeenCalled();
    expect(rideDocumentStore.getState().document.intent.start).toBeNull();
  });

  it("drops a fix that arrives after the rider left the planner (Record, Just ride)", async () => {
    const { rideDocumentStore, position, unmount } = mount("granted", createRideDocument(), 250);
    await waitFor(() => expect(position.watch).toHaveBeenCalled());
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(rideDocumentStore.getState().document.intent.start).toBeNull();
    expect(rideDocumentStore.getState().document.revision).toBe(0);
  });

  it("asks once when the new home takes over from today's planner, and says it is looking", async () => {
    const rideDocumentStore = createRideDocumentStore({ document: createRideDocument() });
    const plannerUiStore = createPlannerUiStore();
    const position = source("granted", 60);
    const places = { search: { search: vi.fn(), reverse: vi.fn() }, names: { request: vi.fn(), nameFor: vi.fn(() => null), subscribe: () => () => undefined, version: () => 0 }, position } as never;
    const planner = () => renderHook(() => usePlannerPlaces({ document: useStore(rideDocumentStore, (state) => state.document), rideDocumentStore, plannerUiStore, places }));
    const today = planner();
    await waitFor(() => expect(position.watch).toHaveBeenCalled());
    today.unmount();
    const next = planner();
    expect(next.result.current.opening).toBe(true);
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(HERE));
    await waitFor(() => expect(next.result.current.opening).toBe(false));
    expect(position.watch).toHaveBeenCalledTimes(1);
  });

  it("still shows the rider when the start was placed before this planner opened, without asking again", async () => {
    const rideDocumentStore = createRideDocumentStore({ document: createRideDocument() });
    const plannerUiStore = createPlannerUiStore();
    const position = source("granted");
    const places = { search: { search: vi.fn(), reverse: vi.fn() }, names: { request: vi.fn(), nameFor: vi.fn(() => null), subscribe: () => () => undefined, version: () => 0 }, position } as never;
    const planner = () => renderHook(() => usePlannerPlaces({ document: useStore(rideDocumentStore, (state) => state.document), rideDocumentStore, plannerUiStore, places }));
    const first = planner();
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(HERE));
    first.unmount();
    const second = planner();
    await waitFor(() => expect(second.result.current.riderPosition).not.toBeNull());
    expect(position.watch).toHaveBeenCalledTimes(1);
  });

  it("stops saying it is looking when it may not ask", async () => {
    const rideDocumentStore = createRideDocumentStore({ document: createRideDocument() });
    const places = { search: { search: vi.fn(), reverse: vi.fn() }, names: { request: vi.fn(), nameFor: vi.fn(() => null), subscribe: () => () => undefined, version: () => 0 }, position: source("prompt") } as never;
    const hook = renderHook(() => usePlannerPlaces({ document: rideDocumentStore.getState().document, rideDocumentStore, plannerUiStore: createPlannerUiStore(), places }));
    await waitFor(() => expect(hook.result.current.opening).toBe(false));
  });

  it("in the installed app, asks on first open: the Permissions API cannot see the app's grant", async () => {
    const { rideDocumentStore } = mount("prompt", createRideDocument(), 0, "ask");
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(HERE));
  });

  it("never asks after the rider said no", async () => {
    const { rideDocumentStore, position } = mount("denied", createRideDocument(), 0, "ask");
    await waitFor(() => expect(position.permission).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(position.watch).not.toHaveBeenCalled();
    expect(rideDocumentStore.getState().document.intent.start).toBeNull();
  });

  it("still fills Start when startup edits the ride before the fix lands (the garage's bike)", async () => {
    const { rideDocumentStore } = mount("granted", createRideDocument(), 60);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const state = rideDocumentStore.getState();
    expect(state.dispatch(roadCharacterCommand(state.document, "curvy")).outcome).toBe("applied");
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(HERE));
  });

  it("waits for startup to seed the garage's bike before setting Start (a fast fix kept the default bike)", async () => {
    let finishRestore: (pointer: null) => void = () => undefined;
    const repository = {
      loadDraftPointer: () => new Promise<null>((resolve) => { finishRestore = resolve; }),
    } as never;
    const trail = { ...snapshotOf(createGarage().bikes[0]!), bikeId: "bike_trail", fuelRangeMiles: 60 };
    const rideDocumentStore = createRideDocumentStore({ repository, newRideBike: () => trail });
    expect(rideDocumentStore.getState().restoreStatus.state).toBe("loading");
    const plannerUiStore = createPlannerUiStore();
    const position = source("granted");
    const places = { search: { search: vi.fn(), reverse: vi.fn() }, names: { request: vi.fn(), nameFor: vi.fn(() => null), subscribe: () => () => undefined, version: () => 0 }, position } as never;
    renderHook(() => usePlannerPlaces({ document: rideDocumentStore.getState().document, rideDocumentStore, plannerUiStore, places }));
    await waitFor(() => expect(position.watch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rideDocumentStore.getState().document.intent.start).toBeNull();
    finishRestore(null);
    await waitFor(() => expect(rideDocumentStore.getState().document.intent.start?.coordinate).toEqual(HERE));
    expect(rideDocumentStore.getState().document.intent.bike.bikeId).toBe("bike_trail");
  });
});
