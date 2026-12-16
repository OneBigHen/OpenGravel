import { describe, expect, it } from "vitest";

import { darkOutlookPick, darkSkyLeadLine, rankDarkSky, type NightFacts } from "@/application/places/dark-sky-run";
import type { FoodRunPlace } from "@/application/places/food-runs";

const ZONE = "America/New_York";
const HOME = { lat: 40.04, lon: -76.31 };
// Tuesday 15 December 2026, 1 pm in Pennsylvania.
const NOW = Date.parse("2026-12-15T18:00:00Z");

function spot(name: string, milesNorth: number, sqm: number, glowFrom?: { name: string; bearing: number }): FoodRunPlace {
  return {
    place: { id: `osm:${name}`, name, label: name, context: "Overlook", provider: "places", coordinate: { lat: HOME.lat + milesNorth / 69.05, lon: HOME.lon } },
    dark: { sqm, words: sqm >= 21.5 ? "Truly dark sky" : sqm >= 21 ? "Dark sky" : "Fairly dark sky", ...(glowFrom ? { glowFrom } : {}) },
  };
}

function night(nth: number, overrides: Partial<NightFacts> = {}): NightFacts {
  const day = nth * 86_400_000;
  return {
    nth,
    duskUtc: new Date(Date.parse("2026-12-15T23:21:00Z") + day).toISOString(),
    dawnUtc: new Date(Date.parse("2026-12-16T10:41:00Z") + day).toISOString(),
    darkFromUtc: new Date(Date.parse("2026-12-15T23:21:00Z") + day).toISOString(),
    darkToUtc: new Date(Date.parse("2026-12-16T10:41:00Z") + day).toISOString(),
    moon: { name: "waxing crescent", percent: 9 },
    moonRiseUtc: null,
    moonSetUtc: null,
    ...overrides,
  };
}

describe("ride out for the stars", () => {
  it("lists the darkest sky first, with when to leave for full dark and the glow's way", () => {
    const rows = rankDarkSky([
      spot("Glowy Ridge", 20, 20.4, { name: "Reading", bearing: 95 }),
      spot("Black Knob", 45, 21.6),
      spot("Too Near", 4, 21.9),
    ], night(0), HOME, NOW, ZONE);
    expect(rows.map((row) => row.place.name)).toEqual(["Black Knob", "Glowy Ridge"]);
    expect(rows[0]).toMatchObject({ open: true, hours: "Leave by 4:32 · full dark 6:21 pm", note: "Truly dark sky" });
    expect(rows[1]!.note).toBe("Fairly dark sky · a glow low to the east, from Reading");
    // Directions plans the ride to get there at full dark.
    expect(rows[0]!.arriveByMs).toBe(Date.parse("2026-12-15T23:21:00Z"));
  });

  it("waits for the moon to set, and says a moonlit night plainly", () => {
    const moonset = night(0, { moon: { name: "waxing gibbous", percent: 78 }, darkFromUtc: "2026-12-16T07:10:00Z", moonSetUtc: "2026-12-16T07:10:00Z" });
    expect(rankDarkSky([spot("Black Knob", 45, 21.6)], moonset, HOME, NOW, ZONE)[0]!.hours).toBe("Leave by 12:21 · moon down 2:10 am");
    expect(darkSkyLeadLine(moonset, NOW, ZONE)).toBe("Tonight: waxing gibbous, 78% lit till it sets at 2:10 am, then dark till 5:41 am. Darkness is estimated from nearby towns.");
    const full = night(0, { moon: { name: "full moon", percent: 100 }, darkFromUtc: null, darkToUtc: null });
    expect(rankDarkSky([spot("Black Knob", 45, 21.6)], full, HOME, NOW, ZONE)[0]).toMatchObject({ open: false, hours: "A bright moon is up all night" });
    expect(darkSkyLeadLine(full, NOW, ZONE)).toMatch(/^Tonight: full moon, 100% lit, up all night\. Only the brightest stars will show\./);
  });

  it("tells a thin moon and the sky then", () => {
    const clear = night(0, { sky: { atUtc: "2026-12-15T23:21:00Z", forecast: "Mostly Clear", temperatureF: 31 } });
    expect(darkSkyLeadLine(clear, NOW, ZONE)).toBe(
      "Tonight: waxing crescent, 9% lit, too thin to dim the stars. Full dark 6:21 pm–5:41 am. Sky then: Mostly Clear, 31°F. Darkness is estimated from nearby towns.");
  });

  it("names another night by its name", () => {
    expect(rankDarkSky([spot("Black Knob", 45, 21.6)], night(3), HOME, NOW, ZONE)[0]!.hours).toBe("Friday night: leave by 4:32 · full dark 6:21 pm");
  });

  it("offers a clear, dark night this week when tonight is cloudy, never a freezing one", () => {
    const cloudy = night(0, { sky: { atUtc: "2026-12-15T23:21:00Z", forecast: "Mostly Cloudy", temperatureF: 40 } });
    const friday = night(3, { moon: { name: "first quarter", percent: 50 }, sky: { atUtc: "", forecast: "Clear", temperatureF: 38 } });
    expect(darkOutlookPick([cloudy, night(1, { sky: { atUtc: "", forecast: "Clear", temperatureF: 25 } }), friday], 0, NOW, ZONE))
      .toEqual({ text: "Friday night looks better: first quarter, Clear, 38°F.", label: "Plan for friday night", nth: 3 });
    expect(darkOutlookPick([cloudy, night(1, { sky: { atUtc: "", forecast: "Clear", temperatureF: 25 } })], 0, NOW, ZONE))
      .toEqual({ text: "The clear, dark nights this week are below freezing.", label: null, nth: null });
    expect(darkOutlookPick([night(0, { sky: { atUtc: "", forecast: "Clear", temperatureF: 40 } })], 0, NOW, ZONE)).toBeNull();
  });
});
