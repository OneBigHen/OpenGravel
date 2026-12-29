"use client";

/** Menu: what is on the ride screen, what the voice says, and which voice says it. One switch each, big enough for a glove. */

import { useEffect, useState, useSyncExternalStore } from "react";

import { noRideHidden, readRideHidden, SCREEN_ITEMS, setRideItem, VOICE_ITEMS, watchRideHidden, type RideItem } from "@/application/ride-session/ride-shown";
import { chooseVoice, readVoiceChoice, voiceToUse, watchVoiceChoice, type OfferedVoice, type RideVoices } from "@/application/ride-session/voice-choice";

/** As many as fit without a list to scroll through. */
const VOICES_SHOWN = 5;

export const useRideHidden = () => useSyncExternalStore(watchRideHidden, readRideHidden, noRideHidden);

function Switches({ items }: { readonly items: readonly RideItem[] }) {
  const hidden = useRideHidden();
  return items.map(({ id, label }) => {
    const on = !hidden.has(id);
    return (
      <button key={id} type="button" className="og-ride__switch-row" role="switch" aria-checked={on} data-testid={`ride-shown-${id}`} onClick={(): void => setRideItem(id, !on)}>
        <span className="og-ride__switch-row-label">{label}</span>
        <span className="og-ride__switch" aria-hidden="true" data-on={on ? "true" : "false"}><span className="og-ride__switch-knob" /></span>
      </button>
    );
  });
}

export function RideShownRow() {
  const hidden = useRideHidden();
  const off = SCREEN_ITEMS.filter(({ id }) => hidden.has(id)).length;
  return (
    <details className="og-ride__more" data-testid="ride-shown">
      <summary className="og-ride__sheet-row">
        <span className="og-ride__sheet-row-label">Show or hide</span>
        <span className="og-ride__sheet-row-hint">{off === 0 ? "Weather, stops, speed" : `${off} hidden`}</span>
      </summary>
      <Switches items={SCREEN_ITEMS} />
    </details>
  );
}

function VoicePicker({ voices }: { readonly voices: RideVoices }) {
  const chosen = useSyncExternalStore(watchVoiceChoice, readVoiceChoice, () => null);
  const [offered, setOffered] = useState<readonly OfferedVoice[]>([]);
  useEffect(() => {
    let gone = false;
    const ask = (): void => { void voices.list().then((list) => { if (!gone) setOffered(list); }); };
    ask();
    // Back from the phone's settings with a new voice.
    document.addEventListener("visibilitychange", ask);
    return () => { gone = true; document.removeEventListener("visibilitychange", ask); };
  }, [voices]);
  if (offered.length === 0) return null;
  const used = voiceToUse(offered, chosen);
  const first = offered.slice(0, VOICES_SHOWN);
  const shown = used === null || first.includes(used) ? first : [used, ...first.slice(1)];
  return (
    <div role="radiogroup" aria-label="Voice" data-testid="ride-voices">
      {shown.map((voice) => (
        <button key={voice.id} type="button" role="radio" className="og-ride__switch-row" aria-checked={voice.id === used?.id} data-testid="ride-voice-option"
          onClick={(): void => { chooseVoice(voice.id); voices.hear(); }}>
          <span className="og-ride__switch-row-label">{voice.label}</span>
          <span className="og-ride__sheet-row-hint">{voice.id === used?.id ? "In use" : voice.grade === 1 ? "Basic" : "Natural"}</span>
        </button>
      ))}
      {!voices.onPhone || offered.some(({ grade }) => grade === 3) ? null : (
        <p className="og-ride__sheet-row-hint" data-testid="ride-voice-tip">For a voice that sounds like a person: iPhone Settings, Accessibility, Read &amp; Speak, Voices, English, then get Ava or Zoe (Premium).</p>
      )}
    </div>
  );
}

export function RideVoiceRow({ voices }: { readonly voices: RideVoices | undefined }) {
  return (
    <details className="og-ride__more" data-testid="ride-voice-row">
      <summary className="og-ride__sheet-row">
        <span className="og-ride__sheet-row-label">Voice</span>
        <span className="og-ride__sheet-row-hint">Who speaks, and what about</span>
      </summary>
      {voices === undefined ? null : <VoicePicker voices={voices} />}
      <p className="og-ride__sheet-row-hint">Turns are always said. Also say:</p>
      <Switches items={VOICE_ITEMS} />
    </details>
  );
}
