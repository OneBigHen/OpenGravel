import { afterEach, describe, expect, it, vi } from "vitest";

import { keepName, keptName } from "@/ui/next/kept-name";

describe("the name a ride goes on having", () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

  it("is given back to that ride's line only", () => {
    keepName("geom_a", "Main St loop");
    expect(keptName("geom_a")).toBe("Main St loop");
    expect(keptName("geom_b")).toBeNull();
    keepName("geom_b", "Morgantown Rd loop");
    expect(keptName("geom_a")).toBeNull();
  });

  it("is simply not there when the phone keeps nothing, or something else", () => {
    localStorage.setItem("og-ride-name", "{not json");
    expect(keptName("geom_a")).toBeNull();
    localStorage.setItem("og-ride-name", JSON.stringify({ name: "Main St loop" }));
    expect(keptName("geom_a")).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => keepName("geom_a", "Main St loop")).not.toThrow();
  });
});
