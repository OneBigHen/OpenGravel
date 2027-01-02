/**
 * What the rider wants on the ride screen and in their ear. Everything is on
 * until it is switched off, and what is off the screen is not said either.
 * Turns, "turn around" and crash checks are never on this list.
 */

import { RIDE_HIDDEN_STORAGE_KEY } from "@/application/persistence/local-data-keys";

export interface RideItem { readonly id: RideItemId; readonly label: string }
export type RideItemId =
  | "weather" | "storms" | "hazards" | "stops" | "lanes" | "surface" | "speed" | "limit"
  | "say-bends" | "say-surface" | "say-sun" | "say-ahead";

export const SCREEN_ITEMS: readonly RideItem[] = [
  { id: "weather", label: "Weather and sunset" },
  { id: "storms", label: "Storm warnings" },
  { id: "hazards", label: "Road work, bends, water and tracks" },
  { id: "stops", label: "Nice stops ahead" },
  { id: "lanes", label: "Lanes at a turn" },
  { id: "surface", label: "Surface coming up" },
  { id: "speed", label: "Your speed" },
  { id: "limit", label: "Speed limit" },
];
export const VOICE_ITEMS: readonly RideItem[] = [
  { id: "say-bends", label: "Tight bends" },
  { id: "say-surface", label: "Gravel and pavement" },
  { id: "say-sun", label: "Sun in your eyes" },
  { id: "say-ahead", label: "Weather and road warnings" },
];
const KNOWN = new Set<string>([...SCREEN_ITEMS, ...VOICE_ITEMS].map(({ id }) => id));

const NOTHING: ReadonlySet<RideItemId> = new Set();
const listeners = new Set<() => void>();
let hidden: ReadonlySet<RideItemId> | null = null;

export function readRideHidden(): ReadonlySet<RideItemId> {
  if (hidden === null) {
    if (typeof window === "undefined") return NOTHING;
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(RIDE_HIDDEN_STORAGE_KEY); } catch { /* A private window: everything on. */ }
    hidden = new Set((stored ?? "").split(",").filter((id): id is RideItemId => KNOWN.has(id)));
  }
  return hidden;
}

export function setRideItem(id: RideItemId, on: boolean): void {
  const next = new Set(readRideHidden());
  if (on) next.delete(id); else next.add(id);
  hidden = next;
  try {
    if (next.size === 0) window.localStorage.removeItem(RIDE_HIDDEN_STORAGE_KEY);
    else window.localStorage.setItem(RIDE_HIDDEN_STORAGE_KEY, [...next].join(","));
  } catch { /* Kept for this page. */ }
  for (const listener of listeners) listener();
}

export function watchRideHidden(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const noRideHidden = (): ReadonlySet<RideItemId> => NOTHING;
