import { describe, expect, it } from "vitest";

import { dayFor, requestApproach } from "@/application/ride-session/approach-request";
import {
  APPROACH_STYLE_TTL_MS,
  approachProfile,
  approachRequest,
  approachStylesFor,
  APPROACH_STYLES,
  pickedDay,
  rememberDay,
  saveDayWith,
  savedDay,
} from "@/application/ride-session/approach-style";

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
}

const here = { lon: -75.5, lat: 40.6 };
const start = { lon: -76.4, lat: 40.8 };

describe("ways to a ride's start (#532)", () => {
  it("offers gravel only to a bike known to take it", () => {
    expect(approachStylesFor(null)).toEqual(["fastest", "twisty"]);
    expect(approachStylesFor({ category: "street", maintainedGravel: "allow", roughTracks: "avoid" })).toEqual(["fastest", "twisty"]);
    expect(approachStylesFor({ category: "adventure", maintainedGravel: "avoid", roughTracks: "avoid" })).toEqual(["fastest", "twisty"]);
    expect(approachStylesFor({ category: "adventure", maintainedGravel: "allow", roughTracks: "avoid" })).toEqual(["fastest", "twisty", "gravel"]);
  });

  it("asks the router's own profile for each way, from the rider to the start", () => {
    expect(approachProfile("fastest")).toBe("motorcycle_fastest");
    expect(approachProfile("twisty")).toBe("motorcycle_twisty");
    expect(approachProfile("gravel")).toBe("motorcycle_adventure");
    const request = approachRequest({ requestId: "r", origin: here, start, style: "gravel", bike: { category: "dual-sport", maintainedGravel: "allow", roughTracks: "avoid" } });
    expect(request).toMatchObject({ origin: here, destination: start, stops: [], shaping: [], profile: "motorcycle_adventure" });
    expect(request.options).toMatchObject({ surfacePreference: "dirt-preferred", includeAlternatives: false, vehicle: "motorcycle" });
  });

  it("remembers the pick for that ride's page only, and not for ever", () => {
    const storage = memory();
    rememberDay("ridge", { there: "twisty", back: "fastest" }, { storage, now: 1_000 });
    expect(pickedDay("ridge", APPROACH_STYLES, { storage, now: 2_000 })).toEqual({ there: "twisty", back: "fastest" });
    expect(pickedDay("creek", APPROACH_STYLES, { storage, now: 2_000 })).toBeNull();
    expect(pickedDay("ridge", APPROACH_STYLES, { storage, now: 1_000 + APPROACH_STYLE_TTL_MS + 1 })).toBeNull();
  });

  it("carries the pick on the ride's note to the ride screen, and keeps it when asked again", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 1_000, style: "twisty" });
    expect(dayFor("ride-1", { storage, now: 2_000 })).toEqual({ there: "twisty" });
    requestApproach("ride-1", { storage, now: 3_000, autoStart: false });
    expect(dayFor("ride-1", { storage, now: 4_000 })).toEqual({ there: "twisty" });
    expect(dayFor("ride-2", { storage, now: 4_000 })).toBeNull();
  });
});

describe("a saved ride keeps its day (#533)", () => {
  it("with the ways picked before or after saving, and only ways the bike may take", () => {
    window.localStorage.clear();
    rememberDay("ridge", { there: "twisty" });
    saveDayWith("ride-1", "ridge");
    expect(savedDay("ride-1", APPROACH_STYLES)).toEqual({ there: "twisty" });
    rememberDay("ridge", { there: "fastest", back: "gravel" });
    expect(savedDay("ride-1", APPROACH_STYLES)).toEqual({ there: "fastest", back: "gravel" });
    expect(savedDay("ride-1", ["fastest", "twisty"])).toEqual({ there: "fastest" });
    expect(savedDay("ride-2", APPROACH_STYLES)).toBeNull();
    window.localStorage.setItem("og-saved-days", "{broken");
    expect(savedDay("ride-1", APPROACH_STYLES)).toBeNull();
  });
});
