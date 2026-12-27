/**
 * "Ride to the start": a rider who is nowhere near a ride's start asks to be
 * routed there, then along the ride, as one ride.
 *
 * The ride screen already knows how to do this once a ride has started far
 * from its line ("Head to the start", DV-07): it asks the normal router for the
 * way there and joins it to the ride's own line in the same session. This note
 * only carries the rider's decision across the page changes between the card
 * they tapped and the ride screen, so the question is not asked a second time.
 * The stored note holds no geometry; the way to the start is always planned by the router.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import { isApproachStyle, type ApproachStyle, type DayPick } from "./approach-style";

export const APPROACH_STORAGE_KEY = "opengravel.ride.approach";
/** A tapped "Ride to the start" that is never followed through goes stale. */
export const APPROACH_TTL_MS = 10 * 60_000;
/**
 * "Ride this" from far away opens the ride for a look first; the rider may read
 * it for a while before pressing Start, and Start still means "from here".
 */
export const PREVIEW_APPROACH_TTL_MS = 3 * 60 * 60_000;
/** Closer than this the start is where the rider already is. */
export const APPROACH_MIN_METERS = 3_219;

const METERS_PER_MILE = 1609.344;

export interface ApproachStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface ApproachNote {
  readonly rideId: string;
  readonly requestedAt: number;
  /**
   * True for "Ride to the start" (the ride starts by itself); false for "Ride
   * this" from far away (the rider looks first and presses Start).
   */
  readonly autoStart: boolean;
  /** How far the start was from the rider when they asked, when it was known. */
  readonly meters?: number;
  /** The way there the rider picked on the ride's page (#532); absent plans it in the ride's own style. */
  readonly style?: ApproachStyle;
  /** The way back to where they set out from, when they picked one (#533). */
  readonly back?: ApproachStyle;
}

function browserStorage(): ApproachStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Metres from the rider to a ride's first point. */
export function distanceToRideStartMeters(rider: Coordinate, start: Coordinate): number {
  return haversine(rider, start);
}

/** True when the start is far enough away that riding to it is its own job. */
export function needsApproach(meters: number): boolean {
  return Number.isFinite(meters) && meters > APPROACH_MIN_METERS;
}

/** "Ride to the start · 40 mi", or null when the start is near or unknown. */
export function approachLabel(meters: number): string | null {
  const away = spokenApproach(meters);
  return away === null ? null : `Ride to the start · ${away}`;
}

/** "40 mi", or null when the start is near or unknown. */
function spokenApproach(meters: number): string | null {
  if (!needsApproach(meters)) return null;
  const miles = meters / METERS_PER_MILE;
  // Fives past 25 mi, as the route page's "Starts 70 mi from you" says it, so
  // the two never read 70 and 69 for the same straight-line distance.
  const spoken = miles < 25 ? miles.toFixed(0) : String(Math.round(miles / 5) * 5);
  return `${spoken} mi`;
}

// Only for the client-side Library → planner transition, never for guidance.
let opening: { rideId: string; requestedAt: number; line: readonly Coordinate[] } | null = null;

export function startingLine(options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {}): readonly Coordinate[] | null {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? Date.now();
  if (opening === null || storage === null || now >= opening.requestedAt + STARTING_MS) return null;
  const note = read(storage, now);
  return note?.autoStart && note.rideId === opening.rideId && note.requestedAt === opening.requestedAt ? opening.line : null;
}

/** Remember that this ride is to be ridden from where the rider is now. */
export function requestApproach(
  rideId: string,
  options: { readonly storage?: ApproachStorage | null; readonly now?: number; readonly autoStart?: boolean; readonly preview?: readonly Coordinate[]; readonly meters?: number; readonly style?: ApproachStyle; readonly back?: ApproachStyle } = {},
): void {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return;
  try {
    const now = options.now ?? Date.now();
    // Asked again for the same ride: how far it is was already known.
    const known = read(storage, now);
    const meters = options.meters ?? (known?.rideId === rideId ? known.meters : undefined);
    const style = options.style ?? (known?.rideId === rideId ? known.style : undefined);
    const back = options.back ?? (options.style === undefined && known?.rideId === rideId ? known.back : undefined);
    const note: ApproachNote = { rideId, requestedAt: now, autoStart: options.autoStart !== false, ...(meters === undefined ? {} : { meters }), ...(style === undefined ? {} : { style }), ...(back === undefined ? {} : { back }) };
    storage.setItem(APPROACH_STORAGE_KEY, JSON.stringify(note));
    opening = note.autoStart && options.preview ? { rideId, requestedAt: now, line: options.preview } : null;
  } catch {
    // Without the note the ride screen asks the ordinary question instead.
  }
}

