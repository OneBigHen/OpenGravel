import { afterEach, describe, expect, it, vi } from "vitest";

import { plainWords } from "@/application/planner/plain-words";
import { rideSaid } from "@/application/planner/say-ride";
import { nativeWords } from "@/infrastructure/native/native-words";

const NOTHING = { minutes: 0, roads: "notSaid", stops: [], place: "", backBy: "", noTolls: false };
const shell = (plugins: Record<string, unknown>) => ({ Capacitor: { isNativePlatform: () => true, Plugins: plugins } });
const NOW = new Date(2026, 11, 27, 12, 0).getTime();

describe("plainWords (#534)", () => {
  it("says what the model made of it in words the rules read", () => {
    const said = "Got the afternoon free, starving, want to lean it over out by Hawk Mountain before the turnpike fills";
    const words = plainWords({ minutes: 180, roads: "twisty", stops: ["food", "food"], place: "Hawk Mountain", backBy: "17:00", noTolls: true }, said)!;
    const heard = rideSaid(words, NOW);
    expect(heard).toMatchObject({ minutes: 180, taste: "curvy", to: "Hawk Mountain", noTolls: true, backBy: new Date(2026, 11, 27, 17, 0).toISOString() });
    expect(heard.stops?.map((stop) => stop.label)).toEqual(["food"]);
  });

  it("every road, stop and dark is a word the rules know", () => {
    const heard = (over: object) => rideSaid(plainWords({ ...NOTHING, ...over }, "x")!, NOW);
    expect(heard({ roads: "someGravel" })).toEqual({ taste: "mixed" });
    expect(heard({ roads: "mostlyDirt" })).toEqual({ taste: "dirt" });
    expect(heard({ backBy: "dark" })).toEqual({ backBy: "dark" });
    for (const stop of ["coffee", "gas", "food", "overlook"]) expect(heard({ stops: [stop] }).stops?.map((each) => each.label)).toEqual([stop]);
  });

  it("never takes a place, a road or a position the rider did not say", () => {
    const said = "somewhere quiet with my dad";
    expect(plainWords({ ...NOTHING, place: "Jim Thorpe" }, said)).toBeNull();
    expect(plainWords({ ...NOTHING, place: "40.7,-75.8" }, said)).toBeNull();
    expect(plainWords({ ...NOTHING, place: "me" }, "some quiet time")).toBeNull();
    expect(plainWords({ ...NOTHING, noTolls: true }, said)).toBeNull();
    expect(plainWords({ ...NOTHING, coordinates: [-75, 40], road: "Hex Highway", roads: "Hex Highway", stops: ["Bob's Diner"], minutes: 9_000, backBy: "soon" }, said)).toBeNull();
    for (const answer of [null, "2 hours", [], NOTHING]) expect(plainWords(answer, said)).toBeNull();
  });
});

describe("nativeWords", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("is absent in a browser and in an app build without the plugin", () => {
    expect(nativeWords({})).toBeUndefined();
    expect(nativeWords(shell({}))).toBeUndefined();
  });

  it("passes the words over and brings plain ones back", async () => {
    const read = vi.fn(async () => ({ ...NOTHING, minutes: 60 }));
    expect(await nativeWords(shell({ OpenGravelWords: { read } }))!.read("a quick spin")).toBe("60 minutes");
    expect(read).toHaveBeenCalledWith({ text: "a quick spin" });
  });

  it("a phone without the model, or one that takes too long, reads nothing", async () => {
    const failing = nativeWords(shell({ OpenGravelWords: { read: async () => { throw new Error("unavailable"); } } }))!;
    expect(await failing.read("a quick spin")).toBeNull();
    vi.useFakeTimers();
    const slow = nativeWords(shell({ OpenGravelWords: { read: () => new Promise(() => undefined) } }))!.read("a quick spin");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await slow).toBeNull();
  });
});
