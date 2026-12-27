/**
 * The RideSession controller — the application-layer owner of the physical
 * activity (02-ARCHITECTURE-CONTRACT §2.3, §14–§15;
 * 08-RIDE-NAVIGATION-AND-FREE-RIDE §1, §11–§13, §26;
 * 17-IMPLEMENTATION-PLAN Task 8.1; OGV-RID-001/002/005/008).
 *
 * The controller owns exactly three things the pure domain must not:
 *
 * 1. **The durable sequence.** It assigns the monotonic journal `seq`, appends
 *    ordinary events, and folds a *bounded batch* into a checkpoint
 *    when the batch fills (`SESSION_CHECKPOINT_EVENT_INTERVAL`) or the event is
 *    a state-machine boundary (start, pause, resume, completion, abandonment,
 *    mode change, ride revision). A checkpoint failure never loses the event:
 *    the append is the durable record and the next dispatch retries the fold.
 *    After an append failure the next write checkpoints a fully reduced state.
 *    A route change also checkpoints its binding and presentation together.
 * 2. **The live session.** `snapshot()` is the current frozen state; the state
 *    only ever advances through `reduce`, and writes are serialized so a slow
 *    journal write can never reorder the history.
 * 3. **Recovery.** `resume(sessionId)` reconstructs the state from the durable
 *    checkpoint plus the readable journal tail, reports every dropped or partial
 *    event, and then applies §13: a session that was moving comes back
 *    **paused**, with the reason recorded as an ordinary `interruption` pause in
 *    the same journal. The rider's explicit `session.resumed` is what starts it
 *    moving again, and until then position events are refused — so a pre-reload
 *    fix can never move the ride, and it can never be presented as current
 *    either, because freshness is derived from its age.
 *
 * The controller is a coordinator, not an authority: it holds no state of its
 * own beyond the session, derives nothing the domain does not derive, and writes
 * nothing the session did not already state.
 */

import type { RideId, StopId } from "@/domain/ride/ids";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import { deriveSessionNavigation } from "@/domain/ride-session/navigation";
import {
  modeChangedEvent,
  sessionAbandonedEvent,
  sessionCompletedEvent,
  sessionPausedEvent,
  recordingDiscardedEvent,
  sessionResumedEvent,
  sessionStartedEvent,
} from "@/domain/ride-session/create";
import { newRideSessionId, type RideSessionId } from "@/domain/ride-session/ids";
import type { RecordingId } from "@/domain/recording/ids";
import { reduce } from "@/domain/ride-session/reducer";
import type {
  RideSessionErrorCode,
  RideSessionEvent,
  RideSessionEventType,
  RideSessionMovingActivity,
  RideSessionState,
  SessionRouteBinding,
} from "@/domain/ride-session/types";
import type {
  DroppedSessionEvent,
  RideSessionJournalEntry,
  RideSessionRepositoryPort,
  SessionCheckpointWriteResult,
} from "@/application/persistence/ride-session-repository";
import type { RideFocusPointer } from "@/application/persistence/ride-focus-pointer";
import type { RideSessionNavigationPort } from "./ports/ride-session-navigation";
import { reconstructRideSession } from "./ride-session-recovery";

/**
 * How many applied events may sit in the journal tail before the controller
 * folds a checkpoint. Sixteen keeps the tail tiny (a checkpoint row holds the
 * latest position, never a trace) while making a checkpoint rare enough that a
 * 1 Hz position stream costs one small write per event and one fold every ~16 s.
 */
export const SESSION_CHECKPOINT_EVENT_INTERVAL = 16;

/**
 * Events that fold a checkpoint immediately, whatever the tail length: each one
 * changes what a crash would restore (the activity, the objective fence, or the
 * route answer), so it is worth the second write.
 */
export const SESSION_BOUNDARY_EVENT_TYPES: readonly RideSessionEventType[] = [
  "session.started",
  "session.paused",
  "session.resumed",
  "session.completed",
  "session.abandoned",
  "recording.started",
  "recording.discarded",
  "suggestions.changed",
  "mode.changed",
  "ride.revised",
];

