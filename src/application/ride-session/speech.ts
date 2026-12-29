/** Structured speech port and no-spam coordinator (08 §7). */

import type { StopId } from "@/domain/ride/ids";
import type { SessionInstructionId } from "@/domain/ride-session/ids";
import type { SessionInstruction } from "@/domain/ride-session/types";
import type { SpokenNext } from "./ride-focus-view-model";

/**
 * The distance bands (metres) one maneuver is announced in, farthest first: two
 * miles (3 218 m), half a mile (805 m) and hundred metres. A rider hears the
 * turn on the first measurement inside each band — so a turn that only becomes
 * next inside a band is still announced once, at the distance it really is — and
 * hears nothing after passing it. Announcements come from the *live* distance,
 * so the words always match where the rider actually is.
 */
export const SPEECH_STAGES_METERS: readonly number[] = [3_218, 805, 100];

/**
 * A turn first said from here on in is not said again at half a mile: a hundred
 * yards later it would be the same sentence. The last call, at a hundred metres,
 * always comes.
 */
export const HALF_MILE_SAID_METERS = 1_207;

/**
 * Structured guidance only. A browser/native adapter owns localization and
 * spoken copy; the navigation engine never fabricates a provider instruction.
 * `distanceMeters` is the distance measured on the frame that offered the cue,
 * not the distance the instruction was issued at.
 */
export interface SpeechCue {
  readonly instructionId: SessionInstructionId;
  readonly kind: SessionInstruction["kind"];
  readonly maneuver: SessionInstruction["maneuver"];
  readonly roadName: string | null;
  /** The provider-stated exit for a roundabout; absent when it stated none. */
  readonly exitNumber?: number | null;
  readonly distanceMeters: number;
  readonly targetStopId: StopId | null;
  /** "Use the right lane", where the lanes before this turn are mapped; said after it. */
  readonly lanes?: string;
  /** The turn straight after this one, too close behind it to be told in time. */
  readonly next?: SpokenNext;
  /** Where the last call belongs at this speed; a hundred metres when unknown. */
  readonly lastCallMeters?: number;
}

const LAST_CALL_METERS = 100;
const LAST_CALL_SECONDS = 8;
/** Eight seconds before the turn: time to hear it, look, and brake. A hundred metres is four at 55 mph. */
export const lastCallMeters = (speedMps: number | null): number =>
  speedMps === null || !Number.isFinite(speedMps) ? LAST_CALL_METERS : Math.round(Math.min(250, Math.max(LAST_CALL_METERS, speedMps * LAST_CALL_SECONDS)));
/** First told this close to its last call, a turn is told once: the same words a moment later are noise. */
const LAST_CALL_MARGIN = 1.5;

export interface SpeechPort {
  speak(cue: SpeechCue): Promise<void> | void;
  /**
   * A sentence that is not a maneuver: a Free Ride opportunity (COPILOT §6).
   * Adapters without it simply stay silent for such copy.
   */
  speakText?(text: string): Promise<void> | void;
  cancel?(): Promise<void> | void;
}

export interface SpeechState {
  readonly status: "idle" | "speaking" | "ready" | "unsupported" | "failed";
  readonly lastInstructionId: SessionInstructionId | null;
  readonly message: string | null;
}

export interface SpeechCoordinator {
  snapshot(): SpeechState;
  /**
   * Offers one maneuver measurement to the coordinator. True only when this
   * call actually spoke: the first measurement inside a band, or the first one
   * inside a nearer band than anything already spoken for this instruction.
   * A repeated call in the same band is silent, and a new instruction identity
   * starts the bands over.
   */
  announce(cue: SpeechCue, stillWanted?: () => boolean): Promise<boolean>;
  /**
   * A sentence that is not a maneuver (a surface change). Turns come first: it
   * waits for a turn being spoken instead of cutting it off, and it is dropped
   * (not spoken late) when `reset()` ran or `stillWanted()` says it no longer
   * applies by the time its turn comes. Returns whether playback was attempted.
   */
  announceText(text: string, stillWanted?: () => boolean): Promise<boolean>;
  /** Stops speech and forgets what was spoken; sentences still waiting are dropped. */
  reset(): Promise<void>;
}

/** The longest one sentence may hold the speech queue (the browser adapter gives up at 10 s). */
export const SPEECH_JOB_CAP_MS = 12_000;

