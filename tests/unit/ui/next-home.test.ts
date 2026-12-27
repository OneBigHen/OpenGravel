import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HOME_BOOT_SCRIPT } from "@/ui/next/boot-script";
import type { StopId } from "@/domain/ride/ids";
import type { StopPoint } from "@/domain/ride/types";
import { rideShape } from "@/ui/next/ride-shape";
import { leavingWith, roadEnds } from "@/ui/next/useRideAsk";

const SQUARE = [{ lon: 0, lat: 0 }, { lon: 1, lat: 0 }, { lon: 1, lat: 1 }, { lon: 0, lat: 1 }, { lon: 0, lat: 0 }];

describe("ride outline", () => {
  it("cuts the line where the surface changes, and joins the cuts", () => {
    const pieces = rideShape(SQUARE, [{ kind: "paved", from: 0, to: 0.5 }, { kind: "gravel", from: 0.5, to: 1 }]);
    expect(pieces.map((piece) => piece.kind)).toEqual(["paved", "gravel"]);
    expect(pieces[1]!.path.startsWith(pieces[0]!.path.split("L").at(-1)!.replace(/^/, "M"))).toBe(true);
  });
  it("draws a ride with no surface answer as unknown, never as paved", () => {
    expect(rideShape(SQUARE, undefined).map((piece) => piece.kind)).toEqual(["unknown"]);
  });
  it("draws nothing for a line that is not there yet", () => {
    expect(rideShape([], undefined)).toEqual([]);
  });
});

describe("taking a stop out", () => {
  const stops = ["Coffee", "Swamp Creek Road", "End of Swamp Creek Road", "Lunch"].map((label) => ({ id: label, label }) as unknown as StopPoint);
  it("takes a road out with both its ends, whichever end is removed", () => {
    for (const end of stops.slice(1, 3)) expect(leavingWith(stops, end.id)).toEqual([stops[1]!.id, stops[2]!.id]);
  });
  it("still knows a road's two ends once the ride goes the other way round", () => {
    const back = [...stops].reverse();
    for (const end of back.slice(1, 3)) expect(leavingWith(back, end.id)).toEqual([back[1]!.id, back[2]!.id]);
    expect([...roadEnds(back)]).toEqual([stops[2]!.id]);
  });
  it("takes any other stop out alone", () => {
    expect(leavingWith(stops, stops[0]!.id)).toEqual([stops[0]!.id]);
    // One road, one pin.
    expect([...roadEnds(stops)]).toEqual([stops[2]!.id]);
    expect(leavingWith(stops, "gone" as StopId)).toEqual(["gone"]);
  });
});

describe("the mark before the first paint", () => {
  beforeEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/"); });
  afterEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/"); });

  it("hides the riding home only where hikes will be drawn", () => {
    const boot = () => { delete document.documentElement.dataset["ogHikeBoot"]; new Function(HOME_BOOT_SCRIPT)(); return "ogHikeBoot" in document.documentElement.dataset; };
    expect(boot()).toBe(false);
    localStorage.setItem("og-activity-mode", "hike");
    expect(boot()).toBe(true);
    window.history.replaceState(null, "", "/explore/some-ride");
    expect(boot()).toBe(false);
  });
});
