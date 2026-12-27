/** Recording lifecycle orchestration across RideSession, the trace store and My rides. */

import { previewLine } from "@/application/library/library-service";
import { RIDE_CARD_MAX_POINTS, rideCardSurface, type RideRecap } from "@/application/ride-metrics/ride-card";
import { bestMilesOf } from "@/application/ride-metrics/best-miles";
import { rideName } from "@/application/ride-metrics/ride-name";
import { movingAverageSpeedMps } from "@/domain/recording/telemetry";
import type { LibraryServicePort, SavedRecordedRide } from "@/application/library/library-service";
import type { RecordingRepositoryPort } from "@/application/persistence/recording-repository";
import type { RideFocusPointerPort } from "@/application/persistence/ride-focus-pointer";
import type { RecordingId } from "@/domain/recording/ids";
import { newRecordingId } from "@/domain/recording/ids";
import type { RecordingTelemetryState } from "@/domain/recording/telemetry";
import type { RecordingPosition, RecordingSummary } from "@/domain/recording/types";
import type { RideId } from "@/domain/ride/ids";
import type { SessionSuggestions } from "@/domain/ride-session/types";
import type { Coordinate } from "@/domain/ride/types";
import {
  recordingStartedEvent,
  sessionAbandonedEvent,
  sessionCompletedEvent,
  sessionPausedEvent,
} from "@/domain/ride-session/create";
import type { RideSessionController } from "./ride-session-controller";
import {
  createRecordingController,
  type RecordingAppendResult,
  type RecordingController,
  type RecordingControllerSnapshot,
  type RecordingDiscardResult,
  type RecordingFinishResult,
  type RecordingRecoveryReport,
  type RecordingStartResult,
} from "./recording-controller";

export type RecordingRecoveryOutcome =
  | { readonly status: "recording"; readonly report: RecordingRecoveryReport }
  | { readonly status: "already-saved"; readonly ride: SavedRecordedRide }
  | { readonly status: "absent" }
  | { readonly status: "failed"; readonly message: string };

export type RecordingWorkflowFinishOutcome =
  | {
      readonly outcome: "finished";
      readonly ride: SavedRecordedRide;
      readonly summary: RecordingSummary;
    }
  | {
      readonly outcome: "saved-pending-cleanup" | "saved-pending-session";
      readonly ride: SavedRecordedRide;
      readonly summary: RecordingSummary;
      readonly message: string;
    }
  | { readonly outcome: "failed"; readonly message: string };

export interface RideRecordingWorkflowSnapshot extends RecordingControllerSnapshot {
  readonly recap?: RideRecap | undefined;
  readonly recapLine?: readonly Coordinate[] | undefined;
  readonly libraryCommitted: boolean;
  readonly sourceDeleted: boolean;
  /** The library ride it was saved as, once it is. */
  readonly savedRideId?: RideId | undefined;
}

export type RecordingStopResult = RecordingDiscardResult & {
  readonly telemetryState?: RecordingTelemetryState;
};

export interface RideRecordingWorkflow {
  snapshot(): RideRecordingWorkflowSnapshot | null;
  start(rideId: RideId, rideRevision: number, at: string, suggestions?: SessionSuggestions): Promise<RecordingStartResult>;
  stop(at: string): Promise<RecordingStopResult>;
  recover(recordingId: RecordingId): Promise<RecordingRecoveryOutcome>;
  append(position: RecordingPosition): Promise<RecordingAppendResult>;
  retry(): Promise<RecordingAppendResult>;
  trace?(): Promise<readonly Coordinate[] | null>;
  finish(at: string): Promise<RecordingWorkflowFinishOutcome>;
  discard(at: string): Promise<RecordingDiscardResult>;
}

export interface RideRecordingWorkflowOptions {
  readonly localHighlights?: (trace: readonly Coordinate[]) => Pick<RideRecap, "town" | "road"> & { readonly endTown?: string | null };
  /** The line that was being followed, as the ride screen holds it. */
  readonly plannedLine?: () => readonly Coordinate[] | null;
  readonly session: RideSessionController;
  readonly pointer: RideFocusPointerPort;
  readonly recordings: RecordingRepositoryPort;
  readonly library: Pick<LibraryServicePort, "saveRecorded" | "findRecorded">;
  readonly now?: () => string;
}