export interface StartRideSessionInput {
  readonly activity: RideSessionMovingActivity;
  /** Route-free suggestions policy; Record defaults off, future Just ride on. */
  readonly suggestions?: "on" | "off";
  readonly rideId: RideId;
  readonly rideRevision: number;
  /** Required for `guided`; a Free Ride or track start has no answer to follow. */
  readonly route?: SessionRouteBinding | null;
  readonly itinerary?: readonly StopId[];
  readonly recordingId?: RecordingId | null;
  readonly sessionId?: RideSessionId;
  /** Defaults to the injected clock; explicit for a deterministic caller. */
  readonly at?: string;
}

export interface RideSessionControllerOptions {
  /**
   * Durable storage. Absent means an in-memory-only session: every command
   * reports `persistence: "unsaved"`, which is honest rather than optimistic.
   */
  readonly repository?: RideSessionRepositoryPort;
  /** The tab/writer that owns the session (checkpoint fencing). */
  readonly writerToken?: string;
  readonly now?: () => string;
  readonly checkpointInterval?: number;
}

/**
 * How durable the last command is. `durable` means the journal or checkpoint
 * preserves the command's result. `failed` means storage is behind live state.
 * `unsaved` means no repository is wired at all.
 */
export type SessionPersistenceStatus = "durable" | "failed" | "unsaved";

export interface RideSessionCommandResult {
  readonly outcome: "applied" | "rejected";
  readonly code?: RideSessionErrorCode;
  readonly message?: string;
  readonly state: RideSessionState | null;
  readonly persistence: SessionPersistenceStatus;
  readonly error?: unknown;
}

export type SessionRecoveryReport =
  | {
      readonly status: "restored";
      readonly state: RideSessionState;
      readonly checkpointSeq: number;
      readonly appliedEventCount: number;
      readonly droppedEvents: readonly DroppedSessionEvent[];
      /** `true` when this recovery applied §13's pause to a moving session. */
      readonly pausedByRecovery: boolean;
      readonly routePointer?: RideFocusPointer;
    }
  | { readonly status: "absent" }
  | {
      readonly status: "unrecoverable";
      readonly droppedEvents: readonly DroppedSessionEvent[];
    }
  | { readonly status: "unavailable"; readonly error: unknown };

export interface RideSessionController extends RideSessionNavigationPort {
  snapshot(): RideSessionState | null;
  /** Applies `session.started` through the reducer (one physical activity). */
  start(input: StartRideSessionInput): Promise<RideSessionCommandResult>;
  /** The only mutation entry after start. */
  dispatch(event: RideSessionEvent, routePointer?: RideFocusPointer): Promise<RideSessionCommandResult>;
  /** Presentation paired with the live route binding, including while storage is behind. */
  routePresentation(): RideFocusPointer | undefined;
  /** Durable reconstruction + §13 restore-paused, reporting dropped events. */
  resume(sessionId: RideSessionId): Promise<SessionRecoveryReport>;
  /** The last recovery this controller performed, if any. */
  recovery(): SessionRecoveryReport | null;
  /** Waits for queued commands and retries a failed journal from the current state. */
  flush(): Promise<void>;
  /** Whether the live session is ahead of its durable state. */
  journalWriteFailed(): boolean;
  /** Detaches the controller: later commands are refused, not queued. */
  dispose(): void;
}

/** One applied event on its way to storage, with the state it produced. */
interface JournaledEvent {
  readonly event: RideSessionEvent;
  readonly applied: RideSessionState;
  readonly presentation: RideFocusPointer | undefined;
}

function isMoving(state: RideSessionState): boolean {
  return (
    state.activity === "guided" || state.activity === "free" || state.activity === "track"
  );
}

