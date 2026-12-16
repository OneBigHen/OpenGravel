import { describe, expect, it } from "vitest";

import { afterSunset, rankFoodRun, sunsetSkyLine, type FoodRunPlace, type SunsetFacts } from "@/application/places/food-runs";
import type { Coordinate } from "@/domain/ride/types";

const HOME: Coordinate = { lat: 40.634, lon: -75.99 };
const ZONE = "America/New_York";
// Tuesday 15 December 2026, 1:00 pm in Pennsylvania; last sun 4:41 pm.
const NOW = Date.parse("2026-12-15T18:00:00Z");
const LAST_SUN = "2026-12-15T21:41:00Z";

function overlook(name: string, miles: number, facts: Partial<SunsetFacts> = {}): FoodRunPlace {
  return {
    place: { id: `osm:${name}`, name, label: name, context: "Overlook", provider: "places", coordinate: { lat: HOME.lat + miles / 69.05, lon: HOME.lon } },
    sunset: { lastSunUtc: LAST_SUN, sunsetUtc: "2026-12-15T21:44:00Z", azimuth: 239, ridgeMinutes: 0, evidence: "terrain", valleyMeters: 180, ...facts },
  };
}

describe("sunset run", () => {
  it("says when to leave, in the rider's clock", () => {
    const [row] = rankFoodRun("sunset", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    // Up a mountain road: 20 mi × 1.4 at 35 mph is just over 48 minutes; 20 minutes to settle; the minute before: leave by 3:32.
    expect(row!.hours).toBe("Leave by 3:32 · last sun 4:41 pm");
    expect(row!.open).toBe(true);
    // Directions from the row plans the ride for then.
    expect(row!.leaveAtMs).toBe(Date.parse("2026-12-15T20:32:00Z"));
    expect(row!.note).toBe("The land drops 590 ft to the southwest");
    expect(row!.reason).toBe("Faces the sunset, a good ride away");
  });

  it("says go now when the margin is gone, and too late when it is", () => {
    const late = Date.parse("2026-12-15T21:10:00Z");
    // With one in reach, the ones out of reach are left off; with none, they say so.
    const rows = rankFoodRun("sunset", [overlook("Far Rim", 30), overlook("Near Rim", 10)], HOME, late, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours, row.open])).toEqual([["Near Rim", "Go now · last sun 4:41 pm", true]]);
    expect(rows[0]!.leaveAtMs).toBeUndefined();
    const none = rankFoodRun("sunset", [overlook("Far Rim", 30)], HOME, late, ZONE);
    expect(none.map((row) => [row.place.name, row.hours, row.open])).toEqual([["Far Rim", "The sun is down before you get there", false]]);
  });

  it("says tomorrow when the sunset is tomorrow's, and names a later day", () => {
    const night = Date.parse("2026-12-15T23:30:00Z");
    const [row] = rankFoodRun("sunset", [overlook("Hawk Mountain", 20, { lastSunUtc: "2026-12-16T21:41:00Z" })], HOME, night, ZONE);
    expect(row!.hours).toBe("Tomorrow: leave by 3:32 · last sun 4:41 pm");
    const [later] = rankFoodRun("sunset", [overlook("Hawk Mountain", 20, { lastSunUtc: "2026-12-17T21:41:00Z" })], HOME, night, ZONE);
    expect(later!.hours).toBe("Thu: leave by 3:32 · last sun 4:41 pm");
  });

  it("says what it knows about the view, and the ridge", () => {
    const rows = rankFoodRun("sunset", [
      overlook("Tagged", 18, { evidence: "tagged", mappedToward: 260 }),
      overlook("Tower", 22, { evidence: "tower", ridgeMinutes: 7 }),
    ], HOME, NOW, ZONE);
    expect(rows.find((row) => row.place.name === "Tagged")!.note).toBe("Mapped looking west, into the sunset");
    expect(rows.find((row) => row.place.name === "Tower")!.note).toBe("Lookout tower: open sky every way from the top · a far ridge takes 7 min off sunset");
  });

  it("ranks a mapper's word and a deep valley over a shallow terrain read, within the 8–40 mi a run means", () => {
    const rows = rankFoodRun("sunset", [
      overlook("Shallow", 22, { valleyMeters: 30 }),
      overlook("Tagged", 24, { evidence: "tagged", valleyMeters: 30 }),
      overlook("Deep", 24, { valleyMeters: 300 }),
      overlook("Too close", 3),
      overlook("Too far", 60),
      { place: overlook("No facts", 20).place },
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => row.place.name)).toEqual(["Deep", "Tagged", "Shallow"]);
  });

  it("is not a chain filter: an overlook named like a chain still counts", () => {
    expect(rankFoodRun("sunset", [overlook("Outback Overlook", 20), overlook("Subway Rocks", 21)], HOME, NOW, ZONE)).toHaveLength(2);
  });
});