export function createRideRecordingWorkflow(
  options: RideRecordingWorkflowOptions,
): RideRecordingWorkflow {
  const now = options.now ?? (() => new Date().toISOString());
  let recording: RecordingController | null = null;
  let recordingId: RecordingId | null = null;
  let libraryCommitted = false;
  let sourceDeleted = false;
  let savedRide: SavedRecordedRide | null = null;
  let recap: RideRecap | undefined;
  let recapLine: readonly Coordinate[] | undefined;
  let savedSummary: RecordingSummary | null = null;

  function controllerFor(id: RecordingId): RecordingController {
    return createRecordingController({
      recordingId: id,
      repository: options.recordings,
      session: options.session,
      now,
    });
  }

  /**
   * A terminal/recovery write can happen after asynchronous trace I/O. GPS may
   * advance the RideSession while that I/O is in flight, so the timestamp the
   * rider supplied when they tapped Finish can be older than state.updatedAt by
   * the time we close the session. Keep the reducer's monotonic-time invariant:
   * prefer the current clock when it is newest, otherwise clamp to the latest
   * durable session instant.
   */
  function sessionInstantAtOrAfter(stateUpdatedAt: string, requestedAt: string): string {
    const current = now();
    const stateMs = Date.parse(stateUpdatedAt);
    const requestedMs = Date.parse(requestedAt);
    const currentMs = Date.parse(current);
    if (
      Number.isFinite(currentMs) &&
      currentMs >= stateMs &&
      (!Number.isFinite(requestedMs) || currentMs >= requestedMs)
    ) {
      return current;
    }
    if (Number.isFinite(requestedMs) && requestedMs >= stateMs) return requestedAt;
    return stateUpdatedAt;
  }

  async function closeSession(at: string): Promise<boolean> {
    const state = options.session.snapshot();
    if (state === null) return false;
    if (state.activity === "completed") {
      await options.session.flush();
      if (options.session.journalWriteFailed()) return false;
      options.pointer.clear();
      return true;
    }
    const completed = await options.session.dispatch(
      sessionCompletedEvent(sessionInstantAtOrAfter(state.updatedAt, at)),
    );
    if (completed.outcome !== "applied" || completed.persistence !== "durable") return false;
    options.pointer.clear();
    return true;
  }

  async function pauseForRecovery(at: string): Promise<void> {
    const state = options.session.snapshot();
    if (state === null || state.activity === "paused" || state.activity === "completed") return;
    await options.session.dispatch(
      sessionPausedEvent(sessionInstantAtOrAfter(state.updatedAt, at), "interruption"),
    );
  }

  return {
    snapshot(): RideRecordingWorkflowSnapshot | null {
      const snapshot = recording?.snapshot();
      return snapshot === undefined
        ? null
        : { ...snapshot, libraryCommitted, sourceDeleted, recap, recapLine, savedRideId: libraryCommitted ? savedRide?.rideId : undefined };
    },

    async trace(): Promise<readonly Coordinate[] | null> {
      if (recording === null || recordingId === null) return null;
      await recording.flush();
      if (recording.snapshot().bufferedPointCount > 0) return null;
      const points: Coordinate[] = [];
      const scan = await options.recordings.scan(recordingId, (batch) => { points.push(...batch.map((point) => point.coordinate)); });
      return scan.status === "complete" ? points : null;
    },

    async start(rideId, rideRevision, at, suggestions = "off"): Promise<RecordingStartResult> {
      const pointed = options.pointer.read();
      const current = options.session.snapshot();
      // A recording attaches to the ride already open: guided, Free Ride or
      // re-anchored onto a free track. Recording is on from Start for every
      // ride, so the usual case is a session that has been journaled a moment
      // ago by the planner and has no trace of its own yet.
      const attaching = pointed.status === "found" && current !== null &&
        pointed.pointer.sessionId === current.sessionId && current.plan.rideId === rideId &&
        current.plan.rideRevision === rideRevision && current.recordingId === null &&
        current.activity !== "completed";
      if ((pointed.status !== "absent" && !attaching) ||
        (pointed.status === "found" && pointed.pointer.pendingRecordingDiscardId !== undefined)) {
        return { outcome: "failed", reason: "write-failed" };
      }
      const id = newRecordingId();
      const nextRecording = controllerFor(id);
      const created = await nextRecording.start();
      if (created.outcome !== "started") return created;
      const started = attaching
        ? await options.session.dispatch(recordingStartedEvent(id, sessionInstantAtOrAfter(current.updatedAt, at)))
        : await options.session.start({
            activity: "free",
            suggestions,
            rideId,
            rideRevision,
            itinerary: [],
            recordingId: id,
            at,
          });
      if (
        started.outcome !== "applied" ||
        started.state === null ||
        started.persistence !== "durable"
      ) {
        if (attaching && started.outcome === "applied") {
          // An append failure leaves the controller ahead of its journal. Restore
          // before deleting the new trace so no later checkpoint can reference it.
          const restored = await options.session.resume(current.sessionId);
          if (restored.status !== "restored" || restored.state.recordingId === id) {
            recording = nextRecording;
            recordingId = id;
            return { outcome: "failed", reason: "write-failed" };
          }
        }
        await options.recordings.delete(id);
        return { outcome: "failed", reason: "write-failed" };
      }
      recording = nextRecording;
      recordingId = id;
      libraryCommitted = false;
      sourceDeleted = false;
      savedRide = null;
      savedSummary = null;
      recap = undefined;
      recapLine = undefined;
      if (!attaching) options.pointer.write({
        sessionId: started.state.sessionId,
        rideId,
        routeGeometryRef: null,
        updatedAt: at,
      });
      return { outcome: "started" };
    },

    async stop(at): Promise<RecordingStopResult> {
      if (recording === null || libraryCommitted) return { outcome: "failed", reason: "session-mismatch" };
      const pointed = options.pointer.read();
      if (pointed.status !== "found" || recordingId === null) return { outcome: "failed", reason: "session-mismatch" };
      options.pointer.write({ ...pointed.pointer, pendingRecordingDiscardId: recordingId });
      const marked = options.pointer.read();
      if (marked.status !== "found" || marked.pointer.pendingRecordingDiscardId !== recordingId) {
        return { outcome: "failed", reason: "session-write-failed" };
      }
      const result = await recording.discard(at);
      if (result.outcome !== "discarded") return result;
      const latest = options.pointer.read();
      if (latest.status === "found" && latest.pointer.sessionId === marked.pointer.sessionId) {
        const { pendingRecordingDiscardId: _discardedId, ...retained } = latest.pointer;
        void _discardedId;
        options.pointer.write(retained);
      }
      const telemetryState = recording.snapshot().telemetryState;
      recording = null;
      recordingId = null;
      return { ...result, ...(telemetryState === undefined ? {} : { telemetryState }) };
    },

    async recover(id): Promise<RecordingRecoveryOutcome> {
      recap = undefined;
      recapLine = undefined;
      recordingId = id;
      recording = controllerFor(id);
      const report = await recording.recover();
      let saved: SavedRecordedRide | null = null;
      if (report.status === "absent" || report.status === "sealed") {
        try {
          saved = await options.library.findRecorded(id);
        } catch {
          return { status: "failed", message: "The library could not be checked while recovering this recording." };
        }
      }
      libraryCommitted = saved !== null;
      savedRide = saved;
      savedSummary = saved?.summary ?? (report.status === "sealed" ? report.summary : null);
      sourceDeleted = report.status === "absent" && saved !== null;
      if (report.status !== "absent") return { status: "recording", report };
      if (saved === null) {
        recording = null;
        recordingId = null;
        libraryCommitted = false;
        sourceDeleted = false;
        return { status: "absent" };
      }
      const completed = await closeSession(now());
      return completed
        ? { status: "already-saved", ride: saved }
        : { status: "failed", message: "The saved ride was found, but the active session could not be closed." };
    },

    async append(position): Promise<RecordingAppendResult> {
      if (recording === null || recordingId === null) {
        return { outcome: "rejected", reason: "not-open" };
      }
      return recording.append(position);
    },

    async retry(): Promise<RecordingAppendResult> {
      if (recording === null) return { outcome: "rejected", reason: "not-open" };
      return recording.retry();
    },

    async finish(at): Promise<RecordingWorkflowFinishOutcome> {
      if (recording === null || recordingId === null) {
        return { outcome: "failed", message: "The recording is not available to finish." };
      }
      if (libraryCommitted && sourceDeleted && savedRide !== null && savedSummary !== null) {
        if (await closeSession(at)) {
          return { outcome: "finished", ride: savedRide, summary: savedSummary };
        }
        return {
          outcome: "saved-pending-session",
          ride: savedRide,
          summary: savedSummary,
          message: "Saved to your Library. Open the ride again to finish recovering it.",
        };
      }
      if (!libraryCommitted && recording.snapshot().summary.pointCount < 2) {
        return {
          outcome: "failed",
          message: "A recorded track needs at least two GPS fixes. Resume and wait for another fix, or discard this recording.",
        };
      }
      const sealed = await recording.finish();
      if (sealed.outcome !== "finished") {
        return { outcome: "failed", message: finishFailure(sealed) };
      }
      const coordinates: Coordinate[] = [];
      const timestamps: string[] = [];
      const scanned = await options.recordings.scan(recordingId, (batch) => {
        for (const point of batch) {
          coordinates.push(point.coordinate);
          timestamps.push(point.observedAt);
        }
      });
      if (scanned.status !== "complete" || scanned.trace.status !== "sealed") {
        return { outcome: "failed", message: "The recorded trace has an unreadable section and remains available for recovery." };
      }
      const { telemetry } = recording.snapshot();
      const pointed = options.pointer.read();
      const plan = pointed.status === "found" && pointed.pointer.sessionId === options.session.snapshot()?.sessionId ? pointed.pointer : null;
      const runs = plan === null ? null : plan.surfaceRuns;
      let highlights: Pick<RideRecap, "name" | "town" | "road" | "best"> = { town: null, road: null };
      try {
        const seen = options.localHighlights?.(coordinates);
        if (seen !== undefined) highlights = { town: seen.town, road: seen.road };
        const name = rideName({
          trace: coordinates, riddenMeters: telemetry.acceptedDistanceMeters, instructions: plan?.instructions,
          road: highlights.road?.name ?? null, town: highlights.town, endTown: seen?.endTown ?? null, planned: plan?.plannedName,
        });
        if (name !== null) highlights = { ...highlights, name };
        const planned = plan === null ? null : options.plannedLine?.() ?? null;
        highlights = { ...highlights, best: bestMilesOf(coordinates, plan === null || planned === null ? null : { line: planned, instructions: plan.instructions, surfaceRuns: plan.surfaceRuns }) };
      } catch { /* An optional cache must never block sealing a ride. */ }
      // The live breadcrumb buffer contains only the last 10,000 fixes. Sample the complete
      // sealed trace for the poster, exactly as My rides does when it reopens it.
      recapLine = previewLine(coordinates, RIDE_CARD_MAX_POINTS);
      recap = {
        ...highlights, startedAt: timestamps[0] ?? null, endedAt: timestamps.at(-1) ?? null,
        distanceMeters: telemetry.acceptedDistanceMeters, movingMs: telemetry.movingMs,
        averageSpeedMps: movingAverageSpeedMps(telemetry),
        climbMeters: telemetry.elevation.sampleCount > 0 ? telemetry.elevation.gainMeters : null,
        surface: rideCardSurface(telemetry.acceptedDistanceMeters, runs),
      };
      let ride: SavedRecordedRide;
      try {
        ride = await options.library.saveRecorded({
          recordingId,
          coordinates,
          timestamps,
          summary: sealed.summary,
          recap,
        });
      } catch {
        await pauseForRecovery(at);
        return { outcome: "failed", message: "The trace is sealed, but it could not be saved to your Library. Retry to keep the trace." };
      }
      libraryCommitted = true;
      savedRide = ride;
      savedSummary = sealed.summary;

      const removed = await options.recordings.delete(recordingId);
      if (!removed.ok) {
        await pauseForRecovery(at);
        return {
          outcome: "saved-pending-cleanup",
          ride,
          summary: sealed.summary,
          message: "Saved to your Library. The source trace is still stored; finish again to retry cleanup.",
        };
      }
      sourceDeleted = true;
      if (!(await closeSession(at))) {
        return {
          outcome: "saved-pending-session",
          ride,
          summary: sealed.summary,
          message: "Saved to your Library. The ride finishes recovering when you open it again.",
        };
      }
      return { outcome: "finished", ride, summary: sealed.summary };
    },

    async discard(at): Promise<RecordingDiscardResult> {
      if (recording === null || recordingId === null) {
        return { outcome: "failed", reason: "session-mismatch" };
      }
      if (libraryCommitted) return { outcome: "failed", reason: "session-mismatch" };
      // A discard whose end-of-ride write failed is retried here the same way Finish is: the ride
      // already ended in memory, so only its durable copy is owed. Without this, reopening the app
      // brought back a ride the rider threw away.
      const ended = options.session.snapshot();
      if (ended !== null && ended.activity === "completed" && ended.endReason === "abandoned") {
        await options.session.flush();
        if (options.session.journalWriteFailed()) return { outcome: "failed", reason: "session-write-failed" };
        options.pointer.clear();
        return { outcome: "discarded" };
      }
      const discarded = await recording.discard(at);
      if (discarded.outcome !== "discarded") return discarded;
      const state = options.session.snapshot();
      if (state === null || state.activity === "completed") {
        return { outcome: "failed", reason: "session-mismatch" };
      }
      // GPS keeps advancing the session while the trace is deleted (a fix a second on a phone), so
      // an abandon stamped with the tap can precede it and be refused as a timestamp regression:
      // the track was gone and the ride ran on, "could not be discarded" (prod walk 2026-12-19).
      // The tap's instant stands when it still can, as Finish does with closeSession.
      const abandonAt = Date.parse(at) >= Date.parse(state.updatedAt) ? at : sessionInstantAtOrAfter(state.updatedAt, at);
      const abandoned = await options.session.dispatch(sessionAbandonedEvent(abandonAt));
      if (abandoned.outcome !== "applied" || abandoned.persistence !== "durable") {
        return { outcome: "failed", reason: "session-write-failed" };
      }
      options.pointer.clear();
      return { outcome: "discarded" };
    },
  };
}

function finishFailure(result: RecordingFinishResult): string {
  if (result.outcome === "finished") return "";
  return result.reason === "not-open"
    ? "The recording is not open. Open the ride again to recover it."
    : result.reason === "corrupt"
      ? "The trace is incomplete or corrupt, so it remains available for recovery."
      : "The trace could not be sealed. Check device storage and retry.";
}
