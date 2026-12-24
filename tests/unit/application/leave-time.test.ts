import { describe, expect, it } from "vitest";

import { clockWords, dayWords, endWords, fromLocalField, leavesLater, leaveWords, nextMorning, toLocalField } from "@/application/planner/leave-time";

/** Local times throughout: the words are the phone's own clock, whatever zone the test runs in. */
const local = (day: number, hour: number, minute = 0): Date => new Date(2026, 11, day, hour, minute);

describe("when a ride leaves", () => {
  it("offers tomorrow at nine in the evening, and today at nine before dawn", () => {
    expect(leaveWords(nextMorning(local(22, 20, 30).getTime()), local(22, 20, 30).getTime())).toBe("Tomorrow 9 AM");
    expect(leaveWords(nextMorning(local(22, 5).getTime()), local(22, 5).getTime())).toBe("Today 9 AM");
    // At ten to nine "this morning" is as good as now.
    expect(dayWords(nextMorning(local(22, 8, 50).getTime()), local(22, 8, 50).getTime())).toBe("Tomorrow");
  });

  it("names a day this week, and a date after that", () => {
    const now = local(22, 20).getTime();
    expect(dayWords(local(26, 10).toISOString(), now)).toBe("Sat");
    expect(dayWords(local(30, 10).toISOString(), now)).toBe("Dec 30");
    expect(clockWords(local(26, 16, 30).toISOString())).toBe("4:30 PM");
  });

  it("treats a time gone by as now", () => {
    const at = local(22, 9).toISOString();
    expect(leavesLater({ kind: "future", at }, local(22, 8).getTime())).toBe(at);
    expect(leavesLater({ kind: "future", at }, local(22, 9, 1).getTime())).toBeNull();
    expect(leavesLater({ kind: "now" }, 0)).toBeNull();
  });

  it("goes through the phone's own time field and back unchanged", () => {
    const at = local(26, 7, 5).toISOString();
    expect(fromLocalField(toLocalField(at))).toBe(at);
    expect(fromLocalField("")).toBeNull();
  });
});

it("says when a ride is over: to the minute for a trip, to five for a loop", () => {
  const at = new Date(2026, 11, 23, 22, 26, 40).getTime();
  expect(endWords(false, at)).toBe("Arrive 10:27 PM");
  expect(endWords(true, at)).toBe("Home ~10:25 PM");
});
