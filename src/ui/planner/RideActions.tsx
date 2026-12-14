"use client";

import Link from "next/link";
import { createPortal } from "react-dom";

/**
 * What a rider does with a planned ride beyond riding, keeping and sharing it:
 * record it, or ride freely.
 *
 * Start, Save and Share live in the one ride summary (`RideSummary`), so this
 * block never repeats them: there is no name box, no second save and no "draft"
 * sentence to read (round 3, restructure call 4). What is left is the quieter
 * shelf under the ride: the recording entry points, Plan it again for an opened
 * saved line, and a hike's own Save and GPX export. Share (link, GPX, Send to phone) is the
 * one Share button in `RideSummary`, opening the ShareSheet.
 */

import { useId, useMemo, useRef, useState } from "react";
import { SurpriseStart, type SurpriseAction } from "./IntentComposer";

import {
  waypointsFromIntent,
  type LibraryServicePort,
} from "@/application/library/library-service";
import {
  buildPlannedRouteGpx,
  buildPlannedTrackGpx,
  downloadExport,
  exportFilename,
  rideExportTitle,
  type ExportMode,
} from "@/application/export/gpx-export";
import { ExportMenu } from "@/ui/rides/ExportMenu";
import type { ShareServicePort } from "@/application/sharing/share-commands";
import type { RideDocument } from "@/domain/ride/types";
import type { SelectedOfflineRoute } from "@/application/offline/selected-offline-route";
import {
  RIDE_FOCUS_PATH,
  type PlannerRideActions,
} from "@/application/ride-session/ride-focus-handoff";
import { useActivityMode } from "@/ui/stores/activity-mode";
import { useOneTapSave } from "@/ui/planner/useOneTapSave";


export interface RideActionsProps {
  readonly document: RideDocument;
  readonly libraryService: LibraryServicePort | undefined;
  readonly shareService: ShareServicePort | undefined;
  /** The selected route; `null` until one exists (Share needs it). */
  readonly route: SelectedOfflineRoute | null;
  /** Typed actions for the physical RideSession handoff, supplied by the composition root. */
  readonly rideActions?: PlannerRideActions;
  /** `null` hides the Start ride block (no routes yet, or no ride session). */
  readonly start: {
    readonly refusal: string | null;
    readonly starting: boolean;
    readonly error: string | null;
    readonly onStart: () => void;
  } | null;
  /**
   * Shown only while the answer is a saved ride's own line (R3-1): plan the
   * saved request again instead of riding the line that was saved.
   */
  readonly quickStart?: {
    readonly host: HTMLElement;
    readonly surprise?: SurpriseAction | undefined;
    readonly onLoop?: (() => void) | undefined;
    readonly onEdit?: (() => void) | undefined;
  };
  readonly onPlanAgain?: (() => void) | null;
}

