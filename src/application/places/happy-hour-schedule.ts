/**
 * Read a happy hour's weekly schedule as the places feed writes it
 * ("Mon–Fri 3–6 PM · Sat–Sun 1–3 PM", "Mon–Thu 4–7 PM, 10 PM–1 AM",
 * "Daily 4:30–6:30 PM") for one moment: is it on, or on later that day, and
 * till when.
 *
 * The feed sends today's happy hours with this text and, for most venues, no
 * start or end time of its own; without this a rider could only be shown the
 * text. A segment that does not read cleanly is skipped, never guessed: the
 * answer is then "unknown", not "on".
 *
 * Pure: the caller passes the instant and the rider's time zone.
 */

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_MINUTES = 24 * 60;

export interface HappyHourWindow {
  /** On at the asked moment, or later that day. */
  readonly kind: "on" | "later";
  /** Minutes from the local midnight of the asked day (negative: began the evening before). */
  readonly startMin: number;
  /** Minutes from the same midnight; past 1440 runs into the next day. */
  readonly endMin: number;
  /** The asked moment, in the same minutes. */
  readonly nowMin: number;
}

function localClock(instant: number, timeZone: string | undefined): { readonly day: number; readonly minute: number } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(timeZone ? { timeZone } : {}),
    }).formatToParts(new Date(instant));
    const day = DAY_NAMES.indexOf(parts.find((part) => part.type === "weekday")?.value as (typeof DAY_NAMES)[number]);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    return day < 0 || !Number.isFinite(hour) || !Number.isFinite(minute) ? null : { day, minute: hour * 60 + minute };
  } catch {
    return null;
  }
}

/** "Mon–Fri", "Tue–Sun", "Sat", "Daily", "Mon, Wed": the days a segment covers, or `null` when unreadable. */
function daysOf(text: string): Set<number> | null {
  const trimmed = text.trim();
  if (/^(?:daily|every ?day)$/i.test(trimmed)) return new Set([0, 1, 2, 3, 4, 5, 6]);
  const days = new Set<number>();
  for (const part of trimmed.split(/\s*[,&]\s*/)) {
    const range = /^([A-Za-z]{3})[a-z]*\s*[–-]\s*([A-Za-z]{3})[a-z]*$/.exec(part);
    const name = (value: string) => DAY_NAMES.findIndex((day) => day.toLowerCase() === value.slice(0, 3).toLowerCase());
    if (range !== null) {
      const from = name(range[1]!);
      const to = name(range[2]!);
      if (from < 0 || to < 0) return null;
      for (let day = from; ; day = (day + 1) % 7) {
        days.add(day);
        if (day === to) break;
      }
      continue;
    }
    const single = name(part);
    if (single < 0 || part.length < 3) return null;
    days.add(single);
  }
  return days.size > 0 ? days : null;
}

function minutesOf(hour: string, minute: string | undefined, half: string): number | null {
  const h = Number(hour);
  const m = minute === undefined ? 0 : Number(minute);
  if (!Number.isFinite(h) || h < 1 || h > 12 || !Number.isFinite(m) || m < 0 || m > 59) return null;
  return ((h % 12) + (half.toUpperCase() === "PM" ? 12 : 0)) * 60 + m;
}

/** "3–6 PM", "11 AM–1 PM", "10 PM–1 AM", "4:30–6:30 PM": [start, end] minutes; an end before its start runs past midnight. */
function windowOf(text: string): readonly [number, number] | null {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?\s*[–-]\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i.exec(text.trim());
  if (match === null) return null;
  const endHalf = match[6]!;
  const end = minutesOf(match[4]!, match[5], endHalf);
  let start = minutesOf(match[1]!, match[2], match[3] ?? endHalf);
  // A start with no half of its own shares the end's ("3–6 PM"), unless that puts it at or after the end:
  // "11–1 PM" is 11 AM–1 PM, "10–1 AM" is 10 PM–1 AM.
  if (match[3] === undefined && start !== null && end !== null && start >= end) {
    start = minutesOf(match[1]!, match[2], endHalf.toUpperCase() === "PM" ? "AM" : "PM");
  }
  if (start === null || end === null || start === end) return null;
  return [start, end > start ? end : end + DAY_MINUTES];
}

/**
 * Every window of the schedule on one weekday, and whether any segment could
 * not be read (that day may then have a window this cannot see). `null` when
 * no segment reads cleanly.
 */
function windowsOnDay(schedule: string, day: number): { readonly windows: Array<readonly [number, number]>; readonly unread: boolean } | null {
  const windows: Array<readonly [number, number]> = [];
  let readable = false;
  let unread = false;
  for (const segment of schedule.split(/\s*·\s*/)) {
    if (segment.trim() === "") continue;
    const match = /^(.*?)\s+(\d.*)$/.exec(segment.trim());
    const days = match === null ? null : daysOf(match[1]!);
    const times = match === null ? [] : match[2]!.split(/\s*,\s*/).map(windowOf);
    if (days === null || times.length === 0 || times.some((window) => window === null)) {
      unread = true;
      continue;
    }
    readable = true;
    if (days.has(day)) windows.push(...(times as Array<readonly [number, number]>));
  }
  return readable ? { windows, unread } : null;
}

/**
 * The happy hour on at `instant`, or else the next one later that local day
 * (a window that began the evening before and runs past midnight counts);
 * `"over"` when the schedule reads and none is left that day; `null` when it
 * cannot be read.
 */
export function happyHourWindowAt(schedule: string | null | undefined, instant: number, timeZone?: string): HappyHourWindow | "over" | null {
  if (!schedule || !Number.isFinite(instant)) return null;
  const now = localClock(instant, timeZone);
  if (now === null) return null;
  const today = windowsOnDay(schedule, now.day);
  if (today === null) return null;
  const carried = (windowsOnDay(schedule, (now.day + 6) % 7)?.windows ?? [])
    .filter(([, end]) => end > DAY_MINUTES)
    .map(([start, end]) => [start - DAY_MINUTES, end - DAY_MINUTES] as const);
  const window = [...carried, ...today.windows]
    .filter(([, end]) => end > now.minute)
    .sort((first, second) => first[0] - second[0])[0];
  // "Over" only when every segment read: an unread one ("Sat Noon–2 PM") may hold today's.
  if (window === undefined) return today.unread ? null : "over";
  return { kind: window[0] <= now.minute ? "on" : "later", startMin: window[0], endMin: window[1], nowMin: now.minute };
}

/** "6 pm", "6:30 pm", "1 am": a window edge in a rider's words. */
export function windowClock(minutes: number): string {
  const inDay = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const hour = Math.floor(inDay / 60);
  const minute = inDay % 60;
  return `${hour % 12 || 12}${minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`} ${hour < 12 ? "am" : "pm"}`;
}
