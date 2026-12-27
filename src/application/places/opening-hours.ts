/** Local wall-clock ranges, including dates so overnight hours remain unambiguous. */
export interface OpeningHours {
  readonly zone: string;
  readonly ranges: readonly (readonly [string, string])[];
}

const clockWords = (local: string): string => {
  const hour = Number(local.slice(11, 13));
  return `${hour % 12 || 12}${local.endsWith(":00") ? "" : local.slice(-3)} ${hour < 12 ? "am" : "pm"}`;
};

function localAt(zone: string, instant: number): string {
  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const part = (name: string) => clock.find(p => p.type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

/** What a rider needs to know before riding there: open and until when, or shut and when it opens. `null` when nobody knows. */
export function openWords(place: { readonly hours?: OpeningHours; readonly openNow?: boolean }, instant: number = Date.now()): { readonly open: boolean; readonly words: string } | null {
  const schedule = openingAt(place.hours, instant);
  if (schedule === null) return place.openNow === undefined ? null : { open: place.openNow, words: place.openNow ? "Open now" : "Closed now" };
  if (schedule.open) return { open: true, words: schedule.until === null ? "Open now" : `Open till ${schedule.until}` };
  const now = localAt(place.hours!.zone, instant);
  // Later today only: "opens 7 am" without a day would be read as today.
  const next = place.hours!.ranges.map(([start]) => start).filter((start) => start > now && start.slice(0, 10) === now.slice(0, 10)).sort()[0];
  return { open: false, words: next === undefined ? "Closed now" : `Closed, opens ${clockWords(next)}` };
}

/** The same for a place met partway along a ride: only the moment the rider is there matters. */
export function openWhenThere(hours: OpeningHours | undefined, instant: number | null): { readonly open: boolean; readonly words: string } | null {
  const there = instant === null ? null : openingAt(hours, instant);
  return there === null ? null : { open: there.open, words: there.open ? "Open when you get there" : "Closed when you get there" };
}

export function openingAt(hours: OpeningHours | undefined, instant: number) {
  if (!hours || !Number.isFinite(instant)) return null;
  try {
    const parts = localAt(hours.zone, instant);
    const current = hours.ranges.find(([start, end]) => start <= parts && parts < end);
    if (current) {
      const end = current[1];
      if (end.slice(0, 10) !== parts.slice(0, 10)) return { open: true, until: null };
      return { open: true, until: clockWords(end) };
    }
    // A date outside the supplied schedule isn't evidence of closure.
    const day = parts.slice(0, 10);
    return hours.ranges.some(([start]) => start.slice(0, 10) <= day)
      && hours.ranges.some(([, end]) => end.slice(0, 10) >= day)
      ? { open: false, until: null } : null;
  } catch {
    return null;
  }
}
