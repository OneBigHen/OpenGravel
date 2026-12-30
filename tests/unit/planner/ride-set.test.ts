import { describe, expect, it } from "vitest";

import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { fullName, headsToward, minutesAfterDark, namedRoads, rideOrder, rideSetWords, type RideSetEntry, viaWords } from "@/application/planner/ride-set";
import type { RouteInstruction } from "@/domain/route/types";

const START = { lon: -75.8, lat: 40.7 };
const loopTo = (lon: number, lat: number) => [START, { lon: lon - 0.05, lat }, { lon: lon + 0.05, lat }, START];
const step = (roadName: string, miles: number): RouteInstruction => ({ text: roadName, distanceMeters: miles * 1609.344, durationSeconds: 60, type: "turn", roadName });

function entry(id: string, input: { unpavedMi: number | null; curvyMi: number; addedMinutes: number; roads: RouteInstruction[]; line?: RideSetEntry["line"] }): RideSetEntry {
  const card = {
    routeId: id, roleKey: "alternative", roleLabel: "", durationLabel: "", distanceLabel: "", addedTimeLabel: null, badges: [],
    addedMinutes: input.addedMinutes, unknownSurfaceMi: 0,
    measurements: { curvyMi: input.curvyMi, unpavedMi: input.unpavedMi, busyShare: 0.1 },
  } as unknown as RouteCardVm;
  return { card, line: input.line ?? loopTo(-75.8, 41), instructions: input.roads };
}

describe("ride set words", () => {
  const rides = [
    entry("a", { curvyMi: 12, unpavedMi: 2, addedMinutes: 9, roads: [step("Mountain Road", 6), step("Pine Hill Road", 5)] }),
    entry("b", { curvyMi: 8, unpavedMi: 9, addedMinutes: 4, roads: [step("Mountain Road", 7), step("Fritz Valley Road", 4)], line: loopTo(-75.4, 40.7) }),
    entry("c", { curvyMi: 7, unpavedMi: 3, addedMinutes: 0, roads: [step("PA 309", 20)], line: loopTo(-76.2, 40.7) }),
  ];

  it("names each ride by a road the others do not follow", () => {
    expect(rideSetWords(rides, true).map((ride) => ride.name)).toEqual(["Pine Hill Rd loop", "Fritz Valley Rd loop", "West loop"]);
  });

  it("passes over a street name half the towns have", () => {
    const main = entry("m", { curvyMi: 4, unpavedMi: 0, addedMinutes: 0, roads: [step("Main Street", 9), step("Fritz Valley Road", 4)] });
    expect(rideSetWords([main], true)[0]!.name).toBe("Fritz Valley Rd loop");
    expect(rideSetWords([entry("n", { curvyMi: 4, unpavedMi: 0, addedMinutes: 0, roads: [step("East Main Street", 9)] })], true)[0]!.name).toBe("East Main St loop");
  });

  it("says on each card the one thing that sets the ride apart", () => {
    expect(rideSetWords(rides, true).map((ride) => ride.trait)).toEqual(["Most bends", "Most gravel", "Home soonest"]);
  });

  it("says one measured reason per ride", () => {
    expect(rideSetWords(rides, true).map((ride) => ride.reason)).toEqual(["Heads north · most bends", "Heads east · most gravel", "Heads west · home soonest"]);
  });

  it("never compares gravel when one ride did not measure it", () => {
    const unknown = [rides[0]!, rides[1]!, entry("d", { curvyMi: 3, unpavedMi: null, addedMinutes: 0, roads: [] })];
    expect(rideSetWords(unknown, true).map((ride) => ride.reason).join()).not.toContain("gravel");
  });

  it("does not call a way to a place a loop", () => {
    expect(rideSetWords(rides, false).map((ride) => ride.name)).toEqual(["Via Pine Hill Rd", "Via Fritz Valley Rd", "Way 3"]);
  });

  it("names every way to a place after the place, and says the road that is its own", () => {
    const words = rideSetWords(rides, false, null, null, "New Hope, PA");
    expect(words.map((ride) => ride.name)).toEqual(["New Hope", "New Hope", "New Hope"]);
    expect(words.map((ride) => ride.via)).toEqual(["Via Pine Hill Rd", "Via Fritz Valley Rd", null]);
    expect(words.map(fullName)).toEqual(["New Hope via Pine Hill Rd", "New Hope via Fritz Valley Rd", "New Hope"]);
    // A bare pin is no name, and a loop goes nowhere.
    expect(rideSetWords(rides, false, null, null, "40.1234, -75.5678")[0]).toMatchObject({ name: "Via Pine Hill Rd", via: null });
    expect(rideSetWords(rides, true, null, null, "New Hope, PA")[0]!.via).toBeNull();
  });

  it("keeps a ride's own name, and never numbers a route that stands alone", () => {
    expect(rideSetWords(rides, false, "Lunch Run to Hermy's").map((ride) => ride.name)).toEqual(["Lunch Run to Hermy's", "Via Fritz Valley Rd", "Way 3"]);
    // A road the rider put in every one of them comes first, beside the one that tells them apart.
    expect(rideSetWords(rides, true, null, "Pine Hill Road").map((ride) => ride.name)).toEqual(["Pine Hill Rd and Mountain Rd", "Pine Hill Rd and Fritz Valley Rd", "Pine Hill Rd"]);
    expect(rideSetWords([rides[2]!], false).map((ride) => ride.name)).toEqual(["Your route"]);
  });

  it("leaves route numbers out of road names", () => {
    expect(namedRoads([step("US 22", 30), step("Bake Oven Road (closed in winter)", 2)])).toEqual(["Bake Oven Road"]);
    expect(namedRoads([step("Ramp C", 9), step("PA 309 Ramp", 8), step("Exit 31", 7), step("Rampart Road", 2)])).toEqual(["Rampart Road"]);
  });

  it("reads which way a loop heads, or nothing", () => {
    expect(headsToward(loopTo(-75.8, 40.4))).toBe("south");
    expect(headsToward([START])).toBeNull();
  });
});

