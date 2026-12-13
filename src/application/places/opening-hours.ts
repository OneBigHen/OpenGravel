/** Local wall-clock ranges, including dates so overnight hours remain unambiguous. */
export interface OpeningHours {
  readonly zone: string;
  readonly ranges: readonly (readonly [string, string])[];
}

export function openingAt(hours: OpeningHours | undefined, instant: number) {
  if (!hours || !Number.isFinite(instant)) return null;
  try {
    const clock = new Intl.DateTimeFormat("sv-SE", {
      timeZone: hours.zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(instant);
    const part = (name: string) => clock.find(p => p.type === name)?.value;
    const parts = `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
    const current = hours.ranges.find(([start, end]) => start <= parts && parts < end);
    if (current) {
      const end = current[1];
      if (end.slice(0, 10) !== parts.slice(0, 10)) return { open: true, until: null };
      const hour = Number(end.slice(11, 13));
      const minutes = end.endsWith(":00") ? "" : end.slice(-3);
      return { open: true, until: `${hour % 12 || 12}${minutes} ${hour < 12 ? "am" : "pm"}` };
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
