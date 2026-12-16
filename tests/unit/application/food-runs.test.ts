import { describe, expect, it } from "vitest";

import type { PlaceMatch } from "@/application/geocoding/place-search";
import { FOOD_RUNS, foodRunKind, isChain, rankFoodRun, type FoodRunPlace } from "@/application/places/food-runs";
import type { Coordinate } from "@/domain/ride/types";

const HOME: Coordinate = { lat: 40.634, lon: -75.99 }; // Hawk Mountain
// Saturday 13 June 2026, 1:00 pm in Pennsylvania.
const NOW = Date.parse("2026-06-13T17:00:00Z");
const ZONE = "America/New_York";

/** A place `miles` due north of home. */
function place(name: string, miles: number, extra: Partial<PlaceMatch> = {}): PlaceMatch {
  return { id: `t:${name}`, name, label: name, context: "", provider: "tomtom", coordinate: { lat: HOME.lat + miles / 69.05, lon: HOME.lon }, ...extra };
}

const allDay = { zone: ZONE, ranges: [["2026-06-13T11:00", "2026-06-13T21:00"]] as [string, string][] };
const lunchOnly = { zone: ZONE, ranges: [["2026-06-13T11:00", "2026-06-13T13:20"]] as [string, string][] };

describe("food run kinds", () => {
  it("offers the runs riders ask for, and events", () => {
    expect(FOOD_RUNS.map((kind) => kind.label)).toEqual(["Ice cream", "Diner", "Coffee", "Pie & bakery", "BBQ", "Brewery", "Happy hour", "Sunset", "Sunrise", "Stars", "Events"]);
    expect(foodRunKind("bbq")?.query).toBe("barbecue");
    expect(foodRunKind("happy-hour")?.query).toBeNull();
    expect(foodRunKind("nope")).toBeNull();
  });

  it("knows a chain by its brand or its name", () => {
    expect(isChain({ name: "Dairy Queen Grill & Chill" })).toBe(true);
    expect(isChain({ name: "Rita's Italian Ice" })).toBe(true);
    expect(isChain({ name: "Bloody Spur Creamery", brand: "Bloody Spur" })).toBe(true);
    expect(isChain({ name: "Hershey's Ice Cream Stand" })).toBe(false);
    expect(isChain({ name: "Ritas Farm Market" })).toBe(false);
  });

  it.each([
    "Dunkin' Donuts", "Starbucks - Lehighton", "Wawa #8123", "Baskin-Robbins", "Perkins Restaurant & Bakery",
    "TGI Fridays", "Applebee's Grill + Bar", "Carvel Ice Cream", "Rita's of Lehighton", "Starbucks (Route 209)",
  ])("knows the chain in %s, with its own words or a branch label after it", (name) => {
    expect(isChain({ name })).toBe(true);
  });

  it("leaves out plants and wholesalers that share a food word", () => {
    const rows = rankFoodRun("bakery", [
      { place: place("Bimbo Bakeries", 22) },
      { place: place("Gonnella Frozen Products", 23) },
      { place: place("Gemco Stores Inc Right A Way", 23) },
      { place: place("Senape's Bakery", 24) },
      { place: place("Dutch Kitchen LLC", 25) },
    ], HOME, NOW, ZONE);
    // A company name is not a stop, but a local place registered as an LLC is.
    expect(rows.map((row) => row.place.name)).toEqual(["Senape's Bakery", "Dutch Kitchen LLC"]);
  });

  it.each(["Perkins Family Farm Creamery", "Outback Trail Diner", "Subway Diner", "Joe's near Wawa", "Carvel Farm Stand"])(
    "keeps %s, a local place that only shares a word with a chain",
    (name) => {
      expect(isChain({ name })).toBe(false);
    },
  );
});

describe("ranking a food run", () => {
  it("keeps runs 8–40 mi out, drops chains, and puts open-on-arrival first", () => {
    const rows = rankFoodRun("ice-cream", [
      { place: place("Too Close Creamery", 3, { hours: allDay }) },
      { place: place("Far Away Freeze", 55, { hours: allDay }) },
      { place: place("Dairy Queen", 20, { hours: allDay }) },
      { place: place("Lunch Only Scoops", 21, { hours: lunchOnly }) },
      { place: place("No Hours Dairy Bar", 24) },
      { place: place("Mountain Creamery", 30, { hours: allDay }) },
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours])).toEqual([
      ["Mountain Creamery", "Open till 9 pm"],
      ["No Hours Dairy Bar", "Hours unknown"],
      ["Lunch Only Scoops", "Closed by the time you get there"],
    ]);
    expect(rows[0]!.open).toBe(true);
    expect(rows[0]!.mile).toBeCloseTo(30, 0);
  });

  it("prefers about a half-hour ride among equally open places", () => {
    const rows = rankFoodRun("diner", [
      { place: place("Long Way Diner", 38, { hours: allDay }) },
      { place: place("Just Right Diner", 23, { hours: allDay }) },
      { place: place("Short Hop Diner", 9, { hours: allDay }) },
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => row.place.name)).toEqual(["Just Right Diner", "Long Way Diner", "Short Hop Diner"]);
  });

  it("lists a place once when two ring searches both found it", () => {
    const twice: FoodRunPlace = { place: place("Twice Found BBQ", 20, { hours: allDay }) };
    expect(rankFoodRun("bbq", [twice, { place: { ...twice.place, id: "t:other" } }], HOME, NOW, ZONE)).toHaveLength(1);
  });
});

