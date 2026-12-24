import { beforeEach, describe, expect, it } from "vitest";

import { fitWords, homeByOf, homeFit, loopAskFor, nextClockTime, ridingMinutes, setHomeBy, shortFit, suggestedHomeBy, type HomeBy } from "@/application/planner/home-by";

const LEAVE = new Date(2026, 5, 6, 9, 0).getTime();
const at = (hours: number, minutes = 0, day = 6): string => new Date(2026, 5, day, hours, minutes).toISOString();
const home = (over: Partial<HomeBy> = {}): HomeBy => ({ at: at(11, 15), stopMinutes: 0, reserveMinutes: 10, ...over });

describe("back by a time", () => {
  it("leaves for riding what stops and reserve do not take", () => {
    expect(ridingMinutes(home(), LEAVE)).toBe(125);
    expect(ridingMinutes(home({ stopMinutes: 30 }), LEAVE)).toBe(95);
    expect(ridingMinutes(home(), new Date(2026, 5, 6, 12).getTime())).toBeLessThan(0);
  });

  it("asks for a loop whose longest answer still fits, and for none when there is no room", () => {
    for (const hour of [10, 11, 12, 15, 17]) {
      const clock = home({ at: at(hour, 30) });
      const { minutes, toleranceMinutes } = loopAskFor(clock, LEAVE)!;
      expect(minutes + toleranceMinutes).toBeLessThanOrEqual(ridingMinutes(clock, LEAVE));
      expect(minutes).toBeGreaterThanOrEqual(ridingMinutes(clock, LEAVE) * 0.75);
    }
    expect(loopAskFor(home({ at: at(9, 40) }), LEAVE)).toBeNull();
  });

  it("counts what is left from raw seconds, stops and stays, and never rounds in the rider's favour", () => {
    expect(homeFit(home(), LEAVE, 120 * 60)).toEqual({ homeMs: LEAVE + 120 * 60_000, spareMinutes: 15, verdict: "fits" });
    expect(homeFit(home(), LEAVE, 120 * 60 + 1)?.spareMinutes).toBe(14);
    expect(homeFit(home({ stopMinutes: 15 }), LEAVE, 120 * 60)).toMatchObject({ spareMinutes: 0, verdict: "tight" });
    expect(homeFit(home(), LEAVE, 120 * 60, 10 * 60)).toMatchObject({ spareMinutes: 5, verdict: "tight" });
    expect(homeFit(home(), LEAVE, 135 * 60 + 1)).toMatchObject({ spareMinutes: -1, verdict: "late" });
    // The same ride, twenty minutes later.
    expect(homeFit(home(), LEAVE + 20 * 60_000, 120 * 60)).toMatchObject({ spareMinutes: -5, verdict: "late" });
  });

  it("never says a ride fits when its time is not known", () => {
    for (const seconds of [undefined, Number.NaN, 0]) expect(homeFit(home(), LEAVE, seconds)).toBeNull();
    expect(homeFit(home({ at: "soon" }), LEAVE, 60)).toBeNull();
  });

  it("says it in a rider's words", () => {
    const words = (minutes: number) => fitWords(homeFit(home(), LEAVE, minutes * 60)!, home());
    expect(words(111)).toBe("24 min to spare");
    expect(words(131)).toBe("4 min to spare, less than your 10");
    expect(words(147)).toBe("12 min late");
    const short = (minutes: number) => shortFit(homeFit(home(), LEAVE, minutes * 60)!);
    expect([short(111), short(48), short(147), short(135)]).toEqual(["24 min spare", "1:27 spare", "12 min late", "0 min spare"]);
  });

  it("reads a clock time as the next one after leaving, past midnight too", () => {
    expect(nextClockTime("11:15", LEAVE)).toBe(at(11, 15));
    expect(nextClockTime("08:30", LEAVE)).toBe(at(8, 30, 7));
    expect(nextClockTime("01:00", new Date(2026, 5, 6, 22, 30).getTime())).toBe(at(1, 0, 7));
    expect(nextClockTime("", LEAVE)).toBeNull();
    expect(suggestedHomeBy(LEAVE + 60_000)).toBe(at(11, 45));
  });
});

describe("the note of it on this phone", () => {
  beforeEach(() => setHomeBy("ride_a", home()));
  it("belongs to one ride, and is the same object until it changes", () => {
    expect(homeByOf("ride_a")).toBe(homeByOf("ride_a"));
    expect(homeByOf("ride_b")).toBeNull();
    setHomeBy("ride_b", null);
    expect(homeByOf("ride_a")).toEqual(home());
    setHomeBy("ride_a", null);
    expect(homeByOf("ride_a")).toBeNull();
  });
});
