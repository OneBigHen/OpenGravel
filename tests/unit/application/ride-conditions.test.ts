import { expect, it } from "vitest";
import { conditions } from "@/application/weather/ride-conditions";

const dry = { tempF: 65, windMph: 8, shortForecast: "Sunny", rainChancePct: 5 };
const wet = { ...dry, shortForecast: "Showers", rainChancePct: 70 };
const start = { ...dry, mile: 0, later: dry };
const middle = { ...wet, mile: 30, later: dry };

it("compares the same miles an hour later and shows the peak and temperature span", () => {
  expect(conditions([start, { ...middle, tempF: 55 }], 120, true, "day")).toMatchObject({
    verdict: "Better in an hour", peak: 70, later: 5, temperature: "55–65°F",
  });
  expect(conditions([start, { ...middle, later: wet }], 120, true, "day").verdict).toBe("Wet from mile 30");
  expect(conditions([start, middle], 40, true, "day").verdict).toBe("Wet from mile 30");
  expect(conditions([start], 40, true, "day").verdict).toBe("Good to go now");
  expect(conditions([start], 40, false, "day").verdict).not.toContain("now");
});

it("doesn't recommend riding or waiting on incomplete or hazardous readings", () => {
  expect(conditions([{ ...start, windMph: null }], 120, true, "day").verdict).toMatch(/partial/i);
  expect(conditions([{ ...start, rainChancePct: null }], 120, true, "day").peak).toBeNull();
  expect(conditions([{ ...middle, later: { ...dry, windMph: 35 } }], 120, true, "day").verdict).not.toContain("Better");
  expect(conditions([{ ...start, shortForecast: "Freezing drizzle" }], 120, true, "day").verdict).not.toContain("Good");
  expect(conditions([start], -30, true, "day").verdict).toMatch(/dark/i);
});

it("prioritizes a later storm over early wind and avoids green-lighting an overnight ride", () => {
  expect(conditions([{ ...start, windMph: 26 }, { ...middle, shortForecast: "Thunderstorms" }], 120, true, "day").verdict).toBe("Storms possible");
  expect(conditions([start], 600, true, "night").verdict).toBe("Starts in the dark");
});

it("does not recommend now or later without confirmed departure daylight", () => {
  expect(conditions([start], 120, true, null).verdict).toBe("Departure daylight unknown");
  expect(conditions([middle], 120, true, null).verdict).toBe("Wet from mile 30");
});
