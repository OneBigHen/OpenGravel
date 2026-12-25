import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UI_LAYOUT_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { UI_LAYOUT_BOOT_SCRIPT } from "@/ui/next/boot-script";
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

describe("which home this device shows", () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); window.history.replaceState(null, "", "/"); });
  afterEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/"); });
  const load = () => import("@/ui/stores/ui-layout");

  it("is the redesign unless the rider kept the old look", async () => {
    expect((await load()).getUiLayout()).toBe("next");
    expect(localStorage.getItem(UI_LAYOUT_STORAGE_KEY)).toBeNull();
  });
  it("goes back to the old look from a link and stays there", async () => {
    window.history.replaceState(null, "", "/?ui=classic");
    expect((await load()).getUiLayout()).toBe("classic");
    vi.resetModules();
    window.history.replaceState(null, "", "/");
    expect((await load()).getUiLayout()).toBe("classic");
  });
  it("follows a link once: a later choice in Settings stands, and so does one made in another tab", async () => {
    window.history.replaceState(null, "", "/?ui=next");
    const { getUiLayout, setUiLayout, useUiLayout } = await load();
    const { result } = renderHook(() => useUiLayout());
    expect(getUiLayout()).toBe("next");
    act(() => setUiLayout("classic"));
    expect(result.current).toBe("classic");
    localStorage.setItem(UI_LAYOUT_STORAGE_KEY, "next");
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    expect(result.current).toBe("next");
    window.history.replaceState(null, "", "/rides?ui=classic");
    expect(getUiLayout()).toBe("classic");
  });
  it("remembers either choice from Settings", async () => {
    const { getUiLayout, setUiLayout } = await load();
    setUiLayout("classic");
    expect(getUiLayout()).toBe("classic");
    expect(localStorage.getItem(UI_LAYOUT_STORAGE_KEY)).toBe("classic");
    setUiLayout("next");
    expect(localStorage.getItem(UI_LAYOUT_STORAGE_KEY)).toBe("next");
  });
  it("hides the new look before first paint only where the old one, or hikes, will be drawn", () => {
    const boot = () => { delete document.documentElement.dataset["ogClassicBoot"]; new Function(UI_LAYOUT_BOOT_SCRIPT)(); return "ogClassicBoot" in document.documentElement.dataset; };
    expect(boot()).toBe(false);
    localStorage.setItem("og-activity-mode", "hike");
    expect(boot()).toBe(true);
    window.history.replaceState(null, "", "/explore/some-ride");
    expect(boot()).toBe(false);
    localStorage.setItem(UI_LAYOUT_STORAGE_KEY, "classic");
    expect(boot()).toBe(true);
    window.history.replaceState(null, "", "/ride");
    expect(boot()).toBe(false);
    window.history.replaceState(null, "", "/explore?ui=next");
    expect(boot()).toBe(false);
  });
});
