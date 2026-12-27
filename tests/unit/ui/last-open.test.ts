import { afterEach, describe, expect, it } from "vitest";

import { LAST_OPEN_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { createRideDocument } from "@/domain/ride/create";
import type { RideDocument } from "@/domain/ride/types";
import { LOCAL_DATA_STORAGE_KEYS } from "@/infrastructure/storage/clear-all-local-data";
import { awayFor, isPlainRide, markOpen } from "@/ui/stores/last-open";

afterEach(() => { window.localStorage.clear(); });

describe("how long the home was off the screen", () => {
  it("counts from the last time, and a phone that never said brings its ride back", () => {
    expect(awayFor(9_000)).toBe(0);
    markOpen(5_000);
    expect(awayFor(9_000)).toBe(4_000);
    // The phone's clock was set back.
    expect(awayFor(1_000)).toBe(0);
    window.localStorage.setItem(LAST_OPEN_STORAGE_KEY, "oops");
    expect(awayFor(9_000)).toBe(0);
  });

  it("goes with the rest of this phone's data", () => {
    expect(LOCAL_DATA_STORAGE_KEYS).toContain(LAST_OPEN_STORAGE_KEY);
  });

  it("never lets go of a ride the rider put work into", () => {
    const plain = createRideDocument();
    const at = { lon: -75, lat: 40 };
    const point = { id: "p", kind: "stop", coordinate: at, provenance: { type: "map" } };
    const kept = [
      { title: "Lunch Run" },
      { intent: { ...plain.intent, stops: [point] } },
      { intent: { ...plain.intent, shaping: [point] } },
      { intent: { ...plain.intent, sketch: {} } },
      { intent: { ...plain.intent, breadcrumb: {} } },
      { intent: { ...plain.intent, departure: { kind: "future", at: "2026-12-30T09:00:00Z" } } },
    ].map((change) => ({ ...plain, ...change }) as unknown as RideDocument);
    expect(isPlainRide(plain)).toBe(true);
    expect(kept.map(isPlainRide)).toEqual(kept.map(() => false));
  });
});
