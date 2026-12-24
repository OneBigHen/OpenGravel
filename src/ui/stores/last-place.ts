/**
 * Where this phone last knew its rider to be, or last planned a ride from, so
 * the Library can open on rides near them. A page may only look for itself when
 * the browser says "granted", and an iPhone answers "prompt" for a rider who
 * allowed it a minute ago on the map: they got the country's best list instead
 * (owner, 2026-12-23). Kept on this device only, and rounded to about half a mile.
 */
import { LAST_PLACE_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import type { Coordinate } from "@/domain/ride/types";

/** Older than this it says more about a trip than about the rider. */
const KEEP_MS = 60 * 24 * 3_600_000;

const rounded = (degrees: number): number => Math.round(degrees * 100) / 100;

interface Saved { readonly lat: number; readonly lon: number; readonly at: number; readonly from: "fix" | "start" }

function read(now: number): Saved | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAST_PLACE_STORAGE_KEY) ?? "null") as Partial<Saved> | null;
    if (typeof saved?.lat !== "number" || typeof saved.lon !== "number" || typeof saved.at !== "number") return null;
    if (Math.abs(saved.lat) > 90 || Math.abs(saved.lon) > 180 || now - saved.at > KEEP_MS) return null;
    return { lat: saved.lat, lon: saved.lon, at: saved.at, from: saved.from === "fix" ? "fix" : "start" };
  } catch {
    return null;
  }
}

/** `start` is where a ride begins, which may be a trip away: it never replaces where the phone has been. */
export function rememberLastPlace({ lat, lon }: Coordinate, from: "fix" | "start", now = Date.now()): void {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (from === "start" && read(now)?.from === "fix")) return;
  try {
    window.localStorage.setItem(LAST_PLACE_STORAGE_KEY, JSON.stringify({ lat: rounded(lat), lon: rounded(lon), at: now, from } satisfies Saved));
  } catch {
    // No storage: the Library asks instead.
  }
}

export function readLastPlace(now = Date.now()): Coordinate | null {
  const saved = read(now);
  return saved === null ? null : { lat: saved.lat, lon: saved.lon };
}
