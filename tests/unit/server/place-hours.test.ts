import { describe, expect, it } from "vitest";

import { openingAt, openWords } from "@/application/places/opening-hours";
import { keepsHolidayHours, placeHoursFrom } from "@/server/geocoding/place-hours";

const at = { lat: 40.13, lon: -75.51 };
const weekdays = [0, 1, 2, 3, 4].map((day) => `${day * 1440 + 540}-${day * 1440 + 1020}`).join(",");
const FILE = [
  `Main Street Coffee\tother\t40.13000\t-75.51000\t${weekdays}`,
  "Night Owl\tother\t40.13000\t-75.51000\t6480-7320",
  "Shell\tgas\t40.13000\t-75.51000\t0-10080",
  "broken line",
  "Bad\tother\t40.13\t-75.51\tMo-Fr",
].join("\n");
const hours = placeHoursFrom(FILE);
const noon = Date.parse("2026-12-14T17:00:00Z"); // Monday, noon in Pennsylvania

describe("place hours", () => {
  const cafe = (now: number) => ({ ...(hours.for({ name: "Main Street Coffee Co", kind: "coffee", coordinate: at }, now) === undefined ? {} : { hours: hours.for({ name: "Main Street Coffee Co", kind: "coffee", coordinate: at }, now)! }) });
  it("says until when it is open, and when it opens", () => {
    expect(openWords(cafe(noon), noon)).toEqual({ open: true, words: "Open till 5 pm" });
    const early = noon - 5 * 3_600_000;
    expect(openWords(cafe(early), early)).toEqual({ open: false, words: "Closed, opens 9 am" });
    const evening = noon + 6 * 3_600_000;
    expect(openWords(cafe(evening), evening)).toEqual({ open: false, words: "Closed now" });
    const sunday = noon - 86_400_000;
    expect(openWords(cafe(sunday), sunday)?.open).toBe(false);
  });
  it("runs past midnight and round the clock", () => {
    const friday = Date.parse("2026-12-19T05:30:00Z"); // Saturday 12:30 am, open since Friday noon
    expect(openingAt(hours.for({ name: "Night Owl", kind: "bar", coordinate: at }, friday), friday)?.open).toBe(true);
    expect(openWords({ hours: hours.for({ name: "Shell", kind: "gas", coordinate: at }, noon)! }, noon)).toEqual({ open: true, words: "Open now" });
  });
  it("claims nothing on a holiday, nor past the next one", () => {
    const christmas = Date.parse("2026-12-25T17:00:00Z");
    expect(cafe(christmas)).toEqual({});
    expect(hours.for({ name: "Shell", kind: "gas", coordinate: at }, christmas)).toBeDefined();
    const before = Date.parse("2026-12-22T17:00:00Z");
    expect(openingAt(cafe(before).hours, christmas)).toBeNull();
    for (const day of ["2026-11-26", "2027-03-28", "2026-04-05", "2027-01-01", "2026-07-04"]) expect(keepsHolidayHours(new Date(day)), day).toBe(true);
    for (const day of ["2026-11-19", "2027-04-04", "2026-12-14"]) expect(keepsHolidayHours(new Date(day)), day).toBe(false);
  });
  it("matches by name and place, and leaves the rest unknown", () => {
    expect(hours.for({ name: "Main Street Pizza", kind: "food", coordinate: at }, noon)).toBeUndefined();
    expect(hours.for({ name: "Main Street Coffee", kind: "coffee", coordinate: { lat: 40.133, lon: -75.51 } }, noon)).toBeUndefined();
    expect(hours.for({ name: "Main St Fuel LLC", kind: "gas", coordinate: { lat: 40.1302, lon: -75.51 } }, noon)).toBeDefined();
    expect(openWords({}, noon)).toBeNull();
  });
  it("keeps the right clock through the change to summer time", () => {
    const monday = Date.parse("2027-03-15T13:30:00Z"); // 9:30 am, the day after the clocks change
    expect(openWords(cafe(monday), monday)).toEqual({ open: true, words: "Open till 5 pm" });
  });
});
