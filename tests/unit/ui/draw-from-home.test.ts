import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRideDocument } from "@/domain/ride/create";
import type { RideDocument, RideIntent } from "@/domain/ride/types";
import { useDrawFromHome } from "@/ui/next/useDrawFromHome";
import { plannerUiStore } from "@/ui/stores/planner-ui-store";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";
import { createRideDocumentStore, loopFromCommand } from "@/ui/stores/ride-document-store";

/** Cancel on a new drawing gives back the ride that was there, however that ride came to be. */

const HOME = { lon: -75.9, lat: 40.33 };

/** A ride that came whole (from Explore, the library, a share or a file) has no edits to step back through. */
function opened(from: RideDocument): RideDocument {
  const intent: RideIntent = from.intent;
  return { ...from, history: { ...from.history, entries: [], cursor: -1, baseIntent: intent } };
}

function planned(): RideDocument {
  const rides = createRideDocumentStore();
  rides.getState().dispatch(loopFromCommand(rides.getState().document, HOME));
  return rides.getState().document;
}

async function drawAndCancel(document: RideDocument) {
  const rides = createRideDocumentStore({ document });
  const begin = vi.fn(async () => undefined);
  const session = { getState: () => ({ begin, cancel: vi.fn() }), subscribe: () => () => undefined } as unknown as PlanningSessionStore;
  const setEditing = vi.fn();
  const hook = renderHook(() => useDrawFromHome({ rideDocumentStore: rides, planningSessionStore: session, riding: async () => false, open: async () => undefined, setEditing, onNoPlanner: vi.fn() }));
  await act(async () => { hook.result.current.draw("new"); await new Promise((done) => setTimeout(done)); });
  const cleared = rides.getState().document.intent;
  await act(async () => { plannerUiStore.getState().setSketchTool(true); });
  await act(async () => { plannerUiStore.getState().setSketchTool(false); await new Promise((done) => setTimeout(done)); });
  return { rides, begin, setEditing, cleared };
}

afterEach(() => { plannerUiStore.getState().setSketchTool(false); plannerUiStore.getState().requestPen(null); });

describe("cancelling a new drawing", () => {
  it.each([["planned here", (ride: RideDocument) => ride], ["opened whole, with nothing to undo", opened]])("gives back a ride %s", async (_name, as) => {
    const ride = as(planned());
    const { rides, begin, setEditing, cleared } = await drawAndCancel(ride);
    expect(cleared.start).toBeNull();
    expect(rides.getState().document.intent).toEqual(ride.intent);
    expect(begin).toHaveBeenCalledWith(expect.objectContaining({ intent: ride.intent, backTo: ride.revision }));
    expect(setEditing).toHaveBeenLastCalledWith(false);
  });

  it("asks for nothing when there was no ride", async () => {
    const { begin, setEditing } = await drawAndCancel(createRideDocument());
    expect(begin).not.toHaveBeenCalled();
    expect(setEditing).toHaveBeenLastCalledWith(false);
  });
});
