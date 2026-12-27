/**
 * "Back by 11:15": the rider's own deadline for a loop, with the time they mean
 * to stand still and the time they want to keep in hand said separately.
 *
 * Only two things ever follow from it: how long a loop to ask for, and how much
 * is left over once a real ride's own seconds are known. The second is plain
 * arithmetic, so changing a stop or watching the clock never plans a ride again.
 * It belongs to one ride on one day, so it is a note on this phone and not part
 * of the ride: it is never saved, shared or sent to the router.
 */

import { defaultLoopToleranceMinutes } from "@/application/planner/build-plan-request";
import { formatDuration } from "@/application/planner/measurements";
import { HOME_BY_STORAGE_KEY } from "@/application/persistence/local-data-keys";

export interface HomeBy {
  /** The instant to be back at; empty while the rider is still choosing one. */
  readonly at: string;
  /** Home by dark: `at` is the sunset, and moves with the day. */
  readonly dark?: true;
  /** Standing still, all stops together. */
  readonly stopMinutes: number;
  /** Kept in hand: a ride that eats into it is said to be tight. */
  readonly reserveMinutes: number;
  /** "Two hours, back by five": the ride itself is no longer than this, however much time is left. */
  readonly rideMinutes?: number;
}

export const STOP_CHOICES = [0, 15, 30, 60] as const;
export const RESERVE_CHOICES = [0, 10, 20, 30] as const;
/** Coffee, on the way: one tap. */
export const ONE_STOP_MINUTES = 15;
export const DEFAULT_RESERVE_MINUTES = 10;
/** Under this there is no loop worth making. */
const SHORTEST_MINUTES = 30;
/** The longest loop the planner makes. */
const LONGEST_MINUTES = 480;
/** A deadline stays on screen this long after it has gone by, and then it is over. */
const OVER_MS = 60 * 60_000;
const MINUTE_MS = 60_000;

/** The minutes left for riding itself, leaving at `leaveMs`; negative when it is already too late. */
export function ridingMinutes(home: HomeBy, leaveMs: number): number {
  return Math.floor((Date.parse(home.at) - leaveMs) / MINUTE_MS) - home.stopMinutes - home.reserveMinutes;
}

export interface LoopAsk {
  readonly minutes: number;
  readonly toleranceMinutes: number;
}

/**
 * How long a loop to ask for, so that even one at the long end of what the planner allows is back in time;
 * `null` when there is no room for one. A deadline is held closer than a plain "3 h", or a long day would come back an hour short.
 */
export function loopAskFor(home: HomeBy, leaveMs: number): LoopAsk | null {
  const room = ridingMinutes(home, leaveMs);
  const toleranceMinutes = Math.max(15, Math.round(Math.min(room, LONGEST_MINUTES) * 0.08));
  const minutes = Math.min(LONGEST_MINUTES, room - toleranceMinutes);
  // Written so that a time nobody chose yet leaves no room either.
  if (!(minutes >= SHORTEST_MINUTES)) return null;
  const { rideMinutes } = home;
  return rideMinutes === undefined || rideMinutes >= minutes ? { minutes, toleranceMinutes }
    : { minutes: rideMinutes, toleranceMinutes: Math.min(room - rideMinutes, defaultLoopToleranceMinutes(rideMinutes)) };
}

/** Whether the time to be back is behind a ride that leaves at `leaveMs`, long enough to stop talking about it. */
export function isOver(home: HomeBy, leaveMs: number): boolean {
  return !(Date.parse(home.at) + OVER_MS > leaveMs);
}

/** All the standing still there is: a stop's own stay is part of the time set aside for stops, not on top of it. */
export function stoppedMinutes(home: HomeBy, lingerSeconds: number): number {
  return Math.max(home.stopMinutes, Math.ceil(lingerSeconds / 60));
}

export interface HomeFit {
  /** Back at the start, every stop included. */
  readonly homeMs: number;
  /** Between being back and the deadline, the reserve included. Negative is late. Never rounded in the rider's favour. */
  readonly spareMinutes: number;
  readonly verdict: "fits" | "tight" | "late";
}

/** `null` whenever something is not known: a ride without a time never "fits". */
export function homeFit(home: HomeBy, leaveMs: number, rideSeconds: number | undefined, lingerSeconds = 0): HomeFit | null {
  const deadline = Date.parse(home.at);
  if (rideSeconds === undefined || !Number.isFinite(rideSeconds) || rideSeconds <= 0 || !Number.isFinite(deadline) || !Number.isFinite(leaveMs)) return null;
  const homeMs = leaveMs + (rideSeconds + Math.max(home.stopMinutes * 60, lingerSeconds)) * 1000;
  const spareMinutes = Math.floor((deadline - homeMs) / MINUTE_MS);
  return { homeMs, spareMinutes, verdict: spareMinutes < 0 ? "late" : spareMinutes < home.reserveMinutes ? "tight" : "fits" };
}

