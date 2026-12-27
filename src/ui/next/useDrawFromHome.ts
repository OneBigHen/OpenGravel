"use client";

/**
 * "Draw a route" on the home: the planner comes up with the pen already armed
 * on a blank map, and the home comes back once the drawn ride is on roads.
 * Cancel puts back the ride that was there, so a drawing never replaces it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import type { MapExtent } from "@/application/map/build-map-scene";
import { clearToBlank } from "@/ui/next/useRideAsk";
import { plannerUiStore } from "@/ui/stores/planner-ui-store";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";
import type { RideDocumentStore } from "@/ui/stores/ride-document-store";

export type DrawKind = "new" | "extend";

/** The part of a full-screen map a sheet over its lower `share` leaves in view. */
export function aboveSheet(extent: MapExtent, share: number): MapExtent {
  const covered = Math.min(0.8, Math.max(0, Number.isFinite(share) ? share : 0));
  return { ...extent, minLat: extent.minLat + (extent.maxLat - extent.minLat) * covered };
}

export function useDrawFromHome({ rideDocumentStore, planningSessionStore, riding, open, setEditing, onNoPlanner }: {
  readonly rideDocumentStore: RideDocumentStore;
  readonly planningSessionStore: PlanningSessionStore;
  /** Whether this ride is being ridden right now. */
  readonly riding: (rideId: string) => Promise<boolean>;
  /** Fetches the planner that holds the pen. */
  readonly open: () => Promise<unknown>;
  readonly setEditing: (editing: boolean) => void;
  readonly onNoPlanner: (failed: boolean) => void;
}): { readonly draw: (kind: DrawKind, view?: MapExtent) => void; readonly penOut: boolean } {
  const penOut = useStore(plannerUiStore, (state) => state.activeTool === "sketch");
  const stop = useRef<(() => void) | null>(null);
  const [trip, setTrip] = useState<{ readonly cleared: boolean; readonly entry: string | null; readonly revision: number; readonly sketch: string | null } | null>(null);

  const draw = useCallback((kind: DrawKind, view?: MapExtent): void => {
    onNoPlanner(false);
    void open().then(async () => {
      // A ride still being ridden stays itself: the drawing goes on a copy.
      if (await riding(String(rideDocumentStore.getState().document.rideId))) await rideDocumentStore.getState().keepMyCopy();
      const { revision, history } = rideDocumentStore.getState().document;
      const entry = history.entries[history.cursor]?.entryId ?? null;
      if (kind === "new") planningSessionStore.getState().cancel();
      // Until the pen is put away the ride that was here is the one stored: iOS
      // may close the page mid-drawing, and it reopens on that ride.
      if (kind === "new") rideDocumentStore.getState().holdSaving(true);
      if (kind === "new") clearToBlank(rideDocumentStore);
      // The drawing the pen starts from: a new one starts from none, whatever the last ride had.
      setTrip({ cleared: kind === "new", entry, revision, sketch: rideDocumentStore.getState().document.intent.sketch?.id ?? null });
      plannerUiStore.getState().requestPen(kind);
      // A rider who moved the map to draw there finds the pen there, not back at their own dot.
      plannerUiStore.getState().setCameraUserOwned(false);
      if (view !== undefined) plannerUiStore.getState().requestFit(view);
      // The planner brings its own map: the home's being ready says nothing about it.
      plannerUiStore.getState().setMapLoadStatus({ state: "loading", reason: null });
      setEditing(true);
    }, () => onNoPlanner(true));
  }, [onNoPlanner, open, riding, rideDocumentStore, planningSessionStore, setEditing]);

  useEffect(() => {
    if (trip === null) return;
    const home = (): void => { stop.current?.(); stop.current = null; setTrip(null); setEditing(false); };
    const unsubscribe = plannerUiStore.subscribe((now, before) => {
      if (before.activeTool !== "sketch" || now.activeTool === "sketch") return;
      unsubscribe();
      // After the planner's own Done or Cancel has finished what it does.
      queueMicrotask(() => {
        const { document } = rideDocumentStore.getState();
        if ((document.intent.sketch?.id ?? null) === trip.sketch) {
          // Cancelled: the ride that was here comes back, with its own line.
          // Back to the step the ride stood at: the planner may have added its own since (the phone's location).
          // A ride opened whole stands before its first step: no entry, and still a ride to go back to.
          const at = (): string | null => { const { history } = rideDocumentStore.getState().document; return history.entries[history.cursor]?.entryId ?? null; };
          let undone = false;
          while (trip.cleared && at() !== trip.entry && rideDocumentStore.getState().undo() !== null) undone = true;
          rideDocumentStore.getState().holdSaving(false);
          const back = rideDocumentStore.getState().document;
          home();
          if (undone) void planningSessionStore.getState().begin({ rideId: back.rideId, rideRevision: back.revision, intent: back.intent, backTo: trip.revision });
          return;
        }
        rideDocumentStore.getState().holdSaving(false);
        // Done: home once the line is on roads. A failed plan stays here, where the drawing can be fixed.
        const arrived = (): boolean => {
          const { snapshot } = planningSessionStore.getState();
          const bundle = snapshot.committedBundle;
          if (snapshot.error !== null) { stop.current?.(); setTrip(null); return true; }
          if (bundle === null || bundle.rideId !== document.rideId || bundle.rideRevision !== document.revision) return false;
          home();
          return true;
        };
        if (!arrived()) stop.current = planningSessionStore.subscribe(() => { arrived(); });
      });
    });
    return unsubscribe;
  }, [trip, rideDocumentStore, planningSessionStore, setEditing]);
  useEffect(() => () => stop.current?.(), []);

  return { draw, penOut };
}
