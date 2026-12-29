/**
 * The rider's "mute voice" choice (the ride screen's speaker button). It lives
 * outside the ride session: muting is a preference, not a ride event, so it
 * survives a reload and the next ride. Turn alerts (a tap, the Lock Screen)
 * still fire while muted; only the spoken words stop.
 */

import { VOICE_MUTED_STORAGE_KEY } from "@/application/persistence/local-data-keys";

import type { SpeechPort } from "./speech";

const listeners = new Set<() => void>();
let muted: boolean | null = null;

export function isVoiceMuted(): boolean {
  if (muted === null) {
    try {
      muted = globalThis.localStorage?.getItem(VOICE_MUTED_STORAGE_KEY) === "1";
    } catch {
      muted = false;
    }
  }
  return muted;
}

export function setVoiceMuted(next: boolean): void {
  muted = next;
  try {
    globalThis.localStorage?.setItem(VOICE_MUTED_STORAGE_KEY, next ? "1" : "0");
  } catch {
    // Private mode: the choice lasts this page only.
  }
  for (const listener of listeners) listener();
}

export function subscribeVoiceMuted(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** On the ride screen this port speaks; with the phone locked or another app in front the app's own navigator does, and this one is still. */
export function speechOnScreen(port: SpeechPort, onScreen: () => boolean): SpeechPort {
  return {
    speak: (cue) => (onScreen() ? port.speak(cue) : undefined),
    ...(port.speakText === undefined ? {} : { speakText: (text: string) => (onScreen() ? port.speakText?.(text) : undefined) }),
    ...(port.cancel === undefined ? {} : { cancel: () => port.cancel?.() }),
  };
}

/** A speech port that says nothing while the rider has muted the voice. */
export function mutableSpeech(port: SpeechPort): SpeechPort {
  return {
    speak(cue) {
      if (isVoiceMuted()) return;
      return port.speak(cue);
    },
    ...(port.speakText === undefined ? {} : {
      speakText(text: string) {
        if (isVoiceMuted()) return;
        return port.speakText?.(text);
      },
    }),
    ...(port.cancel === undefined ? {} : { cancel: () => port.cancel?.() }),
  };
}
