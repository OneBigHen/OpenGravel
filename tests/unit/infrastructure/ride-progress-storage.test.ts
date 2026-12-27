// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { LOCAL_DATA_STORAGE_KEYS } from "@/infrastructure/storage/clear-all-local-data";
import { createRideProgressStorage, RIDE_PROGRESS_STORAGE_KEY } from "@/infrastructure/storage/ride-progress-storage";

describe("where on its route the open ride was last seen", () => {
  beforeEach(() => window.localStorage.clear());

  it("is kept for that ride on that route only, and goes with the rider's other data", () => {
    const kept = createRideProgressStorage();
    expect(kept.read("sess_a", "route_1")).toBeNull();
    kept.write("sess_a", "route_1", 1_234.6);
    expect(createRideProgressStorage().read("sess_a", "route_1")).toBe(1_235);
    // The same loop started again is a new ride, and a new route starts from here.
    expect(kept.read("sess_b", "route_1")).toBeNull();
    expect(kept.read("sess_a", "route_2")).toBeNull();
    window.localStorage.setItem(RIDE_PROGRESS_STORAGE_KEY, "{not json");
    expect(kept.read("sess_a", "route_1")).toBeNull();
    expect(LOCAL_DATA_STORAGE_KEYS).toContain(RIDE_PROGRESS_STORAGE_KEY);
  });
});