export function RideActions({
  document,
  libraryService,
  route,
  rideActions,
  start,
  onPlanAgain = null,
  quickStart,
}: RideActionsProps) {
  // Free Ride is a riding mode; a hiker records instead.
  const hiking = useActivityMode() === "hike";
  const [recordingState, setRecordingState] = useState<"idle" | "starting">("idle");
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [freeRideState, setFreeRideState] = useState<"idle" | "starting">("idle");
  const [freeRideError, setFreeRideError] = useState<string | null>(null);
  // A ride that was never ended blocks a new one; the way out is to open it.
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogTitle = useId();
  const [unfinishedRide, setUnfinishedRide] = useState(false);
  // Start, stops and finish are the route's waypoints; unnamed points stay unnamed.
  const waypoints = useMemo(() => waypointsFromIntent(document.intent), [document.intent]);
  const exportTitle = rideExportTitle(document.title);
  const hikeMiles = route?.summary.distanceMeters ?? null;
  const hikeName = `${document.title?.trim() || "My hike"}${hikeMiles === null || hikeMiles <= 0 ? "" : `, ${Math.max(1, Math.round(hikeMiles / 1609.344))} mi`}`;
  const hikeSave = useOneTapSave({ document, libraryService, route, automaticName: hikeName });

  // Nothing to keep or send until there is a route: before that the row is
  // chrome on top of the map (map first, DV-10's judgment applied to the planner).
  const hasRide = (document.intent.start !== null || document.intent.finish !== null) && route !== null;
  /**
   * The route on screen is enough to export: the rider does not have to save
   * first, and nothing is written to the library by downloading a file.
   */
  const exportRoute = async (mode: ExportMode): Promise<void> => {
    if (route === null || (mode !== "planned-route" && mode !== "planned-track")) {
      throw new Error("Only the planned route can be exported from here.");
    }
    const input = {
      title: exportTitle,
      geometry: route.geometry,
      waypoints,
      createdTime: document.createdAt,
      ...(document.provenance.credit === undefined ? {} : { credit: document.provenance.credit }),
    };
    const xml = mode === "planned-route" ? buildPlannedRouteGpx(input) : buildPlannedTrackGpx(input);
    downloadExport(new TextEncoder().encode(xml), exportFilename(exportTitle, mode));
  };

  const recordRideNow = async (): Promise<void> => {
    if (rideActions?.record === undefined || recordingState === "starting" || freeRideState === "starting") return;
    setRecordingState("starting");
    setRecordingError(null);
    try {
      const result = await rideActions.record(document);
      if (result.outcome === "rejected") {
        setRecordingError(result.message);
        setRecordingState("idle");
      }
    } catch {
      setRecordingError("The current ride could not be saved, so recording was not started.");
      setRecordingState("idle");
    }
  };

  const justRideNow = async (): Promise<void> => {
    if (rideActions?.freeRide === undefined || recordingState === "starting" || freeRideState === "starting") return;
    setFreeRideState("starting");
    setFreeRideError(null);
    setUnfinishedRide(false);
    try {
      const result = await rideActions.freeRide(document);
      if (result.outcome === "rejected") {
        if (result.sessionId !== null) {
          // Only a ride that is still recording blocks Free Ride now.
          setUnfinishedRide(true);
        }
        else setFreeRideError(result.message);
        setFreeRideState("idle");
      }
    } catch {
      setFreeRideError("Free Ride could not be started. Try again in a moment.");
      setFreeRideState("idle");
    }
  };

  const starting = recordingState === "starting" || freeRideState === "starting";
  const recordButton = rideActions?.record === undefined ? null : (
    <button type="button" className="og-secondary og-plan-actions__record" data-testid="record-a-ride"
      disabled={starting} onClick={() => void recordRideNow()}>
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="og-plan-actions__glyph">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle className="og-plan-actions__record-dot" cx="12" cy="12" r="3.5" />
      </svg>
      {recordingState === "starting" ? "Preparing…" : <span>Record{quickStart && <small>Save your GPS track</small>}</span>}
    </button>
  );
  const freeRideButton = rideActions?.freeRide === undefined || hiking ? null : (
    <button type="button" className="og-secondary og-plan-actions__free-ride" data-testid="just-ride"
      disabled={starting} onClick={() => void justRideNow()}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="og-plan-actions__glyph">
        <path d="M3 11l18-8-8 18-2-8z" />
      </svg>
      {freeRideState === "starting" ? "Starting…" : <span>Free Ride{quickStart && <small>Get road ideas as you go</small>}</span>}
    </button>
  );
  const startModes = <>
      {rideActions === undefined ? null : (
        <div className="og-plan-actions__record-row" aria-label="Start without a planned route">
          {quickStart ? <>{freeRideButton}{recordButton}</> : <>{recordButton}{freeRideButton}</>}
        </div>
      )}
      {recordingError === null ? null : (
        <p className="og-planner__error" data-testid="record-a-ride-error" role="alert">
          {recordingError}
        </p>
      )}
      {!unfinishedRide ? null : (
        <div className="og-plan-actions__unfinished" data-testid="just-ride-unfinished" role="alert">
          <p>You have a ride that was never ended. Finish or discard it, then start Free Ride.</p>
          <Link className="og-primary" href={RIDE_FOCUS_PATH} data-testid="just-ride-open-unfinished">
            Open that ride
          </Link>
        </div>
      )}
      {freeRideError === null ? null : (
        <p className="og-planner__error" data-testid="just-ride-error" role="alert">
          {freeRideError}
        </p>
      )}
  </>;

  return (
    <section className="og-plan-actions" aria-label="Ride actions">
      {start === null ? null : (
        <div className="og-ride-start">
          {start.refusal !== null ? (
            <p className="og-composer__reason" data-testid="start-ride-reason">
              {start.refusal}
            </p>
          ) : (
            <button
              type="button"
              className="og-primary og-ride-start__cta"
              data-testid="start-ride"
              disabled={start.starting}
              onClick={start.onStart}
            >
              {start.starting ? "Starting…" : "Start ride"}
            </button>
          )}
          {start.error === null ? null : (
            <p className="og-planner__error" data-testid="start-ride-error" role="alert">
              {start.error}
            </p>
          )}
        </div>
      )}

      {onPlanAgain === null ? null : (
        <div className="og-plan-actions__row">
          <button
            type="button"
            className="og-secondary"
            data-testid="plan-it-again"
            title="This is the line you saved. Plan the same ride again with today's roads."
            onClick={onPlanAgain}
          >
            Plan it again
          </button>
        </div>
      )}

      {quickStart === undefined ? startModes : createPortal(<>
        <button ref={trigger} type="button" className="og-secondary og-ride-options-trigger"
          data-testid="ride-options-trigger" aria-haspopup="dialog"
          onClick={() => dialog.current?.showModal()}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="m3 11 18-8-8 18-2-8z"/></svg>
          Ride options
        </button>
        <dialog ref={dialog} className="og-ride-launch" aria-labelledby={dialogTitle}
          onClose={() => trigger.current?.focus({ preventScroll: true })}
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerMove={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}>
          <header className="og-ride-launch__head">
            <h2 id={dialogTitle}>Ride options</h2>
            <button type="button" className="og-chip" aria-label="Close" onClick={() => dialog.current?.close()}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
            </button>
          </header>
          <div className="og-ride-launch__choices">
            {startModes}
            {quickStart.onLoop && <button type="button" className="og-secondary og-ride-launch__loop" data-testid="loop-near-me"
              onClick={() => { dialog.current?.close(); quickStart.onLoop?.(); }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4"/></svg>
              <span>Plan a loop<small>Choose your time and roads</small></span>
            </button>}
            {quickStart.surprise && <SurpriseStart surprise={quickStart.surprise} described />}
            {quickStart.onEdit && <button type="button" className="og-ride-launch__edit" data-testid="open-manual-planner"
              onClick={() => { dialog.current?.close(); quickStart.onEdit?.(); }}>Set start and destination</button>}
          </div>
        </dialog>
      </>, quickStart.host)}

      {/* A hike has no ride summary; it keeps its one-tap Save here. */}
      {hiking && hasRide ? (
        <div className="og-plan-actions__row">
          <button type="button" className="og-secondary" data-testid="summary-save" data-state={hikeSave.state} disabled={!hikeSave.canSave} onClick={() => void hikeSave.save()}>
            {hikeSave.state === "saving" ? "Saving…" : hikeSave.state === "saved" ? `Saved as ${hikeSave.savedTitle ?? hikeName}` : "Save"}
          </button>
          {hikeSave.error === null ? null : <p className="og-planner__error" role="alert">{hikeSave.error}</p>}
        </div>
      ) : null}
      {/* A rider's GPX download lives in the Share sheet. A hike has no ride
          summary and so no Share, so it keeps its own export here. */}
      {hiking && route !== null ? (
        <div className="og-plan-actions__row">
          <ExportMenu
            title={exportTitle}
            capabilities={{ plannedRoute: true, track: false, original: false }}
            onExport={exportRoute}
          />
        </div>
      ) : null}

    </section>
  );
}
