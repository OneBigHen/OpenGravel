"use client";

/**
 * "Surprise me" (DESIGN.md 2026-12-13): find the rider, author a loop from
 * there with a fresh heading, and plan it. Kept out of the composition root so
 * PlannerWorkspace stays inside its budget; the workspace only renders `roll`
 * and shows `pick`'s highlights while that same ride revision is on screen.
 */

import { useState } from "react";

import { LOCATE_FAILURE_COPY, type LocateOutcome } from "@/application/geocoding/locate-once";
import { surprisePlan } from "@/application/planner/surprise";
import type { PreparationProviderRegistry } from "@/application/preparation/providers";
import type { RideDocument } from "@/domain/ride/types";
import { surpriseLoopCommand, type RideDocumentStore } from "@/ui/stores/ride-document-store";
import type { PlannerUiStore } from "@/ui/stores/planner-ui-store";
import type { PlanningSessionStore } from "@/ui/stores/planning-session-store";

export interface PlannerSurpriseInput {
  readonly document: RideDocument;
  readonly rideDocumentStore: RideDocumentStore;
  readonly plannerUiStore: PlannerUiStore;
  readonly planningSessionStore: PlanningSessionStore;
  readonly locateStart: () => Promise<LocateOutcome>;
  readonly markRevisionAttempted: (revision: number) => void;
  /** Surprise is offered only where the rider can be found. */
  readonly offered: boolean;
  /** The revision the route on screen answers, if any. */
  readonly answeredRevision: number | undefined;
  /** Map layers for the highlight's photo stop. */
  readonly source: PreparationProviderRegistry["mapLayers"] | undefined;
}

export interface SurprisePick {
  readonly rideId: string;
  readonly revision: number;
  readonly plan: ReturnType<typeof surprisePlan>;
}

const MOVED_ON = "The ride changed while finding you. Tap Surprise again.";
const NOT_APPLIED = "Couldn't start a surprise loop here. Try again.";

export function usePlannerSurprise(input: PlannerSurpriseInput) {
  const { document, rideDocumentStore, plannerUiStore, planningSessionStore, locateStart, markRevisionAttempted, offered, answeredRevision, source } = input;
  const [pick, setPick] = useState<SurprisePick | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const roll = async (): Promise<void> => {
    if (locating) return;
    setLocating(true);
    setLocationError(null);
    const fix = await locateStart();
    setLocating(false);
    const current = rideDocumentStore.getState();
    // The GPS prompt may have outlived the screen that asked for it: say so, never fail silently.
    if (current.document !== document) {
      setLocationError(MOVED_ON);
      return;
    }
    if (fix.status === "failed") {
      setLocationError(LOCATE_FAILURE_COPY[fix.code]);
      return;
    }
    const plan = surprisePlan(fix.coordinate, document.intent.loopHeading ?? "any", new Date());
    const result = current.dispatch(surpriseLoopCommand(document, fix, plan));
    if (result.outcome !== "applied") {
      setLocationError(NOT_APPLIED);
      return;
    }
    const { revision, rideId, intent } = result.document;
    setPick({ rideId, revision, plan });
    markRevisionAttempted(revision);
    plannerUiStore.getState().setSheetDetent("ride");
    void planningSessionStore.getState().begin({ rideId, rideRevision: revision, intent });
  };
  const button = { roll, locating, locationError };
  // The highlights belong to the surprise loop only while that loop is the ride on screen.
  const showing = pick !== null && pick.rideId === document.rideId && pick.revision === document.revision && answeredRevision === pick.revision;
  return {
    composer: offered ? { surprise: button } : {},
    results: showing ? { surprise: { ...button, plan: pick.plan, source } } : {},
  };
}
