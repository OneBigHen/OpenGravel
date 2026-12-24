import { describe, expect, it } from "vitest";
import { riddenAt, riddenMonths, riddenTotals } from "@/application/library/ridden-months";

const ride = (name: string, startedAt: string | undefined, distanceMeters = 10_000, movingSeconds = 1_200, savedAt = "2026-12-24T12:00:00Z") =>
  ({ name, savedAt, recordedTrack: { startedAt, summary: { distanceMeters, movingSeconds } } });
const now = new Date("2026-12-24T12:00:00Z");

describe("the Ridden list by month", () => {
  it("puts a ride in the month it was ridden, newest first, with what the month adds up to", () => {
    const months = riddenMonths([
      ride("early", "2026-12-05T15:00:00Z", 20_000, 3_600),
      ride("autumn", "2026-11-14T15:00:00Z"),
      ride("late", "2026-12-20T15:00:00Z", 30_000, 5_400),
      ride("last year", "2025-12-20T15:00:00Z"),
    ], now);
    expect(months.map(({ key, label }) => [key, label])).toEqual([["2026-12", "December"], ["2026-11", "November"], ["2025-12", "December 2025"]]);
    expect(months[0]!.rides.map(({ name }) => name)).toEqual(["late", "early"]);
    expect(months[0]!.totals).toEqual({ rides: 2, meters: 50_000, movingSeconds: 9_000 });
  });
  it("falls back to the day it was saved when a ride kept no times", () => {
    expect(riddenAt(ride("old", undefined)).toISOString()).toBe("2026-12-24T12:00:00.000Z");
    expect(riddenAt(ride("broken", "not a time")).toISOString()).toBe("2026-12-24T12:00:00.000Z");
  });
  it("adds up nothing to nothing", () => {
    expect(riddenMonths([], now)).toEqual([]);
    expect(riddenTotals([])).toEqual({ rides: 0, meters: 0, movingSeconds: 0 });
  });
});
