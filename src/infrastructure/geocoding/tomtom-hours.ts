import type { OpeningHours } from "@/application/places/opening-hours";

function localTime(input: unknown): string | null {
  const { date, hour, minute } = (input ?? {}) as Record<string, unknown>;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || typeof hour !== "number" || !Number.isInteger(hour) || hour < 0 || hour > 23
    || typeof minute !== "number" || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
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
  return { hours: { zone, ranges } };
}
