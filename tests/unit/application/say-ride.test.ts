import { describe, expect, it } from "vitest";

import { isStopKind, rideSaid } from "@/application/planner/say-ride";

// Friday, 2026-05-15, 10:00 on the phone's own clock.
const now = new Date(2026, 4, 15, 10, 0).getTime();
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 4, day, hour, minute).toISOString();
const coffee = { label: "coffee", words: "coffee", icon: "coffee" } as const;
const gas = { label: "gas", words: "gas", icon: "gas" } as const;
const food = { label: "food", words: "food", icon: "food" } as const;
const view = { label: "overlook", words: "overlooks", icon: "view" } as const;

describe("a ride said in the rider's own words (#534)", () => {
  it.each<[string, ReturnType<typeof rideSaid>]>([
    ["Two hours, some gravel, stop for coffee around halfway, back by five.", { minutes: 120, taste: "mixed", stops: [{ ...coffee, halfway: true }], backBy: at(15, 17) }],
    ["two hours of twisties, coffee halfway, home before dark, avoid the turnpike", { minutes: 120, taste: "curvy", stops: [{ ...coffee, halfway: true }], backBy: "dark", noTolls: true }],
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
    ["saturday at 8 am, twisty, lunch", { leaveAt: at(16, 8), taste: "curvy", stops: [food] }],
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
    ["add gas", { stops: [gas] }],
    ["shorter", { length: "shorter" }],
    ["make it a bit longer", { length: "longer" }],
    ["an hour longer, more gravel", { length: "longer", taste: "dirt" }],
    ["that's too long, less gravel", { length: "shorter", gravel: "less" }],
    ["two hours, more gravel", { minutes: 120, taste: "dirt" }],
    ["two hours, less gravel", { minutes: 120, gravel: "less" }],
    ["one hour more", { length: "longer" }],
    ["too much dirt", { gravel: "less" }],
    ["shorter, two hours", { minutes: 120 }],
    ["twistier and add coffee", { taste: "curvy", stops: [coffee] }],
    ["stop for a view", { stops: [view] }],
    ["skip the coffee, two hours", { minutes: 120, drop: "coffee" }],
    ["skip that stop", { drop: "stop" }],
    ["no more stops", { drop: "all" }],
    ["take me to Hawk Mountain, the curvy way, lunch in Kempton", { to: "Hawk Mountain", taste: "curvy", stops: [{ ...food, words: "food in Kempton", near: "Kempton" }] }],
    ["go to jim thorpe and stop for gas then coffee", { to: "Jim Thorpe", stops: [gas, coffee] }],
    ["ride to Coffee Run tomorrow at 9", { to: "Coffee Run", leaveAt: at(16, 9) }],
    ["head up to the Water Gap avoiding tolls", { to: "Water Gap", noTolls: true }],
    ["go to five points for lunch", { to: "Five Points", stops: [food] }],
    ["to Hawk Mountain then Kutztown", { to: "Kutztown", via: ["Hawk Mountain"] }],
    ["take me to New Hope and absolutely no tolls", { to: "New Hope", noTolls: true }],
    ["take me to New Hope, then to 123 Main Street", { to: "123 Main Street", via: ["New Hope"] }],
    ["to get gas", { stops: [expect.objectContaining({ words: "gas" })] }],
    ["take me to Hawk Mountain, then Jim Thorpe, then Lehighton", { to: "Lehighton", via: ["Hawk Mountain", "Jim Thorpe"] }],
    ["Take me to Hawk Mountain, Jim Thorpe and Lehighton, back by five", { to: "Lehighton", via: ["Hawk Mountain", "Jim Thorpe"], backBy: at(15, 17) }],
    ["go to Kempton and then head over to Hawk Mountain, some gravel", { to: "Hawk Mountain", via: ["Kempton"], taste: "mixed" }],
    ["take me to Hawk Mountain, then lunch in Kempton, then on to Jim Thorpe", { to: "Jim Thorpe", via: ["Hawk Mountain"], stops: [{ ...food, words: "food in Kempton", near: "Kempton" }] }],
    ["ride to Jim Thorpe via Hawk Mountain and Kempton, no tolls", { to: "Jim Thorpe", via: ["Hawk Mountain", "Kempton"], noTolls: true }],
    ["ride to Jim Thorpe via Hawk Mountain, then Lehighton", { to: "Lehighton", via: ["Hawk Mountain", "Jim Thorpe"] }],
    ["take me to Hawk Mountain, then to South Bend", { to: "South Bend", via: ["Hawk Mountain"] }],
    ["take me to Hawk Mountain then back home", { to: "Home", via: ["Hawk Mountain"] }],
    ["take me to Hawk Mountain, then home by 5", { to: "Hawk Mountain", backBy: at(15, 17) }],
    ["take me to Hawk Mountain via River Road", { to: "Hawk Mountain" }],
    ["take me to Hawk Mountain via Route 309", { to: "Hawk Mountain" }],
    ["take me to Hawk Mountain, nice and easy", { to: "Hawk Mountain" }],
    ["take me to Hawk Mountain and make it twisty", { to: "Hawk Mountain", taste: "curvy" }],
    ["take me to Hawk Mountain and back", { to: "Hawk Mountain" }],
    ["take me to Hawk Mountain, two and a half hours", { to: "Hawk Mountain", minutes: 120 }],
    ["go to somewhere nice", {}],
    ["take me to the Holiday Diner on sunday", { to: "Holiday Diner", leaveAt: at(17, 9) }],
    ["going to be out two hours", { minutes: 120 }],
    ["two hours, lunch at noon", { minutes: 120, stops: [food] }],
    ["coffee at 10, two hours", { minutes: 120, stops: [coffee] }],
    ["halfway coffee, gas near Lehighton", { stops: [{ ...coffee, halfway: true }, { ...gas, words: "gas in Lehighton", near: "Lehighton" }] }],
    ["back to back curves", { taste: "curvy" }],
    ["no tolls", { noTolls: true }],
    ["take me somewhere nice", {}],
    ["", {}],
  ])("%s", (words, understood) => {
    expect(rideSaid(words, now)).toEqual(understood);
  });

  it("a place is only words for the search, never a spot on the map", () => {
    expect(rideSaid("take River Road to Hawk Mountain, lunch in Kempton, two hours", now)).toEqual({ minutes: 120, stops: [{ ...food, words: "food in Kempton", near: "Kempton" }] });
    expect(JSON.stringify(rideSaid("take me to 40.6, -75.9 for lunch at 41.1", now))).not.toMatch(/lat|lon|coordinate/);
  });

  it("knows a stop's kind by its name", () => {
    expect(isStopKind("coffee", "Strange Brew Cafe")).toBe(true);
    expect(isStopKind("lunch", "Deer Lake Diner")).toBe(true);
    expect(isStopKind("gas", "Hawk Mountain")).toBe(false);
    expect(isStopKind("stop", "Hawk Mountain")).toBe(false);
  });
});

