import { describe, expect, it } from "vitest";

import { afterSunrise, rankFoodRun, sunriseLeadLine, type FoodRunPlace, type SunriseFacts } from "@/application/places/food-runs";
import type { Coordinate } from "@/domain/ride/types";

const HOME: Coordinate = { lat: 40.634, lon: -75.99 };
const ZONE = "America/New_York";
// Tuesday 15 December 2026, 8:00 pm in Pennsylvania: planning tomorrow's sunrise.
const NOW = Date.parse("2026-12-16T01:00:00Z");
// Wednesday: civil dawn 6:50 am, sunrise 7:20 am, first sun over the overlook's ridge 7:24 am.
const FIRST_SUN = "2026-12-16T12:24:00Z";

function overlook(name: string, miles: number, facts: Partial<SunriseFacts> = {}): FoodRunPlace {
  return {
    place: { id: `osm:${name}`, name, label: name, context: "Overlook", provider: "places", coordinate: { lat: HOME.lat + miles / 69.05, lon: HOME.lon } },
    sunrise: {
      firstSunUtc: FIRST_SUN, sunriseUtc: "2026-12-16T12:20:00Z", dawnUtc: "2026-12-16T11:50:00Z",
      azimuth: 120, ridgeMinutes: 4, evidence: "terrain", valleyMeters: 180, ...facts,
    },
  };
}

describe("sunrise run", () => {
  it("says when to leave tomorrow morning, in the rider's clock", () => {
    const [row] = rankFoodRun("sunrise", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    // 20 mi × 1.4 at 35 mph is just over 48 minutes up the hill, 20 minutes to settle: leave by 6:15 for a 7:24 first sun.
    expect(row!.hours).toBe("Tomorrow: leave by 6:15 · first sun 7:24 am");
    expect(row!.leaveAtMs).toBe(Date.parse("2026-12-16T11:15:00Z"));
    // Directions plans to arrive 20 minutes before the first sun; the real route's time sets the departure.
    expect(row!.arriveByMs).toBe(Date.parse("2026-12-16T12:04:00Z"));
    expect(row!.dawnMs).toBe(Date.parse("2026-12-16T11:50:00Z"));
    expect(row!.reason).toBe("Faces the sunrise, a good ride away");
    expect(row!.note).toBe("The land drops 590 ft to the southeast · a far ridge holds the sun back 4 min");
    // The rider stays while the light comes down the valley.
    expect(row!.doneMs).toBe(Date.parse(FIRST_SUN) + 20 * 60_000);
  });

  it("says the sun is up before you get there, and leaves those off when another can be made", () => {
    // 6:50 am: Near Rim is 22 minutes up the hill, Far Rim over an hour.
    const morning = Date.parse("2026-12-16T11:50:00Z");
    const rows = rankFoodRun("sunrise", [overlook("Far Rim", 30), overlook("Near Rim", 9)], HOME, morning, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours])).toEqual([["Near Rim", "Go now · first sun 7:24 am"]]);
    // Go now is now: no arrival to plan for.
    expect(rows[0]!.arriveByMs).toBeUndefined();
    const none = rankFoodRun("sunrise", [overlook("Far Rim", 30)], HOME, morning, ZONE);
    expect(none.map((row) => [row.hours, row.open])).toEqual([["The sun is up before you get there", false]]);
  });

  it("says what it knows about the view", () => {
    const rows = rankFoodRun("sunrise", [overlook("Tagged", 18, { evidence: "tagged", mappedToward: 95, ridgeMinutes: 0 })], HOME, NOW, ZONE);
    expect(rows[0]!.note).toBe("Mapped looking east, into the sunrise");
  });

  it("does not read a sunset's facts as a sunrise", () => {
    const sunsetOnly: FoodRunPlace = {
      place: overlook("West Rim", 20).place,
      sunset: { lastSunUtc: "2026-12-16T21:41:00Z", sunsetUtc: "2026-12-16T21:44:00Z", azimuth: 239, ridgeMinutes: 0, evidence: "terrain", valleyMeters: 180 },
    };
    expect(rankFoodRun("sunrise", [sunsetOnly], HOME, NOW, ZONE)).toEqual([]);
  });
});

