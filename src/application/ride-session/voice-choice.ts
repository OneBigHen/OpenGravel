/**
 * Which of the phone's own voices reads the turns. The one a phone starts with
 * is its smallest; a "Premium" or "Enhanced" voice the rider has downloaded
 * sounds like a person, and is used without being asked.
 */

import { VOICE_CHOICE_STORAGE_KEY } from "@/application/persistence/local-data-keys";

export interface DeviceVoice {
  readonly id: string;
  readonly name: string;
  readonly lang: string;
  /** Its place in the device's own list, which is how the app's speech plugin is told. */
  readonly index: number;
}
export interface OfferedVoice extends DeviceVoice { readonly label: string; readonly grade: Grade }
/** 3 sounds like a person, 2 nearly, 1 is what every phone starts with. */
export type Grade = 1 | 2 | 3;

/** Joke voices and the robotic ones kept for old times' sake. */
const NOT_FOR_TURNS = /eloquence|speech\.synthesis\.voice\.|\b(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|kathy|ralph)\b/i;
/** Between voices as good as each other, the clearest over wind first. */
const LIKED = ["zoe", "ava", "evan", "nathan", "joelle", "nicky", "aaron", "allison", "samantha"];

function gradeOf({ id, name }: DeviceVoice): Grade {
  const words = `${id} ${name}`;
  if (/premium|natural|neural/i.test(words)) return 3;
  return /enhanced|siri|google|\balex\b/i.test(words) ? 2 : 1;
}
const liked = ({ name }: DeviceVoice): number => { const at = LIKED.findIndex((one) => name.toLowerCase().includes(one)); return at < 0 ? LIKED.length : at; };
const PLACES: Readonly<Record<string, string>> = { "en-GB": "British", "en-AU": "Australian", "en-IE": "Irish", "en-ZA": "South African", "en-IN": "Indian" };

function labelOf(voice: DeviceVoice): string {
  const name = voice.name.replace(/\s*\((premium|enhanced)\)/i, "").replace(/^(microsoft|google)\s+/i, "").replace(/\s+(online|desktop)?\s*(\(natural\))?\s*-\s*english.*$/i, "").trim();
  const place = PLACES[voice.lang.replace("_", "-")];
  return place === undefined ? name : `${name}, ${place}`;
}

/** English voices fit to read a turn, the best first, one of each person. */
export function offeredVoices(voices: readonly DeviceVoice[]): readonly OfferedVoice[] {
  const american = ({ lang }: DeviceVoice): number => (/^en[-_]US$/i.test(lang) ? 0 : 1);
  const fit = voices.filter((voice) => /^en([-_]|$)/i.test(voice.lang) && !NOT_FOR_TURNS.test(`${voice.id} ${voice.name}`))
    .map((voice): OfferedVoice => ({ ...voice, label: labelOf(voice), grade: gradeOf(voice) }))
    .sort((a, b) => b.grade - a.grade || american(a) - american(b) || liked(a) - liked(b) || a.index - b.index);
  return fit.filter((voice, at) => fit.findIndex(({ label }) => label === voice.label) === at);
}

/** The voice to use: the rider's own pick while it is still on the phone, else the best American one better than the phone's default. */
export function voiceToUse(voices: readonly OfferedVoice[], chosenId: string | null): OfferedVoice | null {
  return voices.find(({ id }) => id === chosenId) ?? voices.find(({ grade, lang }) => grade > 1 && /^en[-_]US$/i.test(lang)) ?? null;
}

const listeners = new Set<() => void>();
let chosen: string | null | undefined;
export function readVoiceChoice(): string | null {
  if (chosen === undefined) {
    if (typeof window === "undefined") return null;
    try { chosen = window.localStorage.getItem(VOICE_CHOICE_STORAGE_KEY); } catch { chosen = null; }
  }
  return chosen;
}
export function chooseVoice(id: string): void {
  chosen = id;
  try { window.localStorage.setItem(VOICE_CHOICE_STORAGE_KEY, id); } catch { /* Kept for this page. */ }
  for (const listener of listeners) listener();
}
export function watchVoiceChoice(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What the ride screen needs of the device to offer its voices. */
export interface RideVoices {
  /** The voices on the device now, best first; asked again each time, for one may have just been downloaded. */
  list(): Promise<readonly OfferedVoice[]>;
  /** Reads one sentence in the voice in use, muted or not: the rider asked to hear it. */
  hear(): void;
  /** In the iPhone app, where better voices are downloaded in the phone's settings. */
  readonly onPhone: boolean;
}
