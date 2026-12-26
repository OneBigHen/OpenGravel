import { describe, expect, it } from "vitest";

import { checkedModelWords, hearRide } from "@/application/planner/on-device-ride-reader";
import { nativeRideReader } from "@/infrastructure/native/on-device-ride-reader";

const NOW = new Date(2026, 5, 6, 8, 0).getTime();
const at = (hours: number, day = 6): string => new Date(2026, 5, day, hours, 0).toISOString();

describe("the phone's own model behind the ride question (#534)", () => {
  it("keeps only fields inside the question's own limits", () => {
    expect(checkedModelWords({ minutes: 150, taste: "dirt", leaveAt: at(9), backBy: at(14), stops: ["coffee", "rm -rf", 3] }, NOW, null)).toEqual({
      minutes: 180, taste: "dirt", leaveAt: at(9), homeBy: { at: at(14), stopMinutes: 0, reserveMinutes: 10 }, stops: ["coffee"],
    });
    expect(checkedModelWords({ minutes: 9_999, taste: "highway", leaveAt: at(7), backBy: "soon" }, NOW, null)).toEqual({});
    expect(checkedModelWords({ leaveAt: at(9, 30) }, NOW, null)).toEqual({});
    expect(checkedModelWords("not an object", NOW, null)).toEqual({});
  });

  it("reads the native plugin's clock times, working out the day itself", () => {
    expect(checkedModelWords({ leaveClock: "07:30", leaveTomorrow: true, backClock: "13:00" }, NOW, null)).toEqual({
      leaveAt: new Date(2026, 5, 7, 7, 30).toISOString(), homeBy: { at: new Date(2026, 5, 7, 13, 0).toISOString(), stopMinutes: 0, reserveMinutes: 10 },
    });
    expect(checkedModelWords({ leaveClock: "", backClock: "25:00", roads: "unsaid" }, NOW, null)).toEqual({});
  });

  it("lets the rules win and the model only fill gaps", async () => {
    const reader = { read: async () => ({ minutes: 60, taste: "dirt", leaveNow: true }) };
    const heard = await hearRide("three hours of twisty roads", NOW, null, reader);
    expect(heard).toMatchObject({ minutes: 180, taste: "curvy", leaveAt: null, by: "phone" });
  });

  it("does not ask the model when the rules placed everything, and gives up on a slow one", async () => {
    let asked = false;
    const full = await hearRide("3 hours twisty leave now", NOW, null, { read: async () => { asked = true; return {}; } });
    expect(asked).toBe(false);
    expect(full.by).toBe("rules");
    const slow = await hearRide("3 hours", NOW, null, { read: () => new Promise(() => undefined) }, 20);
    expect(slow).toMatchObject({ minutes: 180, by: "rules" });
    const broken = await hearRide("3 hours", NOW, null, { read: async () => { throw new Error("no model"); } });
    expect(broken).toMatchObject({ minutes: 180, by: "rules" });
  });

  it("finds no model on the web, or in an app without the plugin", () => {
    expect(nativeRideReader({})).toBeNull();
    expect(nativeRideReader({ Capacitor: { isNativePlatform: () => true, Plugins: {} } })).toBeNull();
    expect(nativeRideReader({ Capacitor: { isNativePlatform: () => false, Plugins: { OpenGravelRideReader: { isAvailable: async () => ({ available: true }), readRide: async () => ({}) } } } })).toBeNull();
  });

  it("asks the plugin only when it says a model is there", async () => {
    let reads = 0;
    const reader = nativeRideReader({ Capacitor: { isNativePlatform: () => true, Plugins: { OpenGravelRideReader: {
      isAvailable: async () => ({ available: false }), readRide: async () => { reads += 1; return { minutes: 60 }; },
    } } } });
    expect(await reader?.read("x", { now: at(8), sunset: null }, new AbortController().signal)).toBeNull();
    expect(reads).toBe(0);
  });
});
