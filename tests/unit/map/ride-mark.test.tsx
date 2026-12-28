import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { chooseRideMark, readRideMark, RIDE_MARKS } from "@/application/map/ride-mark";
import { createPuckMarker } from "@/infrastructure/map/maplibre/puck-marker";
import { RideMarkPicker } from "@/ui/ride/RideMarkPicker";

beforeEach(() => chooseRideMark("dart"));

describe("what stands for the rider on the ride map", () => {
  it("has a picture on disk for every bike it offers", () => {
    for (const { image } of RIDE_MARKS) if (image !== null) expect(fs.existsSync(path.join("public", image))).toBe(true);
  });

  it("is picked in the menu and kept on the phone", () => {
    render(<RideMarkPicker />);
    fireEvent.click(screen.getByTestId("ride-mark-adv"));
    expect(screen.getByTestId("ride-mark-adv")).toHaveAttribute("aria-checked", "true");
    expect(readRideMark().id).toBe("adv");
    expect(window.localStorage.getItem("ogv.ride-mark.v1")).toBe("adv");
  });

  it("leans into a bend, and gives way to the arrow until its picture is here or when seen from the side", () => {
    chooseRideMark("sport");
    const parent = document.createElement("div");
    const marker = createPuckMarker(parent);
    const picture = parent.querySelector("img")!;
    const arrow = parent.querySelector("canvas")!;
    const at = { x: 10, y: 20, pitch: 60, strong: true };
    marker.place({ ...at, turn: 10 });
    expect(picture.style.display).toBe("none");
    Object.defineProperty(picture, "complete", { value: true });
    Object.defineProperty(picture, "naturalWidth", { value: 384 });
    marker.place({ ...at, turn: 10 });
    expect(arrow.style.display).toBe("none");
    expect(picture.style.transform).toBe("rotate(11.00deg)");
    marker.place({ ...at, turn: 350 });
    expect(picture.style.transform).toBe("rotate(-11.00deg)");
    marker.place({ ...at, turn: 120 });
    expect(picture.style.display).toBe("none");
    marker.place({ ...at, turn: 0, pitch: 0 });
    expect(picture.style.display).toBe("none");
    marker.remove();
  });
});