export function createRideSessionController(
  options: RideSessionControllerOptions = {},
): RideSessionController {
  const repository = options.repository ?? null;
  const writerToken = options.writerToken ?? "ride-session";
  const now = options.now ?? ((): string => new Date().toISOString());
  const checkpointInterval = options.checkpointInterval ?? SESSION_CHECKPOINT_EVENT_INTERVAL;

  let state: RideSessionState | null = null;
  let lastSeq = 0;
  let uncheckpointed = 0;
  let lastRecovery: SessionRecoveryReport | null = null;
  let disposed = false;
  let chain: Promise<unknown> = Promise.resolve();
  let failedJournal: RideSessionId | null = null;
  let routePresentation: RideFocusPointer | undefined;
  /** Events queued for one journal write that has not begun (see {@link journal}). */
  let waiting: { readonly batch: JournaledEvent[]; readonly saved: Promise<SessionPersistenceStatus> } | null = null;

  /**
   * Serializes durable writes. `dispatch` awaits its own write, and a write that
   * fails still resolves the chain, so one storage error cannot block the queue.
   */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    // Whatever is queued now runs before `work`, so no later event may join it.
    waiting = null;
    const run = chain.then(work, work);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** One folded write recovers the entire live state with no queued event backlog.
   * The durable head is fenced and advanced only when replacement commits. */
  async function saveSnapshot(
    applied: RideSessionState,
    routePointer?: RideFocusPointer,
  ): Promise<boolean> {
    // A head that moved under us (a write that committed but reported an error, another tab, a
    // journal gap at resume) would refuse every later save, Finish included. The snapshot is the
    // whole live ride, so line up with the real head once and write it again.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const seq = lastSeq + 1;
      let saved: SessionCheckpointWriteResult | undefined;
      try {
        saved = await repository?.checkpoint({
          state: applied,
          checkpointSeq: seq,
          writerToken,
          expectedHeadSeq: lastSeq,
          ...(routePointer === undefined ? {} : { routePointer }),
        });
      } catch {
        return false;
      }
      if (saved?.ok === true) {
        lastSeq = seq;
        uncheckpointed = 0;
        failedJournal = null;
        return true;
      }
      if (saved?.reason !== "stale-checkpoint" || saved.durableHeadSeq === undefined) return false;
      // Never bring an ended ride back: another tab may have finished or discarded it.
      const wouldReopen = saved.durableEnded === true && applied.activity !== "completed";
      if (wouldReopen || saved.durableHeadSeq === lastSeq) return false;
      // Adopted even if the retry below fails, so the next save starts from the real head.
      lastSeq = saved.durableHeadSeq;
    }
    return false;
  }

  /**
   * Queues one event for the journal, together with any others still waiting.
   * One write per GPS fix let the queue grow through a whole ride on a device
   * whose storage could not keep up with a fix a second, until Finish gave up on
   * it (live QA 2026-12-22). Written together, the queue is never more than one
   * write long, in the same order and with the same sequence numbers.
   */
  function journal(entry: JournaledEvent): Promise<SessionPersistenceStatus> {
    if (waiting !== null) {
      waiting.batch.push(entry);
      return waiting.saved;
    }
    const batch = [entry];
    const saved = enqueue(() => {
      if (waiting?.batch === batch) waiting = null;
      return persist(batch, false);
    });
    waiting = { batch, saved };
    return saved;
  }

  async function persist(
    batch: readonly JournaledEvent[],
    routeChanged: boolean,
  ): Promise<SessionPersistenceStatus> {
    const latest = batch[batch.length - 1];
    if (repository === null || latest === undefined) return "unsaved";
    const { applied, presentation } = latest;
    if (routeChanged || failedJournal === applied.sessionId) {
      if (await saveSnapshot(applied, presentation)) return "durable";
      failedJournal = applied.sessionId;
      return "failed";
    }

    const seq = lastSeq + batch.length;
    let appended = false;
    try {
      const first = lastSeq + 1;
      const entries: readonly RideSessionJournalEntry[] = batch.map(({ event }, index) => ({ seq: first + index, event }));
      appended = (await repository.appendEvents(applied.sessionId, entries)).ok;
    } catch {
      // A failed append leaves a gap between the live and durable state.
    }
    if (!appended) {
      failedJournal = applied.sessionId;
      return "failed";
    }

    lastSeq = seq;
    uncheckpointed += batch.length;
    if (batch.some(({ event }) => SESSION_BOUNDARY_EVENT_TYPES.includes(event.type)) || uncheckpointed >= checkpointInterval) {
      try {
        const folded = await repository.checkpoint({ state: applied, checkpointSeq: seq, writerToken });
        if (folded.ok) uncheckpointed = 0;
      } catch {
        // The append is already durable and the next command can retry the fold.
      }
    }
    return "durable";
  }

  /**
   * Phones set their clock back when they hear the right time again. What happens now still
   * comes after what already happened: otherwise Resume, Finish and every GPS fix would be
   * refused as out of order until the clock caught up, on a ride that said "Ride paused".
   */
  function inOrder(event: RideSessionEvent): RideSessionEvent {
    if (state === null || event.type === "session.started" || !(Date.parse(event.at) < Date.parse(state.updatedAt))) return event;
    return { ...event, at: state.updatedAt };
  }

  async function applyEvent(
    asked: RideSessionEvent,
    routePointer?: RideFocusPointer,
  ): Promise<RideSessionCommandResult> {
    const event = inOrder(asked);
    if (disposed) {
      return { outcome: "rejected", code: "no-session", message: "the ride-session controller is disposed", state, persistence: "unsaved" };
    }
    const newSession = state?.activity === "completed" && event.type === "session.started" && state.sessionId !== event.sessionId;
    if (newSession && state !== null) {
      const prior = state;
      const priorPresentation = routePresentation;
      // The old session's writes must settle before reusing its sequence counter.
      return enqueue(async () => {
        if (state !== prior) return { outcome: "rejected", state, persistence: "failed" };
        if (failedJournal === prior.sessionId && !await saveSnapshot(prior, priorPresentation)) {
          return { outcome: "rejected", state, persistence: "failed", message: "The previous ride could not be saved." };
        }
        const outcome = reduce(null, event);
        if (outcome.outcome === "rejected") return { ...outcome, state, persistence: "unsaved" };
        lastSeq = 0;
        uncheckpointed = 0;
        routePresentation = undefined;
        state = outcome.state;
        const persistence = await persist([{ event, applied: outcome.state, presentation: undefined }], false);
        return { outcome: "applied", state: outcome.state, persistence };
      });
    }
    const outcome = reduce(state, event);
    if (outcome.outcome === "rejected") {
      return {
        outcome: "rejected",
        code: outcome.code,
        message: outcome.message,
        state,
        persistence: repository === null ? "unsaved" : failedJournal !== null ? "failed" : "durable",
      };
    }
    const applied = outcome.state;
    if (routePointer !== undefined && (routePointer.sessionId !== applied.sessionId || routePointer.rideId !== applied.plan.rideId)) {
      return { outcome: "rejected", code: "invalid-plan", state, persistence: "failed" };
    }
    if (routePointer !== undefined || event.type === "mode.changed" || event.type === "ride.revised") {
      routePresentation = routePointer;
    }
    // Guidance reads state in the same stack as dispatch, even when storage is slow.
    state = applied;
    const presentation = routePresentation;
    const entry: JournaledEvent = { event, applied, presentation };
    const persistence = await (routePointer === undefined ? journal(entry) : enqueue(() => persist([entry], true)));
    return { outcome: "applied", state: applied, persistence };
  }

  return {
    snapshot(): RideSessionState | null {
      return state;
    },

    navigationState(): SessionNavigationState | null {
      return state === null ? null : deriveSessionNavigation(state, { now: now() });
    },

    async start(input: StartRideSessionInput): Promise<RideSessionCommandResult> {
      const event = sessionStartedEvent({
        at: input.at ?? now(),
        activity: input.activity,
        plan: {
          rideId: input.rideId,
          rideRevision: input.rideRevision,
          route: input.route ?? null,
        },
        sessionId: input.sessionId ?? newRideSessionId(),
        itinerary: input.itinerary ?? [],
        recordingId: input.recordingId ?? null,
        suggestions: input.suggestions ?? "off",
      });
      return applyEvent(event);
    },

    dispatch(event: RideSessionEvent, routePointer?: RideFocusPointer): Promise<RideSessionCommandResult> {
      return applyEvent(event, routePointer);
    },

    routePresentation(): RideFocusPointer | undefined {
      return routePresentation;
    },

    async resume(sessionId: RideSessionId): Promise<SessionRecoveryReport> {
      const report = await enqueue(async (): Promise<SessionRecoveryReport> => {
        if (repository === null) {
          return { status: "unavailable", error: new Error("no ride-session repository is wired") };
        }
        const before = state;
        const keepLive = (): SessionRecoveryReport => state?.sessionId === sessionId
          ? { status: "restored", state, checkpointSeq: lastSeq - uncheckpointed, appliedEventCount: 0,
              droppedEvents: [], pausedByRecovery: false,
              ...(routePresentation === undefined ? {} : { routePointer: routePresentation }) }
          : { status: "unavailable", error: new Error("another ride is active in this controller") };
        // A remount during an outage must not replace the live ride with its
        // older durable prefix. New commands can also apply during the read.
        if (failedJournal !== null) return keepLive();
        let loaded;
        try {
          loaded = await repository.loadSession(sessionId);
        } catch (error: unknown) {
          return { status: "unavailable", error };
        }
        if (state !== before) return keepLive();
        if (loaded === null) return { status: "absent" };
        const reconstruction = reconstructRideSession(loaded, sessionId);
        if (reconstruction.state === null) {
          return { status: "unrecoverable", droppedEvents: reconstruction.droppedEvents };
        }

        const reconstructed = reconstruction.state;
        state = reconstructed;
        routePresentation = loaded.checkpoint?.routePointer;
        failedJournal = null;
        lastSeq = reconstruction.checkpointSeq + reconstruction.appliedEventCount;
        uncheckpointed = reconstruction.appliedEventCount;

        return {
          status: "restored",
          state: reconstructed,
          checkpointSeq: reconstruction.checkpointSeq,
          appliedEventCount: reconstruction.appliedEventCount,
          droppedEvents: reconstruction.droppedEvents,
          pausedByRecovery: false,
          ...(routePresentation === undefined ? {} : { routePointer: routePresentation }),
        };
      });
      // Restore-paused is an ordinary event and joins the same write queue.
      if (report.status === "restored" && isMoving(report.state) && state === report.state) {
        const pause = await applyEvent(sessionPausedEvent(now(), "interruption"));
        if (pause.outcome === "applied" && pause.state !== null) {
          lastRecovery = { ...report, state: pause.state, pausedByRecovery: true };
          return lastRecovery;
        }
      }
      lastRecovery = report;
      return report;
    },

    recovery(): SessionRecoveryReport | null {
      return lastRecovery;
    },

    async flush(): Promise<void> {
      const snapshot = state;
      const presentation = routePresentation;
      await enqueue(async () => {
        if (snapshot !== null && failedJournal === snapshot.sessionId) await saveSnapshot(snapshot, presentation);
      });
    },

    journalWriteFailed(): boolean {
      return failedJournal !== null && failedJournal === state?.sessionId;
    },

    dispose(): void {
      disposed = true;
    },
  };
}

/** Re-exported for a caller that builds a mode change from the same module. */
export {
  modeChangedEvent,
  sessionAbandonedEvent,
  sessionCompletedEvent,
  sessionPausedEvent,
  sessionResumedEvent,
  recordingDiscardedEvent,
};
