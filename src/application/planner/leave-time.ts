/** When a ride leaves, in a rider's words. Times are the phone's own local time. */

import type { DepartureIntent } from "@/domain/ride/types";

const MORNING_HOUR = 9;
const DAY_MS = 86_400_000;

/** The instant a ride is set to leave, or `null` for now. A time already gone by is now. */
export function leavesLater(departure: DepartureIntent, nowMs: number): string | null {
  return departure.kind === "future" && Date.parse(departure.at) > nowMs ? departure.at : null;
}

/** The next 9 in the morning: today's when it is still early, otherwise tomorrow's. */
export function nextMorning(nowMs: number): string {
  const at = new Date(nowMs);
  if (at.getHours() >= MORNING_HOUR - 1) at.setDate(at.getDate() + 1);
  at.setHours(MORNING_HOUR, 0, 0, 0);
  return at.toISOString();
}

/** "Tomorrow", "Today", "Sat" or "Jan 9": the day of an instant as someone would say it now. */
export function dayWords(iso: string, nowMs: number): string {
  const at = new Date(iso);
  const midnight = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  // Rounded, because a clock change makes one day 23 or 25 hours long.
  const days = Math.round((midnight(at) - midnight(new Date(nowMs))) / DAY_MS);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return at.toLocaleDateString("en-US", days > 0 && days < 7 ? { weekday: "short" } : { month: "short", day: "numeric" });
}

/** "9 AM" or "4:30 PM". */
export function clockWords(iso: string): string {
  const at = new Date(iso);
  return at.toLocaleTimeString("en-US", { hour: "numeric", ...(at.getMinutes() === 0 ? {} : { minute: "2-digit" }) }).replace(/\s/g, " ");
}

export function leaveWords(iso: string, nowMs: number): string {
  return `${dayWords(iso, nowMs)} ${clockWords(iso)}`;
}

/** When a ride that leaves now is over. A loop is ridden for fun, stops and all, so it only gets a rounded time. */
export function endWords(loop: boolean, endMs: number): string {
  const step = loop ? 5 * 60_000 : 60_000;
  const at = clockWords(new Date(Math.round(endMs / step) * step).toISOString());
  return loop ? `Home ~${at}` : `Arrive ${at}`;
}

/** An instant as a `datetime-local` field holds it, and back. An empty or broken field is `null`. */
export function toLocalField(iso: string): string {
  const at = new Date(iso);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

export function fromLocalField(value: string): string | null {
  const at = new Date(value);
  return value === "" || Number.isNaN(at.getTime()) ? null : at.toISOString();
}
