import { describe, expect, it } from "vitest";

import { atTurn, turnSize } from "@/ui/ride/turn-size";

describe("how big the turn card is", () => {
  it("is one line far from the turn and large within 500 m", () => {
    expect(turnSize(2_000, 10, "small")).toBe("small");
    expect(turnSize(501, 0, "small")).toBe("small");
    expect(turnSize(500, 0, "small")).toBe("large");
  });

  it("grows earlier at speed: 25 seconds out", () => {
    expect(turnSize(700, 30, "small")).toBe("large");
    expect(turnSize(800, 30, "small")).toBe("small");
  });

  it("does not flicker when the distance wobbles around the edge", () => {
    expect(turnSize(560, 0, "large")).toBe("large");
    expect(turnSize(660, 0, "large")).toBe("small");
  });

  it("stays large when nobody measured the distance", () => {
    expect(turnSize(Number.NaN, 20, "small")).toBe("large");
  });

  it("clears the shops only in the last stretch, a little sooner at speed, without flicker", () => {
    expect(atTurn(260, 10, false)).toBe(false);
    expect(atTurn(200, 10, false)).toBe(true);
    expect(atTurn(260, 30, false)).toBe(true);
    expect(atTurn(260, 10, true)).toBe(true);
    expect(atTurn(Number.NaN, 10, true)).toBe(false);
  });
});
