/**
 * The strip's readings shrink to fit a narrow slot (End and Menu share the
 * strip). The width estimate must never be narrower than the real text in
 * Outfit 700 / the unit font, measured in Chromium at 28 px and 12 px:
 * "105" 1.792 em, "10:42" 2.7 em, "8.4" 1.47 em, "NE" 1.338 em,
 * "mph" 1.945 em, "km/h" 2.224 em (2.58 em inside the strip), "PM" 1.555 em, "AM" 1.667 em.
 */

import { describe, expect, it } from "vitest";

import { readingFit } from "@/ui/ride/reading-fit";

describe("readingFit", () => {
  it("is never narrower than the measured value", () => {
    expect(readingFit("105", "mph").valueEm).toBeGreaterThanOrEqual(1.792);
    expect(readingFit("10:42", "PM").valueEm).toBeGreaterThanOrEqual(2.7);
    expect(readingFit("8.4", "mi").valueEm).toBeGreaterThanOrEqual(1.47);
    expect(readingFit("NE", null).valueEm).toBeGreaterThanOrEqual(1.338);
  });

  it("is never narrower than the measured unit", () => {
    expect(readingFit("45", "mph").unitEm).toBeGreaterThanOrEqual(1.945);
    expect(readingFit("72", "km/h").unitEm).toBeGreaterThanOrEqual(2.58);
    expect(readingFit("3:07", "PM").unitEm).toBeGreaterThanOrEqual(1.555);
    expect(readingFit("9:15", "AM").unitEm).toBeGreaterThanOrEqual(1.667);
  });

  it("has no unit width without a unit, and a floor of one digit", () => {
    expect(readingFit("7", null)).toEqual({ valueEm: 0.64, unitEm: 0 });
    expect(readingFit("", null).valueEm).toBe(0.64);
  });
});