describe("minutes after dark", () => {
  const sunset = "2026-12-22T21:41:00.000Z";
  const now = Date.parse("2026-12-22T20:41:00.000Z");
  it("counts only a ride that ends after sunset", () => {
    expect(minutesAfterDark(sunset, now, 5400)).toBe(30);
    expect(minutesAfterDark(sunset, now, 1800)).toBeNull();
  });
  it("says nothing when sunset or the ride time is unknown", () => {
    expect(minutesAfterDark(null, now, 5400)).toBeNull();
    expect(minutesAfterDark(sunset, now, undefined)).toBeNull();
  });
});

describe("which cards, in what order", () => {
  const offered = ["a", "b", "c", "d", "e"];
  it("leads with the recommended ride until the rider picks", () => {
    expect(rideOrder({ before: ["a"], offered, chosen: "d", picked: false, most: 3 })).toEqual(["d", "a", "b"]);
  });
  it("holds still once the rider has picked", () => {
    expect(rideOrder({ before: ["d", "a"], offered, chosen: "a", picked: true, most: 3 })).toEqual(["d", "a", "b"]);
  });
  it("always shows the chosen ride, and never one that is gone", () => {
    expect(rideOrder({ before: ["x", "a", "b"], offered, chosen: "e", picked: true, most: 3 })).toEqual(["a", "b", "e"]);
  });
});

it.each([
  ["Baptistown, NJ", "Via Baptistown"],
  ["Near Stockton, Hunterdon County, NJ", "Near Stockton"],
  ["142 Sandy Ridge Mount Airy Road, Delaware, NJ", "Via Sandy Ridge Mount Airy Rd"],
  ["Swamp Creek Road", "Via Swamp Creek Rd"],
  ["1 Fish Cafe, Easton, PA", "Via 1 Fish Cafe"],
])("names a loop by its stop: %s", (label, words) => { expect(viaWords(label)).toBe(words); });