function read(storage: ApproachStorage, now: number): ApproachNote | null {
  try {
    const raw = storage.getItem(APPROACH_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<ApproachNote>;
    if (typeof parsed.rideId !== "string" || typeof parsed.requestedAt !== "number") return null;
    const autoStart = parsed.autoStart !== false;
    const ttl = autoStart ? APPROACH_TTL_MS : PREVIEW_APPROACH_TTL_MS;
    if (now - parsed.requestedAt > ttl || now < parsed.requestedAt - 60_000) {
      storage.removeItem(APPROACH_STORAGE_KEY);
      return null;
    }
    return {
      rideId: parsed.rideId, requestedAt: parsed.requestedAt, autoStart,
      ...(typeof parsed.meters === "number" ? { meters: parsed.meters } : {}),
      ...(isApproachStyle(parsed.style) ? { style: parsed.style } : {}),
      ...(isApproachStyle(parsed.back) ? { back: parsed.back } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Whether this ride was asked to start by itself and be ridden from afar
 * ("Ride to the start"); the note is kept.
 */
export function peekApproach(
  rideId: string,
  options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {},
): boolean {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return false;
  const note = read(storage, options.now ?? Date.now());
  return note !== null && note.rideId === rideId && note.autoStart;
}

/**
 * The ride has started, or could not: the note stays for the way to the start,
 * but nothing starts by itself any more. Left as it was, a rider who went back
 * to the map before the first GPS fix was thrown into the ride again.
 */
export function settleAutoStart(rideId: string, options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {}): void {
  if (peekApproach(rideId, options)) requestApproach(rideId, { ...options, autoStart: false });
}

/** How long the home may stand in for the ride screen before it shows itself again. */
export const STARTING_MS = 15_000;

/** Milliseconds left in which a ride just started on its own page may still be on its way to the ride screen; 0 for none. */
export function startingFor(options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {}): number {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? Date.now();
  const note = storage === null ? null : read(storage, now);
  return note === null || !note.autoStart ? 0 : Math.max(0, note.requestedAt + STARTING_MS - now);
}

/**
 * "70 mi to the start" for a ride the rider still has to get to, or null. Its
 * clock runs from the start, so "Back 9:46 PM" from here would be a wrong promise.
 */
export function toStartLine(rideId: string, options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {}): string | null {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const note = storage === null ? null : read(storage, options.now ?? Date.now());
  if (note === null || note.rideId !== rideId) return null;
  const away = spokenApproach(note.meters ?? Number.NaN);
  return away === null ? null : `${away} to the start`;
}

/** Whether this ride is waiting to be ridden from its start; the note is kept. */
export function hasApproach(
  rideId: string,
  options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {},
): boolean {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return false;
  return read(storage, options.now ?? Date.now())?.rideId === rideId;
}

/**
 * Whether a ride was asked for (this one, when `rideId` is given); the note is
 * used up. A note left by another ride is not this ride's answer.
 */
export function takeApproach(options: { readonly storage?: ApproachStorage | null; readonly now?: number; readonly rideId?: string } = {}): boolean {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return false;
  const note = read(storage, options.now ?? Date.now());
  if (note === null) return false;
  if (options.rideId !== undefined && note.rideId !== options.rideId) return false;
  try {
    storage.removeItem(APPROACH_STORAGE_KEY);
  } catch {
    // Nothing to clean up.
  }
  return true;
}

/** Drop the note without using it (the rider is already at the start). */
export function clearApproach(options: { readonly storage?: ApproachStorage | null } = {}): void {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  try {
    storage?.removeItem(APPROACH_STORAGE_KEY);
  } catch {
    // Nothing to clean up.
  }
}

/** The ways there and back picked for this ride, when they were; the note is kept. */
export function dayFor(rideId: string, options: { readonly storage?: ApproachStorage | null; readonly now?: number } = {}): DayPick | null {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const note = storage === null ? null : read(storage, options.now ?? Date.now());
  return note === null || note.rideId !== rideId || note.style === undefined ? null : { there: note.style, ...(note.back === undefined ? {} : { back: note.back }) };
}
