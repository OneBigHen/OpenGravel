import { describe, expect, it } from "vitest";

import { bendMarks, bendsToMark } from "@/application/map/bends-on-road";
import { smoothLine, turnOnRoad } from "@/application/map/turn-on-road";
import type { Bend } from "@/application/ride-session/curves-ahead";
import { haversine } from "@/domain/geometry/analysis";

const LAT = 40;
/** Metres east and north of a corner in Pennsylvania. */
const at = (east: number, north: number) => ({ lat: LAT + north / 111_195, lon: -75 + east / (111_195 * Math.cos((LAT * Math.PI) / 180)) });
const length = (line: readonly { lat: number; lon: number }[]): number => line.slice(1).reduce((sum, point, index) => sum + haversine(line[index]!, point), 0);
const bend = (startMeters: number, over: Partial<Bend> = {}): Bend => ({ startMeters, endMeters: startMeters + 60, direction: "right", turnDegrees: 90, radiusMeters: 40, severity: "tight", ...over });

describe("the next turn's arrow", () => {
  const corner = [at(0, -200), at(0, 0), at(200, 0)];

  it("runs through the junction and out along the ride's own road", () => {
    const arrow = turnOnRoad(corner, 1)!;
    expect(haversine(arrow[0]!, at(0, -38))).toBeLessThan(1);
    expect(haversine(arrow.at(-1)!, at(44, 0))).toBeLessThan(1);
  });

  it("ends before a second turn right behind the first", () => {
    const arrow = turnOnRoad([at(0, -200), at(0, 0), at(30, 0), at(30, 200)], 1, 2)!;
    expect(haversine(at(0, 0), arrow.at(-1)!)).toBeLessThan(30);
    expect(Math.abs(arrow.at(-1)!.lat - LAT)).toBeLessThan(1e-6);
  });

  it("invents no turn where the road goes on, or where it ends", () => {
    expect(turnOnRoad([at(0, -200), at(0, 0), at(10, 200)], 1)).toBeNull();
    expect(turnOnRoad([at(0, -200), at(0, 0), at(5, 0)], 1)).toBeNull();
  });

  it("rounds a corner without leaving the road or moving the ends", () => {
    const rounded = smoothLine(corner);
    expect(rounded.length).toBeGreaterThan(corner.length);
    expect(rounded[0]).toEqual(corner[0]);
    expect(rounded.at(-1)).toEqual(corner.at(-1));
    expect(Math.min(...rounded.map((point) => haversine(point, corner[1]!)))).toBeLessThan(7);
  });
});

describe("the stripes on the bends ahead", () => {
  it("marks bends ahead or being ridden, nearest first, and none behind or far off", () => {
    const bends = [bend(0), bend(100), bend(300), bend(5_000)];
    expect(bendsToMark(bends, 120).map(({ startMeters }) => startMeters)).toEqual([100, 300]);
  });

  it("cuts the stripe where the bend begins and ends, on its outside", () => {
    const line = [at(0, 0), at(0, 1_000)];
    const [right, left] = bendMarks(line, [bend(100), bend(400, { direction: "left", severity: "hairpin" })]);
    expect(right).toMatchObject({ outside: "left", hairpin: false });
    expect(left).toMatchObject({ outside: "right", hairpin: true });
    expect(haversine(right!.geometry[0]!, at(0, 100))).toBeLessThan(1);
    expect(length(right!.geometry)).toBeCloseTo(60, 0);
  });
});