describe("the sunrise lead line", () => {
  const sky = { atUtc: "2026-12-16T12:20:00Z", forecast: "Mostly Clear", precipChance: 5 };

  it("gives the sky, and says the ride starts in the dark when it does", () => {
    const rows = rankFoodRun("sunrise", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    expect(sunriseLeadLine(sky, rows, NOW, ZONE)).toBe(
      "Sky at sunrise (tomorrow 7:20 am) near you: Mostly Clear. First light 6:50 am: the ride there starts in the dark, and deer are out at dawn.",
    );
  });

  it("says nothing of the dark when the ride starts after first light", () => {
    const rows = rankFoodRun("sunrise", [overlook("Near Rim", 9)], HOME, Date.parse("2026-12-16T11:55:00Z"), ZONE);
    // That morning, the sunrise is today's: the time alone.
    expect(sunriseLeadLine(sky, rows, Date.parse("2026-12-16T11:55:00Z"), ZONE)).toBe("Sky at sunrise (7:20 am) near you: Mostly Clear.");
  });

  it("warns a grey sunrise may not show, and still warns of the dark without a forecast", () => {
    const rows = rankFoodRun("sunrise", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);
    expect(sunriseLeadLine({ ...sky, forecast: "Cloudy", precipChance: 40 }, rows, NOW, ZONE))
      .toMatch(/^Sky at sunrise \(tomorrow 7:20 am\) near you: Cloudy, 40% chance of rain\. The sun may not show\. First light 6:50 am/);
    expect(sunriseLeadLine(null, rows, NOW, ZONE)).toBe("First light 6:50 am: the ride there starts in the dark, and deer are out at dawn.");
    expect(sunriseLeadLine(null, [], NOW, ZONE)).toBeNull();
    // A morning with no civil dawn (a far-north summer) says nothing of the dark rather than guess.
    const noDawn = overlook("Hawk Mountain", 20);
    const { dawnUtc, ...rest } = noDawn.sunrise!;
    void dawnUtc;
    const [row] = rankFoodRun("sunrise", [{ ...noDawn, sunrise: rest }], HOME, NOW, ZONE);
    expect(row!.dawnMs).toBeUndefined();
    expect(sunriseLeadLine(sky, [row!], NOW, ZONE)).toBe("Sky at sunrise (tomorrow 7:20 am) near you: Mostly Clear.");
  });
});

describe("sunrise, then breakfast", () => {
  /** A diner `miles` east of the overlook 20 mi north of home, with these local hours on 16 December. */
  function diner(name: string, miles: number, hours: readonly (readonly [string, string])[] | null, brand?: string): FoodRunPlace {
    const at = { lat: HOME.lat + 20 / 69.05, lon: HOME.lon + miles / 52.4 };
    return {
      place: {
        id: `tt:${name}`, name, label: name, context: "", provider: "tomtom", coordinate: at,
        ...(hours === null ? {} : { hours: { zone: ZONE, ranges: hours } }),
        ...(brand === undefined ? {} : { brand }),
      },
    };
  }
  const rows = () => rankFoodRun("sunrise", [overlook("Hawk Mountain", 20)], HOME, NOW, ZONE);

  it("rides on to the nearest local diner open when the rider rolls in", () => {
    const [row] = afterSunrise(rows(), [
      diner("Far Diner", 9, [["2026-12-16T06:00", "2026-12-16T14:00"]]),
      diner("Red Plate Diner", 5, [["2026-12-16T06:00", "2026-12-16T14:00"]]),
      diner("Late Diner", 2, [["2026-12-16T11:00", "2026-12-16T21:00"]]),
      diner("Unknown Hours Diner", 1, null),
      diner("Perkins", 1, [["2026-12-16T00:00", "2026-12-16T23:59"]], "Perkins"),
      diner("Too Far Diner", 25, [["2026-12-16T06:00", "2026-12-16T14:00"]]),
    ]);
    expect(row!.then).toBe("Then breakfast at Red Plate Diner, 5 mi on, open from 6 am");
  });

  it("leaves the row as it is with no diner open, and leaves a too-late row alone", () => {
    const [row] = afterSunrise(rows(), [diner("Late Diner", 2, [["2026-12-16T11:00", "2026-12-16T21:00"]])]);
    expect(row!.then).toBeUndefined();
    const late = rankFoodRun("sunrise", [overlook("Far Rim", 30)], HOME, Date.parse("2026-12-16T12:00:00Z"), ZONE);
    expect(afterSunrise(late, [diner("Red Plate Diner", 5, [["2026-12-16T06:00", "2026-12-16T14:00"]])])[0]!.then).toBeUndefined();
  });

  it("says nothing of the opening hour when the diner has been open since the night before", () => {
    const [row] = afterSunrise(rows(), [diner("All Night Diner", 3, [["2026-12-15T06:00", "2026-12-16T23:00"]])]);
    expect(row!.then).toBe("Then breakfast at All Night Diner, 3 mi on");
  });
});
