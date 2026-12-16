import { describe, expect, it } from "vitest";

import { darknessWords, skyDarkness, townName, type TownLight } from "@/application/sky/sky-glow";

const HERE = { lat: 41, lon: -77 };
/** A place `km` east of here (about 84 km to a degree of longitude at 41°N). */
const east = (km: number) => HERE.lon + km / 84;

describe("how dark the sky is, from the towns around it", () => {
  it("is natural sky with no towns, and town glow inside a city", () => {
    expect(skyDarkness(HERE, [])).toMatchObject({ sqm: 22, words: "Truly dark sky", glowFrom: null });
    const city: TownLight = ["Bigtown city", HERE.lat, HERE.lon, 500_000, 8];
    expect(skyDarkness(HERE, [city]).words).toBe("Bright town glow");
  });

  it("brightens with people and fades with distance, by Walker's law", () => {
    const near = skyDarkness(HERE, [["Reading city", HERE.lat, east(30), 400_000, 4]]);
    const far = skyDarkness(HERE, [["Reading city", HERE.lat, east(60), 400_000, 4]]);
    // Twice as far is 2^2.5 ≈ 5.7 times less glow.
    expect(far.sqm).toBeGreaterThan(near.sqm);
    expect(near.glowFrom).toEqual({ name: "Reading", bearing: 90 });
  });

  it("names the glow only when one way holds much of it", () => {
    const ring: TownLight[] = [0, 90, 180, 270].map((bearing, index) => [`Town ${index}`, HERE.lat + Math.cos(bearing * Math.PI / 180) * 0.3,
      HERE.lon + Math.sin(bearing * Math.PI / 180) * 0.4, 20_000, 2]);
    expect(skyDarkness(HERE, ring).glowFrom).toBeNull();
  });

  it("says it in a rider's words", () => {
    expect([21.8, 21.2, 20.5, 19.8, 18].map(darknessWords)).toEqual(["Truly dark sky", "Dark sky", "Fairly dark sky", "Some town glow", "Bright town glow"]);
    expect(["Philadelphia County (outside towns)", "Lancaster city", "Lower Merion township", "Jim Thorpe borough"].map(townName))
      .toEqual(["Philadelphia", "Lancaster", "Lower Merion", "Jim Thorpe"]);
  });
});
