/**
 * A second reader for the ride question, on the phone itself (#534, phase 2):
 * Apple's on-device model on an iPhone that has one, Gemini Nano on Android,
 * reached through the native shell. The rule reader always reads first; the
 * phone's model only fills in what the rules could not place, and whatever it
 * answers is checked here before anything is set. A model that is missing,
 * slow or wrong leaves the rule reader's answer as it was.
 *
 * Like the rules, it only fills in what the rider asked for: never a road, a
 * closure or a surface.
 */
import { DEFAULT_RESERVE_MINUTES, type HomeBy } from "@/application/planner/home-by";
import { RIDE_HOURS, ROAD_TASTES, type RoadTaste } from "@/application/planner/ride-set";
import { readRideWords, understoodOf, type RideWords } from "@/application/planner/ride-words";

export interface OnDeviceRideReader {
  /** The model's answer as plain fields, or `null` when the phone has no model to ask. */
  read(said: string, context: { readonly now: string; readonly sunset: string | null }, signal: AbortSignal): Promise<unknown>;
}

export type HeardRide = RideWords & { readonly stops: readonly string[]; readonly by: "rules" | "phone" };

/** The phone's model gets this long; past it the rules' answer stands. */
export const ON_DEVICE_READ_MS = 1_500;
const DAY_MS = 24 * 60 * 60_000;
const STOPS = new Set(["coffee", "food", "gas"]);
const TASTES = new Set<string>(Object.keys(ROAD_TASTES));

/** A 24-hour "HH:MM" on the phone's clock: the first such moment after `afterMs`, on the next day when `tomorrow`. */
function clockAfter(value: unknown, afterMs: number, tomorrow: boolean): string | null {
  if (typeof value !== "string") return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (match === null) return null;
  for (const day of tomorrow ? [1] : [0, 1]) {
    const date = new Date(afterMs);
    date.setDate(date.getDate() + day);
    date.setHours(Number(match[1]), Number(match[2]), 0, 0);
    if (date.getTime() > afterMs) return date.toISOString();
  }
  return null;
}

function isoWithin(value: unknown, fromMs: number, toMs: number): string | null {
  if (typeof value !== "string") return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at > fromMs && at <= toMs ? new Date(at).toISOString() : null;
}

/** The model's fields that pass the same limits the question's own buttons have; anything else is dropped. */
export function checkedModelWords(answer: unknown, nowMs: number, sunset: string | null): Partial<Omit<HeardRide, "understood" | "by">> {
  if (answer === null || typeof answer !== "object") return {};
  const raw = answer as Record<string, unknown>;
  const out: { minutes?: number; taste?: RoadTaste; leaveAt?: string | null; homeBy?: HomeBy; stops?: string[] } = {};
  if (typeof raw.minutes === "number" && raw.minutes >= 30 && raw.minutes <= 600) {
    out.minutes = RIDE_HOURS.reduce<number>((best, each) => (Math.abs(each - (raw.minutes as number)) <= Math.abs(best - (raw.minutes as number)) ? each : best), RIDE_HOURS[0]);
  }
  if (typeof raw.taste === "string" && TASTES.has(raw.taste)) out.taste = raw.taste as RoadTaste;
  if (raw.leaveNow === true) out.leaveAt = null;
  else {
    // The model says a clock time; the day it falls on is worked out here, not by the model.
    const leaveAt = isoWithin(raw.leaveAt, nowMs, nowMs + 7 * DAY_MS) ?? clockAfter(raw.leaveClock, nowMs, raw.leaveTomorrow === true);
    if (leaveAt !== null) out.leaveAt = leaveAt;
  }
  const leaveMs = out.leaveAt == null ? nowMs : Date.parse(out.leaveAt);
  if (raw.backBySunset === true && sunset !== null && Date.parse(sunset) > leaveMs) {
    out.homeBy = { at: sunset, dark: true, stopMinutes: 0, reserveMinutes: DEFAULT_RESERVE_MINUTES };
  } else {
    const back = isoWithin(raw.backBy, leaveMs + 30 * 60_000, leaveMs + 16 * 60 * 60_000)
      ?? isoWithin(clockAfter(raw.backClock, leaveMs + 30 * 60_000, false), leaveMs + 30 * 60_000, leaveMs + 16 * 60 * 60_000);
    if (back !== null) out.homeBy = { at: back, stopMinutes: 0, reserveMinutes: DEFAULT_RESERVE_MINUTES };
  }
  if (Array.isArray(raw.stops)) out.stops = [...new Set(raw.stops.filter((stop): stop is string => typeof stop === "string" && STOPS.has(stop)))];
  return out;
}

/** The rules first; the phone's own model, when there is one, for what they left out. */
export async function hearRide(said: string, nowMs: number, sunset: string | null, reader: OnDeviceRideReader | null, waitMs = ON_DEVICE_READ_MS): Promise<HeardRide> {
  const rules = readRideWords(said, nowMs, sunset);
  const complete = rules.minutes !== undefined && rules.taste !== undefined && rules.leaveAt !== undefined;
  if (reader === null || complete) return { ...rules, by: "rules" };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), waitMs);
  let answer: unknown = null;
  try {
    answer = await Promise.race([
      reader.read(said, { now: new Date(nowMs).toISOString(), sunset }, abort.signal),
      new Promise<null>((resolve) => abort.signal.addEventListener("abort", () => resolve(null), { once: true })),
    ]);
  } catch {
    answer = null;
  } finally {
    clearTimeout(timer);
  }
  const model = checkedModelWords(answer, nowMs, sunset);
  const merged = {
    ...model,
    ...(rules.minutes === undefined ? {} : { minutes: rules.minutes }),
    ...(rules.taste === undefined ? {} : { taste: rules.taste }),
    ...(rules.leaveAt === undefined ? {} : { leaveAt: rules.leaveAt }),
    ...(rules.homeBy === undefined ? {} : { homeBy: rules.homeBy }),
    stops: [...new Set([...rules.stops, ...(model.stops ?? [])])],
  };
  const added = (model.minutes !== undefined && rules.minutes === undefined) || (model.taste !== undefined && rules.taste === undefined)
    || (model.leaveAt !== undefined && rules.leaveAt === undefined) || (model.homeBy !== undefined && rules.homeBy === undefined);
  return { ...merged, understood: understoodOf(merged, nowMs), by: added ? "phone" : "rules" };
}
