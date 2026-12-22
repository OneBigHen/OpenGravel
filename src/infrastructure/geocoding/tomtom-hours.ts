import type { OpeningHours } from "@/application/places/opening-hours";

function localTime(input: unknown): string | null {
  const { date, hour, minute } = (input ?? {}) as Record<string, unknown>;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || typeof hour !== "number" || !Number.isInteger(hour) || hour < 0 || hour > 23
    || typeof minute !== "number" || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const KITCHEN = /restaurant|caf[eé]|coffee|pub|\bbar\b|bakery|diner|pizz/i;
const ALWAYS_ON = /petrol|fuel|gas station|convenience|truck stop|hotel|motel|casino/i;
const DAY_MS = 24 * 3_600_000;

/**
 * A small-town pizza place listed as open all week without a break is a blank
 * form, not a schedule: the app promised one "open when you get there" at
 * 4:38 am (QA 2026-12-22). A chain really can run all night, so a brand keeps it.
 */
function placeholderHours(poi: unknown, ranges: readonly (readonly [string, string])[]): boolean {
  const { brands, categories } = (poi ?? {}) as { brands?: unknown; categories?: unknown };
  if (Array.isArray(brands) && brands.length > 0) return false;
  const kinds = Array.isArray(categories) ? categories.filter((kind): kind is string => typeof kind === "string") : [];
  if (!kinds.some((kind) => KITCHEN.test(kind)) || kinds.some((kind) => ALWAYS_ON.test(kind))) return false;
  return ranges.some(([start, end]) => Date.parse(`${end}:00Z`) - Date.parse(`${start}:00Z`) >= DAY_MS);
}

/** Keep only complete schedules with the place's own zone. */
export function tomTomHours(poi: unknown): { hours?: OpeningHours } {
  const info = poi as { timeZone?: { ianaId?: unknown }; openingHours?: { timeRanges?: unknown } };
  const zone = info?.timeZone?.ianaId;
  const entries = info?.openingHours?.timeRanges;
  if (typeof zone !== "string" || !zone || !Array.isArray(entries) || !entries.length) return {};
  const ranges: [string, string][] = [];
  for (const entry of entries) {
    const start = localTime(entry?.startTime);
    const end = localTime(entry?.endTime);
    if (!start || !end || end <= start) return {};
    ranges.push([start, end]);
  }
  return placeholderHours(poi, ranges) ? {} : { hours: { zone, ranges } };
}
