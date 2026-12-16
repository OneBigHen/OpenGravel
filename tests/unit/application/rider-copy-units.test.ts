import { describe, expect, it } from "vitest";
import { arrivalClock, arrivalLabel, arrivalWithLight, plannedArrivalClock } from "@/application/planner/arrival";
import { formatDuration } from "@/application/planner/measurements";
import { formatWholeMinutes } from "@/domain/format/duration";
import { formatTempF, formatWeatherLine, plainCondition } from "@/application/weather/weather-line";
import { formatRideMinutes } from "@/ui/explore/route-facts";
import { formatRideTime } from "@/ui/planner/RideStyleControls";
import { timeLeftText } from "@/domain/live/expected-finish";

describe("one duration formatter", () => {
  it("spells minutes as min everywhere, never a bare m", () => {
    expect(formatDuration(6720)).toBe("1 h 52 min");
    expect(formatWholeMinutes(112)).toBe("1 h 52 min");
    expect(formatRideMinutes(112)).toBe("1 h 52 min");
    expect(formatRideTime(112)).toBe("1 h 52 min");
    expect(timeLeftText(112 * 60_000)).toBe("1 h 52 min");
    expect(formatWholeMinutes(120)).toBe("2 h");
    expect(formatWholeMinutes(45)).toBe("45 min");
  });
});

describe("one arrival string", () => {
  it("always carries the clock time, then the daylight fact", () => {
    expect(arrivalLabel("12:50 AM", true)).toBe("Back 12:50 AM");
    expect(arrivalLabel("6:10 PM", false)).toBe("Arrive 6:10 PM");
    expect(arrivalWithLight("12:50 AM", true, "before sunrise")).toBe("Back 12:50 AM · before sunrise");
    expect(arrivalWithLight("6:10 PM", false, null)).toBe("Arrive 6:10 PM");
  });
});

describe("one weather string", () => {
  it("reads like Rain likely · 54% · 50°F with the unit always shown", () => {
    expect(formatWeatherLine({ shortForecast: "Rain Likely", rainChancePct: 54, tempF: 50 })).toBe("Rain likely · 54% · 50°F");
    expect(formatWeatherLine({ shortForecast: "Chance Rain Showers", rainChancePct: 54, tempF: 50 })).toBe("Rain possible · 54% · 50°F");
    expect(formatWeatherLine({ shortForecast: "Sunny", tempF: 72 })).toBe("Sunny · 72°F");
    expect(formatWeatherLine({ shortForecast: "Cloudy", rainChancePct: 40, tempF: 61 })).toBe("Cloudy · Rain 40% · 61°F");
    expect(formatTempF(49.4)).toBe("49°F");
    expect(plainCondition("Partly Sunny")).toBe("Partly Sunny");
  });
});

describe("a plan's arrival", () => {
  const planned = "2026-12-16T06:23:00.000Z";
  const plannedMs = Date.parse(planned);
  it("stays put while the plan is fresh, so reopening does not nudge it", () => {
    expect(plannedArrivalClock(planned, 46 * 60, plannedMs + 5 * 60_000)).toBe(arrivalClock(plannedMs + 46 * 60_000));
  });
  it("counts from now once the plan has sat on screen (QA 2026-12-16: Back 2:09 AM at 1:32)", () => {
    const now = plannedMs + 40 * 60_000;
    expect(plannedArrivalClock(planned, 46 * 60, now)).toBe(arrivalClock(now + 46 * 60_000));
  });
});