describe("happy hour runs", () => {
  const bar = (name: string, miles: number, from: string, until: string, specials: string[] = []): FoodRunPlace =>
    ({ place: place(name, miles, { provider: "places" }), fromUtc: from, untilUtc: until, specials, schedule: "Mon–Fri 3–6 PM" });

  it("says till when, shows the specials, and drops what is over by arrival", () => {
    const rows = rankFoodRun("happy-hour", [
      bar("Barrel and Ale", 22, "2026-06-13T19:00:00Z", "2026-06-13T21:00:00Z", ["$1 off drinks and drafts", "$5 wings", "$6 nachos"]),
      bar("Early Bird Tap", 20, "2026-06-13T15:00:00Z", "2026-06-13T17:20:00Z"),
      bar("Already On Pub", 15, "2026-06-13T16:00:00Z", "2026-06-13T22:00:00Z"),
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours, row.note])).toEqual([
      ["Barrel and Ale", "Happy hour 3–5 pm", "$1 off drinks and drafts · $5 wings"],
      ["Already On Pub", "Happy hour till 6 pm", "Mon–Fri 3–6 PM"],
      ["Early Bird Tap", "Over by the time you get there", "Mon–Fri 3–6 PM"],
    ]);
  });
});

describe("happy hours known only by their weekly schedule", () => {
  const scheduled = (name: string, miles: number, schedule: string): FoodRunPlace =>
    ({ place: place(name, miles, { provider: "places" }), fromUtc: null, untilUtc: null, specials: [], schedule });

  it("reads the schedule for when the rider gets there", () => {
    // Saturday 1 pm; 20 mi is about 40 minutes.
    const rows = rankFoodRun("happy-hour", [
      scheduled("Weekend Tap", 20, "Sat–Sun 1–3 PM"),
      scheduled("Later Lounge", 22, "Daily 4:30–6:30 PM"),
      scheduled("Weekday Only", 18, "Mon–Fri 3–6 PM"),
      scheduled("Mystery Bar", 21, "Ask your server"),
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours, row.open])).toEqual([
      ["Later Lounge", "Happy hour 4:30–6:30 pm", true],
      ["Weekend Tap", "Happy hour till 3 pm", true],
      ["Mystery Bar", "Ask your server", undefined],
      ["Weekday Only", "Over by the time you get there", false],
    ]);
  });
});

describe("event runs", () => {
  const event = (name: string, miles: number, from: string | null, until: string | null, extra: Partial<FoodRunPlace> = {}): FoodRunPlace =>
    ({ place: place(name, miles, { provider: "places" }), fromUtc: from, untilUtc: until, when: "Sat 7 PM", about: "Fairgrounds · festival", ...extra });

  it("puts motorcycle events first, then the soonest, and drops what has ended", () => {
    const rows = rankFoodRun("events", [
      event("Fall Fest", 25, "2026-06-14T14:00:00Z", "2026-06-14T21:00:00Z"),
      event("Strawberry Social", 18, "2026-06-13T16:00:00Z", "2026-06-13T20:00:00Z"),
      event("Bike Night", 30, "2026-06-18T22:00:00Z", "2026-06-19T01:00:00Z", { motorcycle: true, about: "Dealer lot" }),
      event("Morning Market", 15, "2026-06-13T12:00:00Z", "2026-06-13T16:00:00Z"),
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours, row.note])).toEqual([
      ["Bike Night", "Starts Thu 6 pm", "Motorcycle event · Dealer lot"],
      ["Strawberry Social", "On now till 4 pm", "Fairgrounds · festival"],
      ["Fall Fest", "Starts Sun 10 am", "Fairgrounds · festival"],
    ]);
  });

  it("drops an event with a start long past and no end, instead of calling it on now", () => {
    const rows = rankFoodRun("events", [
      event("Last Week's Show", 20, "2026-06-10T14:00:00Z", null),
      event("Cruise In", 22, "2026-06-13T15:00:00Z", null),
    ], HOME, NOW, ZONE);
    expect(rows.map((row) => [row.place.name, row.hours])).toEqual([["Cruise In", "On now"]]);
  });

  it("falls back to the source's own time words when it gave no times", () => {
    const [row] = rankFoodRun("events", [event("Open House", 20, null, null)], HOME, NOW, ZONE);
    expect(row).toMatchObject({ hours: "Sat 7 PM", open: undefined });
  });
});
