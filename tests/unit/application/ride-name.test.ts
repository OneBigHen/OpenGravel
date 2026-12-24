import { describe, expect, it } from "vitest";

import { rideName, type RideNameInput } from "@/application/ride-metrics/ride-name";

const home = { lat: 40.18, lon: -75.1 };
const away = { lat: 40.364, lon: -74.951 };
const turns = [
  { text: "Turn left onto Jacksonville Road", type: "turn", distanceMeters: 4_000, durationSeconds: 300, roadName: "Jacksonville Road" },
  { text: "Turn right onto Souderton Road", type: "turn", distanceMeters: 16_000, durationSeconds: 900, roadName: "Souderton Road" },
];
const loop: RideNameInput = { trace: [home, away, home], riddenMeters: 20_000, instructions: turns, road: null, town: "Hatboro, PA", endTown: "Hatboro, PA" };

describe("rideName", () => {
  it("names a loop after the road it followed longest, as the home screen did", () => {
    expect(rideName(loop)).toBe("Souderton Rd loop");
  });

  it("does not name a road from a plan that was given up early", () => {
    expect(rideName({ ...loop, riddenMeters: 9_000 })).toBeNull();
    expect(rideName({ ...loop, riddenMeters: 9_000, road: "River Road" })).toBe("River Rd loop");
  });

  it("names a one-way ride by where it went, and only when both ends are known and differ", () => {
    const oneWay = { ...loop, trace: [home, away] };
    expect(rideName({ ...oneWay, endTown: "New Hope, PA" })).toBe("Hatboro to New Hope");
    expect(rideName({ ...oneWay, endTown: null })).toBeNull();
    expect(rideName(oneWay)).toBeNull();
  });

  it("uses what the rider picked: the ride's own name once ridden, the place once reached", () => {
    const finish = { label: "Peddler's Village, Lahaska, PA", coordinate: away };
    const oneWay = { ...loop, trace: [home, away], endTown: null };
    expect(rideName({ ...oneWay, planned: { title: null, finish } })).toBe("Hatboro to Peddler's Village");
    expect(rideName({ ...oneWay, planned: { title: null, finish: { ...finish, coordinate: { lat: 41, lon: -75 } } } })).toBeNull();
    expect(rideName({ ...loop, planned: { title: "Covered Bridges", finish: null } })).toBe("Covered Bridges");
    expect(rideName({ ...loop, riddenMeters: 9_000, planned: { title: "Covered Bridges", finish: null } })).toBeNull();
  });

  it("leaves a trip round the block to the town's name", () => {
    expect(rideName({ ...loop, riddenMeters: 1_200 })).toBeNull();
    expect(rideName({ ...loop, trace: [] })).toBeNull();
  });
});
