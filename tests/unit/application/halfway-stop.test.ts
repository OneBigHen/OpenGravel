import { describe, expect, it } from "vitest";

import type { AlongStop, LngLat } from "@/application/map-layers";
import { lineLengthMeters } from "@/application/map-layers";
import {
  halfwayDetail,
  halfwayMeal,
  halfwayStretch,
  pickHalfwayStops,
} from "@/application/places/halfway-stop";
import type { OpeningHours } from "@/application/places/opening-hours";

const ZONE = "America/New_York";
// Saturday 13 June 2026, 10:30 am in Pennsylvania.
const DEPART = Date.parse("2026-06-13T14:30:00Z");
const THREE_HOURS = 3 * 3600;

/** 160 km due north in 160 steps. */
const LINE: LngLat[] = Array.from({ length: 161 }, (_, index) => [-76, 40 + index / 111.2] as const);
const TOTAL = lineLengthMeters(LINE);

function hours(from: string, to: string): OpeningHours {
  return { zone: ZONE, ranges: [[`2026-06-13T${from}`, `2026-06-13T${to}`]] };
}

function stop(name: string, routeMeters: number, offMeters: number, open?: OpeningHours): AlongStop {
  const stretchStart = TOTAL * 0.35;
  return {
    feature: {
      id: `tomtom:${name}`,
      layerId: "food",
      name,
      detail: "Main Street",
      weight: null,
      geometry: { type: "Point", coordinates: [-76, 40 + routeMeters / 111_200] },
      ...(open === undefined ? {} : { hours: open }),
    },
    alongMeters: routeMeters - stretchStart,
    offMeters,
  };
}

const MIDDLE = TOTAL / 2;
const STOPS: AlongStop[] = [
  stop("Unknown Grill", MIDDLE, 40),
  stop("McDonald's", MIDDLE, 20, hours("05:00", "23:00")),
  stop("Mom's Diner", MIDDLE + 6_000, 800, hours("06:00", "15:00")),
  stop("Dutch Kitchen", MIDDLE + 300, 50, hours("06:00", "20:00")),
  stop("Breakfast Nook", MIDDLE - 200, 30, hours("06:00", "11:00")),
  stop("Bimbo Bakeries USA", MIDDLE, 30, hours("06:00", "20:00")),
];

describe("lunch halfway", () => {
  it("cuts the middle stretch of the route", () => {
    const stretch = halfwayStretch(LINE)!;
    expect(stretch.startMeters).toBeCloseTo(TOTAL * 0.35, 0);
    expect(lineLengthMeters(stretch.line)).toBeCloseTo(TOTAL * 0.3, -1);
    expect(stretch.line[0]![1]).toBeCloseTo(40 + (TOTAL * 0.35) / 111_200, 3);
    expect(halfwayStretch([[-76, 40]])).toBeNull();
  });

  it("picks the local place near the middle that is open when the rider gets there", () => {
    const stretch = halfwayStretch(LINE)!;
    const picks = pickHalfwayStops(STOPS, { departureMs: DEPART, durationSeconds: THREE_HOURS, stretch });
    // Chains and plants are left out; a place closed by then is left out.
    expect(picks.map((pick) => pick.name)).toEqual(["Dutch Kitchen", "Mom's Diner", "Unknown Grill"]);
    const [best] = picks;
    expect(best).toMatchObject({ detourMinutes: 0, hours: "open till 8 pm", open: true });
    expect(best!.mile).toBeCloseTo((MIDDLE + 300) / 1609.344, 1);
    // Half of three hours after 10:30 am.
    expect(Math.abs(best!.arrivalMs - (DEPART + 1.5 * 3600_000))).toBeLessThan(2 * 60_000);
    expect(picks[2]).toMatchObject({ hours: "hours unknown", open: null });
  });

  it("knows a chain by its brand, skips ice cream for a meal, and puts fast food behind a sit-down place", () => {
    const stretch = halfwayStretch(LINE)!;
    const branded = (name: string, kinds: string[], brand?: string, offset = 0): AlongStop => {
      const base = stop(name, MIDDLE + offset, 40, hours("06:00", "20:00"));
      return { ...base, feature: { ...base.feature, kinds, ...(brand === undefined ? {} : { brand }) } };
    };
    const picks = pickHalfwayStops([
      branded("Subway Muncy Plaza", ["restaurant", "sandwich"], "Subway"),
      branded("Zaspy's Scoops", ["ice cream parlor", "restaurant"]),
      branded("Riss's Place", ["fast food", "restaurant"]),
      branded("Water Street Tavern", ["restaurant"], undefined, 3_000),
    ], { departureMs: DEPART, durationSeconds: THREE_HOURS, stretch });
    expect(picks.map((pick) => pick.name)).toEqual(["Water Street Tavern", "Riss's Place"]);
  });

  it("names the meal by the hour the rider gets there", () => {
    expect(halfwayMeal(Date.parse("2026-06-13T12:00:00Z"), ZONE)).toBe("Breakfast");
    expect(halfwayMeal(Date.parse("2026-06-13T16:00:00Z"), ZONE)).toBe("Lunch");
    expect(halfwayMeal(Date.parse("2026-06-13T14:33:00Z"), ZONE)).toBe("Brunch");
    expect(halfwayMeal(Date.parse("2026-06-13T22:30:00Z"), ZONE)).toBe("Dinner");
    expect(halfwayMeal(Date.parse("2026-06-13T20:00:00Z"), ZONE)).toBe("A bite");
  });

  it("says where, how far off, the hours and when the rider gets there", () => {
    const stretch = halfwayStretch(LINE)!;
    const [best] = pickHalfwayStops(STOPS, { departureMs: DEPART, durationSeconds: THREE_HOURS, stretch });
    expect(halfwayDetail(best!, ZONE)).toMatch(/^mile 50 · on your route · open till 8 pm · you get there about 12 pm$/);
  });
});
