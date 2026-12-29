/** The voices on this device: the app's from its speech plugin, a browser's from the page. The last list answers at once, so a turn never waits for it. */

import { offeredVoices, readVoiceChoice, voiceToUse, type DeviceVoice, type OfferedVoice } from "@/application/ride-session/voice-choice";

interface ListedVoice { readonly name?: unknown; readonly lang?: unknown; readonly voiceURI?: unknown }
interface VoiceScope {
  readonly Capacitor?: { readonly isNativePlatform?: () => boolean; readonly Plugins?: { readonly TextToSpeech?: { getSupportedVoices?(): Promise<{ readonly voices?: readonly ListedVoice[] }> } } };
  readonly speechSynthesis?: Pick<SpeechSynthesis, "getVoices">;
}

let offered: readonly OfferedVoice[] = [];

const asVoices = (listed: readonly ListedVoice[]): readonly DeviceVoice[] => listed.flatMap(({ name, lang, voiceURI }, index) =>
  typeof name === "string" && typeof lang === "string" && typeof voiceURI === "string" ? [{ id: voiceURI, name, lang, index }] : []);

/** Asks the device again. A device that will not say keeps its own voice. */
export async function loadDeviceVoices(scope: VoiceScope = globalThis as VoiceScope): Promise<readonly OfferedVoice[]> {
  try {
    const plugin = scope.Capacitor?.isNativePlatform?.() === true ? scope.Capacitor.Plugins?.TextToSpeech : undefined;
    const listed = typeof plugin?.getSupportedVoices === "function" ? (await plugin.getSupportedVoices()).voices : scope.speechSynthesis?.getVoices();
    if (listed !== undefined && listed.length > 0) offered = offeredVoices(asVoices(listed));
  } catch { /* The last list stands. */ }
  return offered;
}

/** The voice in use, from the last list; `null` leaves it to the device. */
export const deviceVoice = (): OfferedVoice | null => voiceToUse(offered, readVoiceChoice());
