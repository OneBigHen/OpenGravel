import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  APPEARANCE_BOOT_SCRIPT,
  APPEARANCE_SUN_STORAGE_KEY,
  applyAppearance,
  forgetRiderPlace,
  isAppearanceMode,
  rememberRiderPlace,
  resolveTheme,
  riderSunTheme,
  sunTheme,
} from "@/ui/appearance/appearance";
import { useResolvedTheme } from "@/ui/appearance/use-appearance";

/** State College, PA (40.72, -77.89), on 2026-11-11, Eastern Standard Time (UTC-5). */
const STATE_COLLEGE = { lat: 40.72, lon: -77.89 };
const ONE_PM = Date.parse("2026-11-11T18:00:00.000Z");
const NINE_PM = Date.parse("2026-11-12T02:00:00.000Z");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  forgetRiderPlace();
  localStorage.clear();
  delete document.documentElement.dataset["theme"];
});

describe("appearance", () => {
  it("opens in the sun's own look long after the kept answer ran out, all year and across the country", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {} }));
    let asked = 0;
    let apart = 0;
    for (const place of [STATE_COLLEGE, { lat: 25.8, lon: -80.2 }, { lat: 47.6, lon: -122.3 }]) {
      for (let day = 0; day < 365; day += 9) {
        for (let hour = 0; hour < 24; hour += 0.7) {
          const now = Date.parse("2026-01-01T00:00:00Z") + (day * 24 + hour) * 3_600_000;
          const real = sunTheme(place, now);
          if (real === null) continue;
          localStorage.setItem(APPEARANCE_SUN_STORAGE_KEY, JSON.stringify({ ...place, theme: "day", until: now - 1 }));
          vi.spyOn(Date, "now").mockReturnValue(now);
          new Function(APPEARANCE_BOOT_SCRIPT)();
          vi.mocked(Date.now).mockRestore();
          asked += 1;
          if (document.documentElement.dataset["theme"] !== real.theme) apart += 1;
        }
      }
    }
    expect(asked).toBeGreaterThan(4_000);
    // Only the odd moment within a minute or two of sunrise or sunset may differ.
    expect(apart / asked).toBeLessThan(0.005);
  });

  it("Auto follows the phone until the rider's place is known; Day and Night are fixed", () => {
    expect(resolveTheme("auto", true)).toBe("day");
    expect(resolveTheme("auto", false)).toBe("night");
    expect(resolveTheme("day", false)).toBe("day");
    expect(resolveTheme("night", true)).toBe("night");
    expect(resolveTheme("day", true, "night")).toBe("day");
    expect(resolveTheme("night", false, "day")).toBe("night");
  });

  it("Auto is night at 9 PM and day at 1 PM at 40.72, -77.89, whatever the phone says", () => {
    const afternoon = sunTheme(STATE_COLLEGE, ONE_PM);
    const evening = sunTheme(STATE_COLLEGE, NINE_PM);
    expect(afternoon?.theme).toBe("day");
    expect(evening?.theme).toBe("night");
    for (const phoneLight of [true, false]) {
      expect(resolveTheme("auto", phoneLight, afternoon?.theme ?? null)).toBe("day");
      expect(resolveTheme("auto", phoneLight, evening?.theme ?? null)).toBe("night");
    }
    // The afternoon answer holds until sunset (about 4:55 PM EST), not past it.
    expect(afternoon?.untilMs).toBeGreaterThan(ONE_PM);
    expect(afternoon?.untilMs).toBeLessThanOrEqual(ONE_PM + 3_600_000);
  });

  it("remembers the rider's place only roughly and uses it for Auto", () => {
    expect(riderSunTheme(ONE_PM)).toBeNull();
    rememberRiderPlace({ lat: 40.7234, lon: -77.8912 });
    const stored = JSON.parse(localStorage.getItem(APPEARANCE_SUN_STORAGE_KEY) ?? "{}") as { lat: number; lon: number };
    expect(stored.lat).toBe(40.7);
    expect(stored.lon).toBe(-77.9);
    expect(riderSunTheme(ONE_PM)).toBe("day");
    expect(riderSunTheme(NINE_PM)).toBe("night");
  });

  it("puts the sun's theme on the page for Auto", () => {
    rememberRiderPlace(STATE_COLLEGE);
    const expected = riderSunTheme();
    expect(applyAppearance("auto")).toBe(expected);
    expect(document.documentElement.dataset["theme"]).toBe(expected);
  });

  it("the pre-paint script reads the sun's kept theme while it is current", () => {
    expect(APPEARANCE_BOOT_SCRIPT).toContain(APPEARANCE_SUN_STORAGE_KEY);
    localStorage.setItem(APPEARANCE_SUN_STORAGE_KEY, JSON.stringify({ lat: 40.7, lon: -77.9, theme: "night", until: Date.now() + 60_000 }));
    document.documentElement.dataset["theme"] = "day";
    new Function(APPEARANCE_BOOT_SCRIPT)();
    expect(document.documentElement.dataset["theme"]).toBe("night");
  });

  it("accepts only the three stored modes", () => {
    expect(isAppearanceMode("day")).toBe(true);
    expect(isAppearanceMode("light")).toBe(false);
    expect(isAppearanceMode(null)).toBe(false);
  });

  it("re-reads the theme when the phone's own setting changes", () => {
    // Screens that draw with the theme (a night map thumbnail) must hear the
    // live system change, not only a Day / Night choice made in Settings.
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("light"),
      addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
    }));
    document.documentElement.dataset["theme"] = "day";
    const { result } = renderHook(() => useResolvedTheme());
    expect(result.current).toBe("day");
    document.documentElement.dataset["theme"] = "night";
    act(() => { for (const listener of listeners) listener(); });
    expect(result.current).toBe("night");
  });
});
