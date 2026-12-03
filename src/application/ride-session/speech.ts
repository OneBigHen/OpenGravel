/** Structured speech port and no-spam coordinator (08 §7). */

import type { StopId } from "@/domain/ride/ids";
import type { SessionInstructionId } from "@/domain/ride-session/ids";
import type { SessionInstruction } from "@/domain/ride-session/types";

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
}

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
  announce(cue: SpeechCue): Promise<boolean>;
  /**
   * A sentence that is not a maneuver (a surface change). Turns come first: it
   * waits for a turn being spoken instead of cutting it off, and it is dropped
   * (not spoken late) when `reset()` ran or `stillWanted()` says it no longer
   * applies by the time its turn comes.
   */
  announceText(text: string, stillWanted?: () => boolean): Promise<void>;
  /** Stops speech and forgets what was spoken; sentences still waiting are dropped. */
  reset(): Promise<void>;
}

export function createSpeechCoordinator(port: SpeechPort | null): SpeechCoordinator {
  // Per maneuver, the bands already announced. Keyed by identity so the next
  // turn is announced even at a distance the previous one already covered.
  let bands: { instructionId: SessionInstructionId; spoken: Set<number> } | null = null;
  let state: SpeechState = {
    status: port === null ? "unsupported" : "idle",
    lastInstructionId: null,
    message: port === null ? "Spoken guidance is not supported on this device." : null,
  };

  /** The turn being spoken now; a sentence waits for it, never talks over it. */
  let turnInProgress: Promise<unknown> | null = null;
  /** Bumped by `reset()`: a sentence that waited across a reset is stale. */
  let generation = 0;

  return {
    snapshot(): SpeechState {
      return state;
    },

    async announceText(text: string, stillWanted: () => boolean = () => true): Promise<void> {
      if (port?.speakText === undefined) return;
      const issuedIn = generation;
      while (turnInProgress !== null && issuedIn === generation) await turnInProgress;
      if (issuedIn !== generation || !stillWanted()) return;
      try {
        await port.speakText(text);
      } catch {
        // A sentence that fails to speak never stops the ride.
      }
    },

    async announce(cue: SpeechCue): Promise<boolean> {
      if (port === null) return false;
      if (bands === null || bands.instructionId !== cue.instructionId) {
        bands = { instructionId: cue.instructionId, spoken: new Set() };
      }
      const current = bands;
      const crossed = SPEECH_STAGES_METERS.filter(
        (threshold) => cue.distanceMeters <= threshold,
      );
      if (crossed.every((threshold) => current.spoken.has(threshold))) return false;
      // Fence every crossed band before awaiting: two fixes cannot race the same
      // band into the speech queue, a jump across several bands speaks once, and
      // a failing adapter cannot retry-spam every second.
      for (const threshold of crossed) current.spoken.add(threshold);
      state = {
        status: "speaking",
        lastInstructionId: cue.instructionId,
        message: null,
      };
      const speaking = new Promise<void>((resolve) => resolve(port.speak(cue)));
      const settled = speaking.then(() => undefined, () => undefined);
      turnInProgress = settled;
      try {
        await speaking;
        state = {
          status: "ready",
          lastInstructionId: cue.instructionId,
          message: null,
        };
        return true;
      } catch {
        state = {
          status: "failed",
          lastInstructionId: cue.instructionId,
          message: "Spoken guidance is unavailable.",
        };
        return false;
      } finally {
        if (turnInProgress === settled) turnInProgress = null;
      }
    },

    async reset(): Promise<void> {
      bands = null;
      generation += 1;
      turnInProgress = null;
      if (port === null) return;
      try {
        await port.cancel?.();
        state = { status: "idle", lastInstructionId: null, message: null };
      } catch {
        state = {
          status: "failed",
          lastInstructionId: null,
          message: "Spoken guidance could not be stopped.",
        };
      }
    },
  };
}
