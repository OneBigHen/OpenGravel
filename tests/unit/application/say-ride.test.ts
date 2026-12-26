import { describe, expect, it } from "vitest";

import { rideSaid } from "@/application/planner/say-ride";

// Friday, 2026-05-15, 10:00 on the phone's own clock.
const now = new Date(2026, 4, 15, 10, 0).getTime();
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 4, day, hour, minute).toISOString();
const coffee = { label: "coffee", words: "coffee", icon: "coffee" } as const;
const gas = { label: "gas", words: "gas", icon: "gas" } as const;
const food = { label: "food", words: "food", icon: "food" } as const;
const view = { label: "overlook", words: "overlooks", icon: "view" } as const;

describe("a ride said in the rider's own words (#534)", () => {
  it.each<[string, ReturnType<typeof rideSaid>]>([
    ["Two hours, some gravel, stop for coffee around halfway, back by five.", { minutes: 120, taste: "mixed", stop: coffee, backBy: at(15, 17) }],
    ["two hours of twisties, coffee halfway, home before dark, avoid the turnpike", { minutes: 120, taste: "curvy", stop: coffee, backBy: "dark" }],
    ["2 hours", { minutes: 120 }],
    ["2h twisty", { minutes: 120, taste: "curvy" }],
    ["a couple of hours", { minutes: 120 }],
    ["about an hour", { minutes: 60 }],
    ["one hour of curvy roads", { minutes: 60, taste: "curvy" }],
    ["three hours mostly dirt", { minutes: 180, taste: "dirt" }],
    ["two and a half hours", { minutes: 120 }],
    ["2.5 hours, lots of gravel", { minutes: 120, taste: "dirt" }],
    ["90 minutes", { minutes: 60 }],
    ["half a day of dirt roads", { minutes: 180, taste: "dirt" }],
    ["all day ride", { minutes: 300 }],
    ["five hours", { minutes: 300 }],
    ["as much gravel as you can", { taste: "dirt" }],
    ["a little gravel", { taste: "mixed" }],
    ["a bit of dirt", { taste: "mixed" }],
    ["no gravel please", { taste: "curvy" }],
    ["no dirt, three hours", { minutes: 180, taste: "curvy" }],
    ["all pavement", { taste: "curvy" }],
    ["gravel", { taste: "mixed" }],
    ["gravel loop", { taste: "dirt" }],
    ["make it twistier", { taste: "curvy" }],
    ["back by 5", { backBy: at(15, 17) }],
    ["back by 5:30 pm", { backBy: at(15, 17, 30) }],
    ["back by half past four", { backBy: at(15, 16, 30) }],
    ["home by noon", { backBy: at(15, 12) }],
    ["be home before sunset", { backBy: "dark" }],
    ["home by 11", { backBy: at(15, 11) }],
    ["home by 9", { backBy: at(15, 21) }],
    ["leave at 2, back by 6", { leaveAt: at(15, 14), backBy: at(15, 18) }],
    ["leaving at noon for three hours", { leaveAt: at(15, 12), minutes: 180 }],
    ["tomorrow morning, two hours", { leaveAt: at(16, 9), minutes: 120 }],
    ["tomorrow at 10, some dirt", { leaveAt: at(16, 10), taste: "mixed" }],
    ["saturday at 8 am, twisty, lunch", { leaveAt: at(16, 8), taste: "curvy", stop: food }],
    ["sunday afternoon", { leaveAt: at(17, 13) }],
    ["tomorrow, back by 3", { leaveAt: at(16, 9), backBy: at(16, 15) }],
    ["back by afternoon", {}],
    ["back by around five", { backBy: at(15, 17) }],
    ["back by 5pm", { backBy: at(15, 17) }],
    ["leave tomorrow at 9, back by 5 pm", { leaveAt: at(16, 9), backBy: at(16, 17) }],
    ["back by 5 tomorrow", { leaveAt: at(16, 9), backBy: at(16, 17) }],
    ["back by five, leaving at 2", { leaveAt: at(15, 14), backBy: at(15, 17) }],
    ["home by 5:30 pm, two hours, some gravel", { minutes: 120, taste: "mixed", backBy: at(15, 17, 30) }],
    ["home before it gets dark, three hours", { minutes: 180, backBy: "dark" }],
    ["add gas", { stop: gas }],
    ["shorter", { length: "shorter" }],
    ["make it a bit longer", { length: "longer" }],
    ["an hour longer, more gravel", { length: "longer", taste: "dirt" }],
    ["that's too long, less gravel", { length: "shorter", gravel: "less" }],
    ["too much dirt", { gravel: "less" }],
    ["shorter, two hours", { minutes: 120 }],
    ["twistier and add coffee", { taste: "curvy", stop: coffee }],
    ["stop for a view", { stop: view }],
    ["skip the coffee, two hours", { minutes: 120 }],
    ["take me somewhere nice", {}],
    ["", {}],
  ])("%s", (words, understood) => {
    expect(rideSaid(words, now)).toEqual(understood);
  });

  it("never carries a place or a road", () => {
    expect(Object.keys(rideSaid("take River Road to Hawk Mountain, lunch in Kempton, two hours", now)).sort()).toEqual(["minutes", "stop"]);
  });
});
