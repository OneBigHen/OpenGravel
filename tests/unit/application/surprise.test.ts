import { describe, expect, it } from "vitest";
import { surpriseReturn, surpriseBudget, surpriseHeading, surpriseHero, surprisePlan } from "@/application/planner/surprise";

describe("Surprise me", () => {
  it("reserves 20 minutes even at the upper end of the planner's tolerance", () => {
    for (const minutes of [45, 46, 64.9, 90, 140, 180, 600]) {
      const budget = surpriseBudget(minutes, false);
      expect(budget.targetMinutes + budget.toleranceMinutes).toBeLessThanOrEqual(minutes - 20);
      expect(budget.targetMinutes).toBeGreaterThanOrEqual(20);
      expect(budget.note).toBeNull();
    }
  });
});

it("chooses a short loop in low light, darkness or missing daylight", () => {
  expect(surpriseBudget(44.99, false)).toMatchObject({ targetMinutes: 20, note: expect.stringMatching(/Evening/) });
  expect(surpriseBudget(500, true).note).toContain("dark");
  expect(surpriseBudget(null, false).note).toContain("unknown");
  expect(surprisePlan({ lat: 40, lon: -75 }, "any", new Date("2026-12-13T09:00:00Z")).note).toContain("dark");
});

it("re-rolls without ever repeating the last heading", () => {
  for (const last of ["north", "east", "south", "west"] as const) {
    const choices = [0, 0.4, 0.99].map(random => surpriseHeading(last, random));
    expect(new Set(choices).size).toBe(3);
    expect(choices).not.toContain(last);
  }
});

it("names the twistiest road and reports the actual return even if late", () => {
  const start = new Date(2026, 11, 13, 15, 0).getTime();
  const plan = { start, sunset: start + 90 * 60000, heading: "north" as const, ...surpriseBudget(90, false) };
  const hero = surpriseHero(plan, 3600, { roads: [
    { name: "Long Rd", rating: 600, riddenMeters: 8000 },
    { name: "Blue Mountain", rating: 1100, riddenMeters: 3219 },
  ] }, []);
  expect(hero.title).toContain("Blue Mountain");
  expect(hero.curve).toMatch(/2.*mi.*Blue Mountain/);
  expect(hero.back).toBe("Back by 4:00 PM, 30 min before sunset");
  expect(surpriseReturn(plan, 3600, start + 40 * 60000)).toBe("Back by 4:40 PM, 10 min after sunset");
  expect(surpriseHero(plan, 6000, null, []).back).toContain("10 min after sunset");
  expect(surpriseHero(plan, 600, null, []).curve).toBeNull();
});

it("reads long sunset margins in hours and names an unnamed loop as a loop, not an out-and-back", () => {
  const start = new Date(2026, 11, 13, 8, 0).getTime();
  const plan = { start, sunset: start + 9 * 3600000, heading: "west" as const, ...surpriseBudget(120, false) };
  expect(surpriseReturn(plan, 2 * 3600 + 30 * 60)).toBe("Back by 10:30 AM, 6 h 30 min before sunset");
  const line = [{ lat: 40.87, lon: -75.73 }, { lat: 40.9, lon: -76.0 }, { lat: 40.8, lon: -76.0 }, { lat: 40.87, lon: -75.73 }];
  const title = surpriseHero(plan, 3600, null, line).title;
  expect(title).toMatch(/^(North|East|South|West) loop$/);
  expect(title).not.toContain("and back");
});
