import { beforeEach, describe, expect, it } from "vitest";

import { LAST_PLACE_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { LOCAL_DATA_STORAGE_KEYS } from "@/infrastructure/storage/clear-all-local-data";
import { readLastPlace, rememberLastPlace } from "@/ui/stores/last-place";

const DAY = 24 * 3_600_000;

describe("where this phone last knew its rider to be", () => {
  beforeEach(() => window.localStorage.clear());

  it("is kept to about half a mile, and goes with the rest of the rider's data", () => {
    rememberLastPlace({ lat: 40.31234, lon: -75.12876 }, "fix");
    expect(readLastPlace()).toEqual({ lat: 40.31, lon: -75.13 });
    expect(LOCAL_DATA_STORAGE_KEYS).toContain(LAST_PLACE_STORAGE_KEY);
  });

  it("a ride planned from somewhere else does not move the rider there", () => {
    rememberLastPlace({ lat: 44, lon: -115 }, "start", 0);
    expect(readLastPlace(DAY)).toEqual({ lat: 44, lon: -115 });
    rememberLastPlace({ lat: 40.31, lon: -75.13 }, "fix", DAY);
    rememberLastPlace({ lat: 44, lon: -115 }, "start", 2 * DAY);
    expect(readLastPlace(2 * DAY)).toEqual({ lat: 40.31, lon: -75.13 });
  });

  it("is nobody's place after two months, or when it cannot be read", () => {
    rememberLastPlace({ lat: 40.31, lon: -75.13 }, "fix", 0);
    expect(readLastPlace(61 * DAY)).toBeNull();
    window.localStorage.setItem(LAST_PLACE_STORAGE_KEY, "{oops");
    expect(readLastPlace()).toBeNull();
    window.localStorage.setItem(LAST_PLACE_STORAGE_KEY, JSON.stringify({ lat: 400, lon: 1, at: Date.now() }));
    expect(readLastPlace()).toBeNull();
  });
});
