import { describe, expect, it } from "vitest";

import { skyScore, sunOutlookPick, sunsetSkyLine, type SunsetSky } from "@/application/places/food-runs";

const ZONE = "America/New_York";
// Tuesday 15 December 2026, 1:00 pm in Pennsylvania.
const NOW = Date.parse("2026-12-15T18:00:00Z");

/** The sky at the sunset `nth` days on (4:41 pm local). */
function sunset(nth: number, forecast: string, precipChance?: number, temperatureF?: number): SunsetSky {
  return {
    nth,
    atUtc: new Date(Date.parse("2026-12-15T21:41:00Z") + nth * 86_400_000).toISOString(),
    forecast,
    ...(precipChance === undefined ? {} : { precipChance }),
    ...(temperatureF === undefined ? {} : { temperatureF }),
  };
}

describe("sky score", () => {
  it("reads the weather service's words from clear to wet", () => {
    expect(skyScore({ forecast: "Sunny" })).toBe(0);
    expect(skyScore({ forecast: "Clear" })).toBe(0);
    expect(skyScore({ forecast: "Mostly Clear" })).toBe(1);
    expect(skyScore({ forecast: "Partly Cloudy" })).toBe(2);
    expect(skyScore({ forecast: "Partly Sunny" })).toBe(2);
    expect(skyScore({ forecast: "Mostly Cloudy" })).toBe(3);
    expect(skyScore({ forecast: "Slight Chance Rain Showers", precipChance: 15 })).toBe(3);
    expect(skyScore({ forecast: "Cloudy" })).toBe(4);
    expect(skyScore({ forecast: "Chance Rain Showers", precipChance: 40 })).toBe(5);
    expect(skyScore({ forecast: "Rain Showers Likely", precipChance: 64 })).toBe(5);
    expect(skyScore({ forecast: "Patchy Fog" })).toBe(5);
    // A compound forecast counts its cloudiest part; words that say nothing of the sky are neither grey nor clear.
    expect(skyScore({ forecast: "Mostly Sunny then Partly Cloudy" })).toBe(2);
    expect(skyScore({ forecast: "Sunny and Breezy" })).toBe(0);
    expect(skyScore({ forecast: "Partly Cloudy then Mostly Cloudy" })).toBe(3);
    expect(skyScore({ forecast: "Sunny then Chance Rain Showers", precipChance: 40 })).toBe(5);
    expect(skyScore({ forecast: "Breezy" })).toBe(2.5);
    expect(skyScore({ forecast: "Blowing Dust" })).toBe(2.5);
  });
});

describe("a clearer sun this week", () => {
  it("offers the soonest clearer day when the planned one looks grey", () => {
    const outlook = [sunset(0, "Rain Showers Likely", 64), sunset(1, "Mostly Cloudy"), sunset(2, "Mostly Sunny", 5, 48), sunset(3, "Sunny")];
    expect(sunOutlookPick(outlook, 0, NOW, ZONE)).toEqual({ text: "Thursday looks clearer: Mostly Sunny, 48°F.", label: "Plan for Thursday's sunset", nth: 2 });
    expect(sunOutlookPick([sunset(0, "Cloudy"), sunset(1, "Clear", 0, 36)], 0, NOW, ZONE, "sunrise"))
      .toEqual({ text: "Tomorrow looks clearer: Clear, 36°F.", label: "Plan for tomorrow's sunrise", nth: 1 });
  });

  it("offers today back when a later day was planned and today is clearer", () => {
    expect(sunOutlookPick([sunset(0, "Sunny", 0, 45), sunset(1, "Cloudy")], 1, NOW, ZONE)).toMatchObject({ label: "Plan for today's sunset", nth: 0 });
  });

  it("stays quiet when the planned sky is fine or unknown, and says so when nothing is clearer", () => {
    expect(sunOutlookPick([sunset(0, "Partly Cloudy"), sunset(1, "Sunny", 0, 50)], 0, NOW, ZONE)).toBeNull();
    expect(sunOutlookPick([sunset(1, "Sunny", 0, 50)], 0, NOW, ZONE)).toBeNull();
    expect(sunOutlookPick(undefined, 0, NOW, ZONE)).toBeNull();
    // A partly cloudy day with a real chance of rain is not offered as clearer.
    const grey = [sunset(0, "Cloudy"), sunset(1, "Partly Cloudy", 40, 50), sunset(2, "Rain"), sunset(3, "Mostly Cloudy")];
    expect(sunOutlookPick(grey, 0, NOW, ZONE)).toEqual({ text: "Nothing clearer in the forecast this week.", label: null, nth: null });
    expect(sunOutlookPick(grey.slice(0, 2), 0, NOW, ZONE)).toBeNull();
  });
});

describe("a clearer sun is never an icy one", () => {
  it("skips a freezing clear morning for a warmer one later, and says when all the clear ones freeze", () => {
    const week = [sunset(0, "Chance Rain Showers", 25, 37), sunset(1, "Sunny", 0, 23), sunset(2, "Mostly Sunny", 0, 34)];
    expect(sunOutlookPick(week, 0, NOW, ZONE, "sunrise")).toMatchObject({ text: "Thursday looks clearer: Mostly Sunny, 34°F.", nth: 2 });
    expect(sunOutlookPick(week.slice(0, 2), 0, NOW, ZONE, "sunrise"))
      .toEqual({ text: "The clearer mornings this week are below freezing.", label: null, nth: null });
    // Unknown air is not offered as warm, and not denied either.
    expect(sunOutlookPick([sunset(0, "Cloudy"), sunset(1, "Sunny"), sunset(2, "Rain")], 0, NOW, ZONE)).toBeNull();
  });

  it("is quiet on a clear evening the words call breezy, and never offers a day it cannot read", () => {
    expect(sunOutlookPick([sunset(0, "Mostly Sunny and Breezy"), sunset(1, "Sunny", 0, 50)], 0, NOW, ZONE)).toBeNull();
    expect(sunsetSkyLine(sunset(0, "Mostly Sunny then Partly Cloudy"), ZONE, "sunset", NOW)).toBe("Sky at sunset (4:41 pm) near you: Mostly Sunny then Partly Cloudy.");
    const week = [sunset(0, "Cloudy"), sunset(1, "Windy", 0, 50), sunset(2, "Rain"), sunset(3, "Mostly Cloudy")];
    expect(sunOutlookPick(week, 0, NOW, ZONE)).toEqual({ text: "Nothing clearer in the forecast this week.", label: null, nth: null });
  });
});

describe("the sky line names the day", () => {
  it("says the time alone today, and the day otherwise", () => {
    expect(sunsetSkyLine(sunset(0, "Partly Cloudy"), ZONE, "sunset", NOW)).toBe("Sky at sunset (4:41 pm) near you: Partly Cloudy.");
    expect(sunsetSkyLine(sunset(1, "Partly Cloudy"), ZONE, "sunset", NOW)).toBe("Sky at sunset (tomorrow 4:41 pm) near you: Partly Cloudy.");
    expect(sunsetSkyLine(sunset(2, "Rain", 70), ZONE, "sunset", NOW)).toBe("Sky at sunset (Thu 4:41 pm) near you: Rain, 70% chance of rain. The sun may not show.");
  });
});
