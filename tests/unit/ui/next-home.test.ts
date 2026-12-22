import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UI_LAYOUT_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { UI_LAYOUT_BOOT_SCRIPT } from "@/ui/next/boot-script";
import { rideShape } from "@/ui/next/ride-shape";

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

describe("which home this device shows", () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); window.history.replaceState(null, "", "/"); });
  afterEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/"); });
  const load = () => import("@/ui/stores/ui-layout");

  it("is today's planner unless the rider asked", async () => {
    expect((await load()).getUiLayout()).toBe("classic");
    expect(localStorage.getItem(UI_LAYOUT_STORAGE_KEY)).toBeNull();
  });
  it("turns on from a link and stays on", async () => {
    window.history.replaceState(null, "", "/?ui=next");
    expect((await load()).getUiLayout()).toBe("next");
    vi.resetModules();
    window.history.replaceState(null, "", "/");
    expect((await load()).getUiLayout()).toBe("next");
  });
  it("turns off from a link or from Settings", async () => {
    localStorage.setItem(UI_LAYOUT_STORAGE_KEY, "next");
    const { getUiLayout, setUiLayout } = await load();
    expect(getUiLayout()).toBe("next");
    setUiLayout("classic");
    expect(getUiLayout()).toBe("classic");
    expect(localStorage.getItem(UI_LAYOUT_STORAGE_KEY)).toBeNull();
  });
  it("hides the old planner before first paint only on a device that chose the new home", async () => {
    const boot = () => { delete document.documentElement.dataset["ogNextBoot"]; new Function(UI_LAYOUT_BOOT_SCRIPT)(); return "ogNextBoot" in document.documentElement.dataset; };
    expect(boot()).toBe(false);
    localStorage.setItem(UI_LAYOUT_STORAGE_KEY, "next");
    expect(boot()).toBe(true);
    window.history.replaceState(null, "", "/?ui=classic");
    expect(boot()).toBe(false);
    // The Library's pages and a ride's own page change too; every other page looks the same in both.
    for (const [path, hidden] of [["/rides", true], ["/explore?lens=things", true], ["/explore/some-ride", true], ["/explore/hikes/a-trail", false], ["/rides/passport", false], ["/settings", false], ["/ride", false]] as const) {
      window.history.replaceState(null, "", path);
      expect([path, boot()]).toEqual([path, hidden]);
    }
    (await load()).clearUiLayoutBoot();
  });
});
