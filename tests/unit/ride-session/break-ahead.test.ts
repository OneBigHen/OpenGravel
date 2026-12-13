import { describe, expect, it } from "vitest";
import { breakAhead } from "@/application/ride-session/break-ahead";
import type { AheadRideInterestPoint } from "@/application/ride-interest/ahead-of-rider";

function place(kind: string, name: string, aheadMiles: number): AheadRideInterestPoint {
  return {
    aheadMiles, offRouteMiles: 0.1,
    point: { id: `ri:layer:${kind}:${name}`, filter: "food", kind: kind as never, name, coordinate: { lat: 40.8, lon: -75.7 }, summary: null, photoUrl: null, detailUrl: null, attribution: "OSM" },
  };
}
const NOON = 12 * 60;
const ahead = [place("fuel", "Sunoco", 2), place("coffee", "Wawa", 3.5), place("food", "Jim's Diner", 6.2)];

describe("a proactive break on the ride", () => {
  it("offers lunch at the next diner once the rider has been out a while around midday", () => {
    expect(breakAhead({ ahead, riddenMinutes: 70, minutesOfDay: NOON, remainingMiles: 60 }))
      .toMatchObject({ kind: "lunch", text: "Lunch · Jim's Diner in 6.2 mi" });
  });

  it("offers a coffee break after two hours in the saddle at any hour, coffee before food", () => {
    expect(breakAhead({ ahead, riddenMinutes: 125, minutesOfDay: 16 * 60, remainingMiles: 60 }))
      .toMatchObject({ kind: "break", text: "2 h 5 min riding · Wawa in 3.5 mi for a break" });
  });

  it("stays quiet early in the ride, near the finish, with nothing suitable ahead, or past the finish", () => {
    expect(breakAhead({ ahead, riddenMinutes: 20, minutesOfDay: NOON, remainingMiles: 60 })).toBeNull();
    expect(breakAhead({ ahead, riddenMinutes: 150, minutesOfDay: NOON, remainingMiles: 10 })).toBeNull();
    expect(breakAhead({ ahead: [place("fuel", "Sunoco", 2)], riddenMinutes: 150, minutesOfDay: NOON, remainingMiles: 60 })).toBeNull();
    expect(breakAhead({ ahead: [place("food", "Far Diner", 30)], riddenMinutes: 150, minutesOfDay: NOON, remainingMiles: 60 })).toBeNull();
    expect(breakAhead({ ahead: [place("food", "After", 20)], riddenMinutes: 70, minutesOfDay: NOON, remainingMiles: 18 })).toBeNull();
    expect(breakAhead({ ahead, riddenMinutes: null, minutesOfDay: NOON, remainingMiles: 60 })).toBeNull();
  });

  it("works on a Free Ride with no finish", () => {
    expect(breakAhead({ ahead, riddenMinutes: 60, minutesOfDay: NOON, remainingMiles: null })?.kind).toBe("lunch");
  });

  it("rounds the riding time as a whole and skips lunch once taken", () => {
    const coffee = [place("coffee", "Bean There", 3)];
    expect(breakAhead({ ahead: coffee, riddenMinutes: 119.6, minutesOfDay: 16 * 60, remainingMiles: 60 })?.text).toMatch(/^2 h riding/);
    const lunch = breakAhead({ ahead, riddenMinutes: 60, minutesOfDay: NOON, remainingMiles: 60, lunchTaken: true });
    expect(lunch).toBeNull();
  });
});