export function createSpeechCoordinator(port: SpeechPort | null): SpeechCoordinator {
  // Per maneuver, the bands already announced. Keyed by identity so the next
  // turn is announced even at a distance the previous one already covered.
  let bands: { instructionId: SessionInstructionId; spoken: Set<number> } | null = null;
  let state: SpeechState = {
    status: port === null ? "unsupported" : "idle",
    lastInstructionId: null,
    message: port === null ? "Spoken guidance is not supported on this device." : null,
  };

  interface SpeechJob {
    readonly cue: SpeechCue | null;
    readonly say: () => Promise<void> | void | undefined;
    readonly stillWanted: () => boolean;
    readonly resolve: (spoken: boolean) => void;
  }
  let active: SpeechJob | null = null;
  let pendingTurn: SpeechJob | null = null;
  let pendingSurface: SpeechJob | null = null;

  function playNext(): void {
    if (active !== null) return;
    const job = pendingTurn ?? pendingSurface;
    if (job === null) return;
    if (job === pendingTurn) pendingTurn = null;
    else pendingSurface = null;
    if (!job.stillWanted()) {
      job.resolve(false);
      playNext();
      return;
    }

    active = job;
    const cue = job.cue;
    if (cue !== null) {
      state = { status: "speaking", lastInstructionId: cue.instructionId, message: null };
    }
    const complete = (spoken: boolean): void => {
      if (active !== job) return;
      active = null;
      if (cue !== null) {
        state = {
          status: spoken ? "ready" : "failed",
          lastInstructionId: cue.instructionId,
          message: spoken ? null : "Spoken guidance is unavailable.",
        };
      }
      job.resolve(cue === null || spoken);
      playNext();
    };
    // Invoke the adapter now so the first cue starts on the fix that issued it.
    // A platform that never reports the end of a sentence must not silence the
    // rest of the ride: after SPEECH_JOB_CAP_MS the queue moves on regardless.
    const cap = setTimeout(() => complete(true), SPEECH_JOB_CAP_MS);
    void new Promise<void>((resolve) => resolve(job.say())).then(
      () => { clearTimeout(cap); complete(true); },
      () => { clearTimeout(cap); complete(false); },
    );
  }

  function enqueue(
    cue: SpeechCue | null,
    say: SpeechJob["say"],
    stillWanted: SpeechJob["stillWanted"],
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const job = { cue, say, stillWanted, resolve };
      // Only the newest waiting cue of either kind can still describe the road ahead.
      if (cue === null) {
        pendingSurface?.resolve(false);
        pendingSurface = job;
      } else {
        pendingTurn?.resolve(false);
        pendingTurn = job;
      }
      playNext();
    });
  }

  return {
    snapshot(): SpeechState {
      return state;
    },

    announceText(text: string, stillWanted: () => boolean = () => true): Promise<boolean> {
      if (port?.speakText === undefined) return Promise.resolve(false);
      return enqueue(null, () => port.speakText?.(text), stillWanted);
    },

    async announce(cue: SpeechCue, stillWanted: () => boolean = () => true): Promise<boolean> {
      if (port === null) return false;
      if (bands === null || bands.instructionId !== cue.instructionId) {
        bands = { instructionId: cue.instructionId, spoken: new Set() };
      }
      const current = bands;
      const lastCall = cue.lastCallMeters ?? LAST_CALL_METERS;
      const reached = (threshold: number): boolean => cue.distanceMeters <= (threshold === LAST_CALL_METERS ? lastCall : threshold);
      // Going straight on asks nothing of the rider until the junction.
      const crossed = SPEECH_STAGES_METERS.filter((threshold) => reached(threshold) && (cue.kind !== "continue" || threshold === LAST_CALL_METERS));
      if (crossed.every((threshold) => current.spoken.has(threshold))) return false;
      return enqueue(cue, () => {
        // Count a band only when playback starts. A dropped cue can be
        // offered again, and a failed adapter still cannot spam the rider.
        for (const threshold of crossed) current.spoken.add(threshold);
        if (cue.distanceMeters <= HALF_MILE_SAID_METERS) current.spoken.add(805);
        if (cue.distanceMeters <= lastCall * LAST_CALL_MARGIN) current.spoken.add(LAST_CALL_METERS);
        return port.speak(cue);
      }, stillWanted);
    },

    async reset(): Promise<void> {
      bands = null;
      const discarded = [active, pendingTurn, pendingSurface];
      active = pendingTurn = pendingSurface = null;
      for (const job of discarded) job?.resolve(false);
      if (port === null) return;
      const idle: SpeechState = { status: "idle", lastInstructionId: null, message: null };
      state = idle;
      // The bridge can leave canceled promises pending. Reset immediately and
      // ignore results from the old job, including a late cancellation error.
      void new Promise<void>((resolve) => resolve(port.cancel?.())).catch(() => {
        if (state === idle) state = {
          status: "failed",
          lastInstructionId: null,
          message: "Spoken guidance could not be stopped.",
        };
      });
    },
  };
}