describe("golden hour, then happy hour", () => {
  /** A happy hour `miles` east of the overlook 20 mi north of home. */
  function happyHour(name: string, miles: number, fromUtc: string | null, untilUtc: string | null): FoodRunPlace {
    const at = { lat: HOME.lat + 20 / 69.05, lon: HOME.lon + miles / 52.4 };
    return { place: { id: `hh:${name}`, name, label: name, context: "", provider: "places", coordinate: at }, specials: [], fromUtc, untilUtc };
  }

  it("rides on to the nearest happy hour still on after the afterglow", () => {
    const rows = rankFoodRun("sunset", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    const paired = afterSunset(rows, [
      happyHour("Bube's Brewery", 9, "2026-12-15T21:00:00Z", "2026-12-16T00:00:00Z"),
      happyHour("Over Early Tavern", 2, "2026-12-15T20:00:00Z", "2026-12-15T22:15:00Z"),
      happyHour("Too Far Taproom", 25, "2026-12-15T21:00:00Z", "2026-12-16T00:00:00Z"),
      happyHour("Applebee's Grill + Bar", 1, "2026-12-15T21:00:00Z", "2026-12-16T00:00:00Z"),
      happyHour("Late Night Lounge", 3, "2026-12-16T02:00:00Z", "2026-12-16T04:00:00Z"),
      happyHour("Times Unknown", 1, null, null),
    ], NOW, ZONE);
    expect(paired[0]!.then).toBe("Then happy hour at Bube's Brewery, 9 mi on, till 7 pm");
    // The bar itself rides with the row, so the whole evening plans in one tap.
    expect(paired[0]!.thenPlace?.name).toBe("Bube's Brewery");
  });

  it("reads a happy hour known only by its weekly schedule", () => {
    const rows = rankFoodRun("sunset", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    const scheduled = (name: string, miles: number, schedule: string): FoodRunPlace => ({ ...happyHour(name, miles, null, null), schedule });
    const paired = afterSunset(rows, [
      scheduled("Weekday Early", 2, "Mon–Fri 3–5 PM"),
      scheduled("Tuesday Taproom", 7, "Tue–Fri 4–7 PM"),
      scheduled("Weekend Only", 1, "Sat–Sun 1–8 PM"),
    ], NOW, ZONE);
    expect(paired[0]!.then).toBe("Then happy hour at Tuesday Taproom, 7 mi on, till 7 pm");
  });

  it("leaves a row alone with no happy hour to pair, or when the sunset is not tonight's", () => {
    const rows = rankFoodRun("sunset", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    expect(afterSunset(rows, [], NOW, ZONE)[0]!.then).toBeUndefined();
    const night = Date.parse("2026-12-15T23:30:00Z");
    const tomorrow = rankFoodRun("sunset", [overlook("Hawk Mountain", 20, { lastSunUtc: "2026-12-16T21:41:00Z" })], HOME, night, ZONE);
    const late = afterSunset(tomorrow, [happyHour("Bube's Brewery", 9, "2026-12-15T21:00:00Z", "2026-12-16T00:00:00Z")], night, ZONE);
    expect(late[0]!.then).toBeUndefined();
  });
});

describe("sky at sunset", () => {
  it("quotes the forecast, and warns only when the sun may not show", () => {
    expect(sunsetSkyLine({ atUtc: "2026-12-15T21:44:00Z", forecast: "Partly Cloudy" }, ZONE)).toBe("Sky at sunset (4:44 pm) near you: Partly Cloudy.");
    expect(sunsetSkyLine({ atUtc: "2026-12-15T21:44:00Z", forecast: "Mostly Cloudy", precipChance: 40 }, ZONE))
      .toBe("Sky at sunset (4:44 pm) near you: Mostly Cloudy, 40% chance of rain. The sun may not show.");
    expect(sunsetSkyLine({ atUtc: "2026-12-15T21:44:00Z", forecast: "Cloudy" }, ZONE)).toContain("may not show");
    expect(sunsetSkyLine({ atUtc: "2026-12-15T21:44:00Z", forecast: "Partly Cloudy then Slight Chance Rain Showers" }, ZONE)).toContain("may not show");
    expect(sunsetSkyLine(null, ZONE)).toBeNull();
  });
});
