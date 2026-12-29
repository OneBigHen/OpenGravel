import { describe, expect, it } from "vitest";

import { isLaneApproaches, lanesForTurn, laneWords } from "@/application/water/lanes";
import { fordList, lanesOn, loadLanes } from "@/server/water/fords";

const at = (lanes: string, atMeters = 1_000) => [{ atMeters, lanes }];
const words = (lanes: string, glyph: string) => { const told = lanesForTurn(at(lanes), 1_005, 500, glyph); return told === null ? null : laneWords(told); };

describe("the lane to be in at a turn", () => {
  it("lights the lanes that go the ride's way", () => {
    expect(lanesForTurn(at("left|through|right;through"), 1_005, 500, "right")).toEqual([
      { arrow: "left", use: false }, { arrow: "straight", use: false }, { arrow: "right", use: true },
    ]);
    expect([words("left|left|through|through", "left"), words("left|through|right", "straight"), words("left|through|through|right", "right")])
      .toEqual(["Use the left two lanes", "Use the middle lane", "Use the right lane"]);
    expect([words("left|through|through|right", "straight"), words("left|through|left|through|right", "left")]).toEqual(["Use lanes 2 to 3 of 4", "Use lanes 1 and 3 of 5"]);
  });

  it("takes a slight-left lane for a left only where no lane says left", () => {
    expect([words("slight_left|through", "left"), words("slight_left|left|through", "left")]).toEqual(["Use the left lane", "Use the middle lane"]);
  });

  it("says nothing when the marks do not help, or are for another junction", () => {
    expect([words("through|through", "left"), words("left|left", "left"), words("left|through", "roundabout"), words("left|through", "keep-left")]).toEqual([null, null, null, null]);
    expect([lanesForTurn(at("left|through"), 1_200, 500, "left"), lanesForTurn(at("left|through"), 900, 500, "left"), lanesForTurn([], 1_000, 500, "left")]).toEqual([null, null, null]);
  });

  it("reads the marks nearest the turn", () => {
    expect(lanesForTurn([...at("left|through|through", 940), ...at("left|left|through", 995)], 1_000, 500, "left")!.filter(({ use }) => use)).toHaveLength(2);
  });

  it("leaves out the marks of the junction just ridden through", () => {
    expect([lanesForTurn(at("left|through"), 1_030, 990, "left"), lanesForTurn(at("left|through"), 1_030, 1_004, "left")]).toEqual([[{ arrow: "left", use: true }, { arrow: "straight", use: false }], null]);
  });

  it("knows an answer from anything else", () => {
    expect([isLaneApproaches(at("left|through")), isLaneApproaches([{ atMeters: "1", lanes: "" }]), isLaneApproaches(null)]).toEqual([true, false, false]);
  });
});

describe("the lanes along a line", () => {
  const east = [-77.5, -77.499, -77.498].map((lon) => ({ lat: 41.5, lon }));
  const list = (...runs: number[]) => ({ ends: fordList(Int32Array.from(runs.flatMap(() => [4_150_000, -7_749_900])), Uint8Array.from(runs)), lanesOf: (nth: number) => `left|through:${nth}` });

  it("counts only the marks for the way the ride goes", () => {
    // Four cars at one spot: east, west, north, and nearly east.
    expect(lanesOn(east, list(45, 135, 0, 50)).map(({ lanes }) => lanes)).toEqual(["left|through:0", "left|through:3"]);
    expect(lanesOn([...east].reverse(), list(45, 135))).toHaveLength(1);
  });

  it("leaves out the cross street's own marks where the ride turns onto it", () => {
    // North to the junction, then east: the marks are for traffic already going east there.
    const turning = [{ lat: 41.499, lon: -77.499 }, { lat: 41.5, lon: -77.499 }, { lat: 41.5, lon: -77.498 }];
    expect(lanesOn(turning, list(45))).toEqual([]);
    expect(lanesOn(turning, list(0))).toHaveLength(1);
  });

  it("counts them each time a loop comes by", () => {
    const again = [...east, { lat: 41.501, lon: -77.498 }, { lat: 41.501, lon: -77.5 }, ...east];
    expect(lanesOn(again, list(45))).toHaveLength(2);
  });

  it("carries the riding area's list", async () => {
    const all = await loadLanes();
    const many = all.ends.places.length / 2;
    expect(many).toBeGreaterThan(50_000);
    expect(all.ends.runs).toHaveLength(many);
    expect(Math.max(...Array.from({ length: 2_000 }, (_, nth) => all.lanesOf(nth).split("|").length))).toBeGreaterThan(2);
    expect(all.lanesOf(many - 1)).toContain("|");
  });
});
