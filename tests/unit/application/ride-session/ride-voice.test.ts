import { describe, expect, it } from "vitest";

import { aloud, rideRequest } from "@/application/ride-session/ride-voice";

const kind = (words: string): string => rideRequest(words).kind;

describe("what a rider says to the ride", () => {
  it.each([
    ["Find gas", "gas station", "gas"],
    ["find me the nearest gas station", "gas station", "gas station"],
    ["Hey, where's the closest coffee?", "coffee shop", "coffee"],
    ["I need gas", "gas station", "gas"],
    ["how far to gas", "gas station", "gas"],
    ["Coffee", "coffee shop", "coffee"],
    ["Find food on the way, please", expect.any(String), "food"],
  ])("%s looks for a kind of place", (words, query, said) => {
    expect(rideRequest(words)).toEqual({ kind: "find", query, said, category: true });
  });

  it("looks for a place by name", () => {
    expect(rideRequest("Take me to Hawk Mountain")).toEqual({ kind: "find", query: "hawk mountain", said: "hawk mountain", category: false });
    expect(rideRequest("find a Wawa nearby")).toMatchObject({ kind: "find", query: "wawa" });
  });

  it.each([
    ["How far?", "how-far"], ["how much longer", "how-far"], ["When do we get there", "how-far"], ["ETA", "how-far"], ["how many miles left", "how-far"], ["how far is it", "how-far"],
    ["What's next?", "next-turn"], ["what's my next turn", "next-turn"], ["Next turn", "next-turn"], ["say that again", "next-turn"], ["find the turn", "next-turn"],
    ["Skip this stop", "skip"], ["skip the next stop", "skip"], ["Skip the coffee", "skip"], ["leave out the Wawa", "skip"], ["skip it", "skip-it"], ["Can you skip this", "skip-it"], ["skip", "skip-it"], ["Can you skip this stop please", "skip"], ["please skip the coffee", "skip"], ["could you please mute", "mute"], ["Yes please", "yes"], ["can you", "unknown"],
    ["Head home", "home"], ["take me home", "home"], ["Let's go home", "home"], ["find home", "home"],
    ["Mute", "mute"], ["be quiet", "mute"], ["turn off the voice", "mute"], ["Unmute.", "unmute"],
    ["Yes", "yes"], ["OK", "yes"], ["yeah, go there", "unknown"], ["Never mind", "no"], ["No.", "no"], ["next one", "another"],
  ])("%s is %s", (words, expected) => {
    expect(kind(words)).toBe(expected);
  });

  it("never takes the ride's own directions, or half a sentence, for a request", () => {
    for (const heard of [
      "", "In 800 feet, turn left onto Gravel Pike", "Turn right onto Home Road", "A road ahead is reported closed", "continue on Coffee Town Road",
      "keep left", "yes we went that way last week", "no turn on red", "the gas was expensive", "find it",
    ]) expect(kind(heard), heard).toBe("unknown");
  });
});

describe("answers as they are said", () => {
  it("spells the units out", () => {
    expect(aloud("4.2 mi ahead · ~+4 min")).toBe("4.2 miles ahead, about 4 more minutes");
    expect(aloud("1 mi · 1 h 1 min")).toBe("1 mile, 1 hour 1 minute");
    expect(aloud("5.1 mi · 2 h 11 min")).toBe("5.1 miles, 2 hours 11 minutes");
    expect(aloud("Turn left onto Gravel Pike in 400 ft")).toBe("Turn left onto Gravel Pike in 400 feet");
  });
});