describe("where to, said the way riders say it", () => {
  it.each<[string, ReturnType<typeof rideSaid>]>([
    ["take the long way to Lehighton", { to: "Lehighton", longWay: true }],
    ["fastest way to Allentown", { to: "Allentown" }],
    ["gravel to Bowmanstown, back by 4", { taste: "mixed", to: "Bowmanstown", backBy: at(15, 16) }],
    ["coffee stop then back roads to Kempton", { stops: [coffee], to: "Kempton" }],
    ["get me home the fun way", { to: "Home", longWay: true }],
    ["get me home by five", { backBy: at(15, 17) }],
    ["go through Palmerton to Lehighton", { to: "Lehighton", via: ["Palmerton"] }],
    ["through Palmerton to Lehighton, back by 5", { to: "Lehighton", via: ["Palmerton"], backBy: at(15, 17) }],
    // A road or a kind of road is not a place on the way.
    ["ride via back roads to Kempton", { to: "Kempton" }],
    ["via dirt roads to Kempton", { taste: "mixed", to: "Kempton" }],
    ["go through some twisties to Kempton", { taste: "curvy", to: "Kempton" }],
    // Things to do, and no place.
    ["find me some dirt to ride", { taste: "mixed" }],
    ["two hours of back roads to explore", { minutes: 120 }],
    ["show me a good way to go", {}],
  ])("%s", (words, understood) => {
    expect(rideSaid(words, now)).toEqual(understood);
  });
});

describe("a length said in miles", () => {
  it.each<[string, ReturnType<typeof rideSaid>]>([
    ["something like 60 miles", { minutes: 120 }],
    ["a hundred miles, twisty", { minutes: 180, taste: "curvy" }],
    ["2 hours, 20 miles of gravel", { minutes: 120, taste: "mixed" }],
    ["20 miles of gravel", { taste: "mixed" }],
    ["anything within 50 miles", {}],
  ])("%s", (words, understood) => {
    expect(rideSaid(words, now)).toEqual(understood);
  });
});

it("leaves in the morning when nine has just gone, and at night only when told", () => {
  const late = new Date(2026, 4, 15, 9, 5).getTime();
  expect(rideSaid("leave at 9 and be back by noon", late)).toEqual({ leaveAt: at(16, 9), backBy: at(16, 12) });
  expect(rideSaid("leave at 9 pm", late)).toEqual({ leaveAt: at(15, 21) });
  expect(rideSaid("leave at 6", late)).toEqual({ leaveAt: at(15, 18) });
});
