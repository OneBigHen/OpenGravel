import { describe, expect, it } from "vitest";

import { hazardWord } from "@/ui/place/ConditionsPill";

describe("the weather alert on a phone", () => {
  it("names the hazard and how sure it is: a flood watch is not a flood", () => {
    expect([
      "Flood Watch", "Severe Thunderstorm Warning", "Tornado Warning", "Winter Weather Advisory", "Ice Storm Warning", "Freezing Rain Advisory",
      "Freeze Warning", "Wind Chill Advisory", "High Wind Warning", "Dense Fog Advisory", "Red Flag Warning", "Special Weather Statement",
    ].map(hazardWord)).toEqual(["Flood watch", "Storm warning", "Tornado warning", "Snow advisory", "Ice warning", "Ice advisory", "Freeze warning", "Cold advisory", "Wind warning", "Fog advisory", "Fire warning", "Alert"]);
  });
});
