import { describe, expect, it } from "vitest";

import { hazardWord } from "@/ui/place/ConditionsPill";

describe("the weather alert on a phone", () => {
  it("names the hazard in one word", () => {
    expect([
      "Flood Watch", "Severe Thunderstorm Warning", "Tornado Warning", "Winter Weather Advisory", "Ice Storm Warning", "Freezing Rain Advisory",
      "Freeze Warning", "Wind Chill Advisory", "High Wind Warning", "Dense Fog Advisory", "Red Flag Warning", "Special Weather Statement",
    ].map(hazardWord)).toEqual(["Flood", "Storms", "Tornado", "Snow", "Ice", "Ice", "Frost", "Cold", "Wind", "Fog", "Fire", "Alert"]);
  });
});
