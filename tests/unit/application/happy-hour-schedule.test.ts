import { describe, expect, it } from "vitest";

import { happyHourWindowAt, windowClock } from "@/application/places/happy-hour-schedule";

const ZONE = "America/New_York";
/** Tuesday 15 December 2026 at a local Pennsylvania time. */
const tue = (time: string) => Date.parse(`2026-12-15T${time}:00-05:00`);

describe("happy hour schedules from the places feed", () => {
  it("is on, later, or over, on the right days", () => {
    expect(happyHourWindowAt("Mon–Fri 3–6 PM", tue("16:10"), ZONE)).toEqual({ kind: "on", startMin: 900, endMin: 1080, nowMin: 970 });
    expect(happyHourWindowAt("Mon–Fri 3–6 PM", tue("13:00"), ZONE)).toMatchObject({ kind: "later", startMin: 900 });
    expect(happyHourWindowAt("Mon–Fri 3–6 PM", tue("18:00"), ZONE)).toBe("over");
    // Not on Tuesdays.
    expect(happyHourWindowAt("Wed–Fri 4–6 PM · Sat–Sun 1–3 PM", tue("16:30"), ZONE)).toBe("over");
    expect(happyHourWindowAt("Daily 4:30–6:30 PM", tue("17:00"), ZONE)).toMatchObject({ kind: "on", endMin: 1110 });
    // A range across the weekend: Tue–Sun covers Tuesday.
    expect(happyHourWindowAt("Tue–Sun 4:30–6 PM", tue("16:45"), ZONE)).toMatchObject({ kind: "on" });
  });

  it("reads several windows, mixed halves of the day, and past midnight", () => {
    const schedule = "Mon–Sat 11 AM–1 PM, 3–6 PM, 8–11 PM · Sun 11 AM–1 PM, 3–6 PM, 7:30–11 PM";
    expect(happyHourWindowAt(schedule, tue("12:15"), ZONE)).toMatchObject({ kind: "on", startMin: 660, endMin: 780 });
    expect(happyHourWindowAt(schedule, tue("18:30"), ZONE)).toMatchObject({ kind: "later", startMin: 1200, endMin: 1380 });
    expect(happyHourWindowAt("Mon–Fri 3–7 PM, 10 PM–1 AM", tue("22:30"), ZONE)).toMatchObject({ kind: "on", endMin: 1500 });
    // Monday night's 10 PM–1 AM still on at half past midnight Tuesday.
    expect(happyHourWindowAt("Mon–Fri 3–7 PM, 10 PM–1 AM", tue("00:30"), ZONE)).toMatchObject({ kind: "on", startMin: -120, endMin: 60 });
    expect(happyHourWindowAt("Sun 12–6 PM", Date.parse("2026-12-13T13:00:00-05:00"), ZONE)).toMatchObject({ kind: "on", startMin: 720 });
  });

  it("gives a start with no am/pm the half that makes sense", () => {
    // "11–1 PM" is 11 am to 1 pm, not 11 pm to 1 pm next day; "10–1 AM" runs to 1 am.
    expect(happyHourWindowAt("Daily 11–1 PM", tue("12:00"), ZONE)).toMatchObject({ kind: "on", startMin: 660, endMin: 780 });
    expect(happyHourWindowAt("Daily 11–1 PM", tue("20:00"), ZONE)).toBe("over");
    expect(happyHourWindowAt("Daily 10–1 AM", tue("23:00"), ZONE)).toMatchObject({ kind: "on", startMin: 1320, endMin: 1500 });
  });

  it("is unknown, not over, when the part that might hold today cannot be read", () => {
    const saturday = Date.parse("2026-12-19T13:00:00-05:00");
    expect(happyHourWindowAt("Mon–Fri 3–6 PM · Sat Noon–2 PM", saturday, ZONE)).toBeNull();
    // Every part read and none today: over.
    expect(happyHourWindowAt("Mon–Fri 3–6 PM", saturday, ZONE)).toBe("over");
  });

  it("never guesses: an unreadable schedule is unknown", () => {
    expect(happyHourWindowAt("Ask your server", tue("16:00"), ZONE)).toBeNull();
    expect(happyHourWindowAt("Weekdays after work", tue("16:00"), ZONE)).toBeNull();
    expect(happyHourWindowAt(null, tue("16:00"), ZONE)).toBeNull();
    // A readable segment answers even beside an unreadable one.
    expect(happyHourWindowAt("Mon–Fri 3–6 PM · Holidays vary", tue("16:00"), ZONE)).toMatchObject({ kind: "on" });
  });

  it("says a window's edge the way a rider does", () => {
    expect(windowClock(1080)).toBe("6 pm");
    expect(windowClock(1110)).toBe("6:30 pm");
    expect(windowClock(1500)).toBe("1 am");
    expect(windowClock(720)).toBe("12 pm");
  });
});