/** "24 min to spare", "4 min to spare, less than your 10", "12 min late". */
export function fitWords(fit: HomeFit, home: HomeBy): string {
  const length = formatDuration(Math.abs(fit.spareMinutes) * 60);
  if (fit.verdict === "late") return `${length} late`;
  return `${length} to spare${fit.verdict === "tight" ? `, less than your ${home.reserveMinutes}` : ""}`;
}

/** The same for a card, which has room for two words: "24 min spare", "1:27 spare", "4 min, tight", "12 min late". */
export function shortFit(fit: HomeFit): string {
  const minutes = Math.abs(fit.spareMinutes);
  if (fit.verdict === "tight") return `${minutes} min, tight`;
  return `${minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`} ${fit.verdict === "late" ? "late" : "spare"}`;
}

/**
 * The next time the clock says `HH:MM` after the ride leaves: past midnight that is tomorrow.
 * `null` for a time that day does not have, when the clocks go forward; when they go back, the one still to come.
 */
export function nextClockTime(localTime: string, leaveMs: number): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(localTime);
  if (match === null) return null;
  const [hours, minutes] = [Number(match[1]), Number(match[2])];
  for (const day of [0, 1]) {
    const first = new Date(leaveMs);
    first.setDate(first.getDate() + day);
    first.setHours(hours, minutes, 0, 0);
    if (first.getTime() > leaveMs && first.getHours() !== hours) return null;
    for (const at of [first, new Date(first.getTime() + 60 * MINUTE_MS)]) {
      if (at.getTime() > leaveMs && at.getHours() === hours && at.getMinutes() === minutes) return at.toISOString();
    }
  }
  return null;
}

/** The deadline once the ride leaves at another time: the same instant on the same day, the same clock time on another. */
export function withDeparture(home: HomeBy, fromMs: number, toMs: number, sunset: string | null): HomeBy {
  if (home.dark && sunset !== null) return { ...home, at: sunset };
  const midnight = (ms: number): number => { const at = new Date(ms); return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime(); };
  const days = Math.round((midnight(toMs) - midnight(fromMs)) / (24 * 60 * MINUTE_MS));
  if (home.at === "" || days === 0) return home;
  const at = new Date(home.at);
  at.setDate(at.getDate() + days);
  return { ...home, at: at.toISOString() };
}

/** What the field opens on: room for a two-hour ride, on the next quarter of an hour. */
export function suggestedHomeBy(leaveMs: number): string {
  const step = 15 * MINUTE_MS;
  return new Date(Math.ceil((leaveMs + 150 * MINUTE_MS) / step) * step).toISOString();
}

interface Note { readonly rideId: string; readonly home: HomeBy }

function parse(raw: string | null): Note | null {
  if (raw === null) return null;
  try {
    const { rideId, home } = JSON.parse(raw) as Partial<Note>;
    return typeof rideId === "string" && home !== undefined && !Number.isNaN(Date.parse(home.at)) && Number.isFinite(home.stopMinutes) && Number.isFinite(home.reserveMinutes) ? { rideId, home } : null;
  } catch { return null; }
}

// Read once and kept, so every read of an unchanged note is the same object.
let note: Note | null | undefined;
const listeners = new Set<() => void>();

/** The deadline this ride was asked with, or `null`. Kept over a reload. */
export function homeByOf(rideId: string): HomeBy | null {
  if (note === undefined) {
    try { note = typeof window === "undefined" ? null : parse(window.localStorage.getItem(HOME_BY_STORAGE_KEY)); } catch { note = null; }
  }
  return note?.rideId === rideId ? note.home : null;
}

/** One ride at a time has a deadline: setting it for this one forgets the last. */
export function setHomeBy(rideId: string, home: HomeBy | null): void {
  if (home === null && homeByOf(rideId) === null) return;
  note = home === null ? null : { rideId, home };
  try {
    if (note === null) window.localStorage.removeItem(HOME_BY_STORAGE_KEY);
    else window.localStorage.setItem(HOME_BY_STORAGE_KEY, JSON.stringify(note));
  } catch { /* Kept for this visit only. */ }
  listeners.forEach((listener) => listener());
}

export function subscribeHomeBy(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
