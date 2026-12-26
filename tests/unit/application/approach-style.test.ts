import { describe, expect, it } from "vitest";

import { approachStyleFor, requestApproach } from "@/application/ride-session/approach-request";
import {
  APPROACH_STYLE_TTL_MS,
  approachProfile,
  approachRequest,
  approachStylesFor,
  homeWayFor,
  pickedApproachStyle,
  rememberApproachStyle,
  rememberHomeWay,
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
    rememberApproachStyle("ridge", "twisty", { storage, now: 1_000 });
    expect(pickedApproachStyle("ridge", { storage, now: 2_000 })).toBe("twisty");
    expect(pickedApproachStyle("creek", { storage, now: 2_000 })).toBeNull();
    expect(pickedApproachStyle("ridge", { storage, now: 1_000 + APPROACH_STYLE_TTL_MS + 1 })).toBeNull();
  });

  it("carries the pick on the ride's note to the ride screen, and keeps it when asked again", () => {
    const storage = memory();
    requestApproach("ride-1", { storage, now: 1_000, style: "twisty" });
    expect(approachStyleFor("ride-1", { storage, now: 2_000 })).toBe("twisty");
    requestApproach("ride-1", { storage, now: 3_000, autoStart: false });
    expect(approachStyleFor("ride-1", { storage, now: 4_000 })).toBe("twisty");
    expect(approachStyleFor("ride-2", { storage, now: 4_000 })).toBeNull();
  });

  it("keeps the way home and where home is, moved from the page's id to the ride's (#533)", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) };
    const way = { style: "twisty" as const, home: { lon: -75.1, lat: 40.2 } };
    rememberHomeWay("ridge", way, { storage, now: 0 });
    expect(homeWayFor("ridge", { storage, now: 1_000 })).toEqual(way);
    rememberHomeWay("ride_1", homeWayFor("ridge", { storage, now: 1_000 }), { storage, now: 1_000 });
    expect(homeWayFor("ride_1", { storage, now: 2_000 })).toEqual(way);
    expect(homeWayFor("ridge", { storage, now: 2_000 })).toBeNull();
    expect(homeWayFor("ride_1", { storage, now: 17 * 60 * 60_000 })).toBeNull();
    store.set("opengravel.ride.home-way", JSON.stringify({ key: "ride_1", style: "teleport", home: { lon: 0, lat: 0 }, at: 1_000 }));
    expect(homeWayFor("ride_1", { storage, now: 2_000 })).toBeNull();
  });
});
