import { describe, expect, it } from "vitest";

import { readRideWords, understoodWords } from "@/application/planner/ride-words";

// Saturday, 8:00 in the morning, local time, so the test reads the same in any zone.
const NOW = new Date(2026, 5, 6, 8, 0).getTime();
const local = (iso: string | null | undefined): string => {
  if (iso == null) return String(iso);
  const at = new Date(iso);
  return `${at.getDate()} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

describe("reading the ride question from a sentence (#534)", () => {
  it("reads a length, a kind of road, a leaving time and a time to be back", () => {
    const words = readRideWords("Three hours of twisty roads, leave at 9, back by 4", NOW);
    expect(words.minutes).toBe(180);
    expect(words.taste).toBe("curvy");
    expect(local(words.leaveAt)).toBe("6 09:00");
    expect(local(words.homeBy?.at)).toBe("6 16:00");
    expect(understoodWords(words)).toBe("Got it: 3 h, twisty pavement, leave today 9 AM and back by 4 PM.");
  });

  it("puts a length that is not on the question onto the nearest one, a tie going longer", () => {
    expect(readRideWords("an hour and a half", NOW).minutes).toBe(120);
    expect(readRideWords("a couple of hours", NOW).minutes).toBe(120);
    expect(readRideWords("2.5 hrs", NOW).minutes).toBe(180);
    expect(readRideWords("all day on gravel", NOW).minutes).toBe(300);
    expect(readRideWords("about 4 hours", NOW).minutes).toBe(300);
  });

  it("tells gravel, some gravel and no gravel apart", () => {
    expect(readRideWords("lots of gravel and dirt", NOW).taste).toBe("dirt");
    expect(readRideWords("mostly paved with a bit of gravel", NOW).taste).toBe("mixed");
    expect(readRideWords("curvy but no gravel please", NOW).taste).toBe("curvy");
    expect(readRideWords("fire roads", NOW).taste).toBe("dirt");
  });

  it("does not read a length as a leaving time, or a leaving delay as a length", () => {
    const about = readRideWords("about 3 hours", NOW);
    expect(about.leaveAt).toBeUndefined();
    expect(about.minutes).toBe(180);
    const soon = readRideWords("leave in 30 minutes for 2 hours", NOW);
    expect(local(soon.leaveAt)).toBe("6 08:30");
    expect(soon.minutes).toBe(120);
  });

  it("reads tomorrow, parts of the day and now", () => {
    expect(local(readRideWords("tomorrow at 7", NOW).leaveAt)).toBe("7 07:00");
    expect(local(readRideWords("tomorrow at 2", NOW).leaveAt)).toBe("7 14:00");
    expect(local(readRideWords("tomorrow", NOW).leaveAt)).toBe("7 09:00");
    expect(local(readRideWords("this afternoon", NOW).leaveAt)).toBe("6 13:00");
    expect(local(readRideWords("leave at 7:30 a.m.", NOW).leaveAt)).toBe("7 07:30");
    expect(readRideWords("leave now", NOW).leaveAt).toBeNull();
  });

  it("reads home by sunset only when the sunset is known and still ahead", () => {
    const sunset = new Date(2026, 5, 6, 20, 31).toISOString();
    const words = readRideWords("home by sunset", NOW, sunset);
    expect(words.homeBy).toMatchObject({ at: sunset, dark: true });
    expect(readRideWords("home by sunset", NOW, null).homeBy).toBeUndefined();
  });

  it("tells back stops it cannot set, and says when it understood nothing", () => {
    const words = readRideWords("2 hours, stop for coffee and gas", NOW);
    expect(words.stops).toEqual(["coffee", "gas"]);
    expect(understoodWords(words)).toBe("Got it: 2 h. Add the coffee and gas stops from Where to? once the rides show.");
    expect(understoodWords(readRideWords("something nice", NOW))).toBe("I didn't catch a time or a kind of road. Pick them below.");
  });

  it("does not read a time out of plain words", () => {
    const words = readRideWords("a ride with a view", NOW);
    expect(words.leaveAt).toBeUndefined();
    expect(words.homeBy).toBeUndefined();
    expect(words.minutes).toBeUndefined();
  });
});
