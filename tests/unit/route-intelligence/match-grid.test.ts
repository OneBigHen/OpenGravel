import { describe, expect, it } from "vitest";

import { matchRecord } from "@/application/route-intelligence/match";
import { indexRoute } from "@/domain/geometry/line-index";
import { pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/** Repeatable numbers between 0 and 1. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

/** The answer without a grid: every piece of the route, every time. */
function nearestByHand(point: Coordinate, line: readonly Coordinate[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 1; index < line.length; index += 1) {
    best = Math.min(best, pointToSegmentDistanceMeters(point, line[index - 1]!, line[index]!));
  }
  return best;
}

function wander(next: () => number, count: number, step: number): Coordinate[] {
  const line: Coordinate[] = [{ lon: -75.8 + next() * 0.01, lat: 40.7 + next() * 0.01 }];
  while (line.length < count) {
    const last = line.at(-1)!;
    line.push({ lon: last.lon + (next() - 0.5) * step, lat: last.lat + (next() - 0.5) * step });
  }
  return line;
}

describe("the route grid", () => {
  it.each([["short pieces", 0.0008], ["pieces longer than a square", 0.02]])("answers as if every piece was measured: %s", (_, step) => {
    const next = numbers(step * 10_000);
    let near = 0;
    for (let round = 0; round < 12; round += 1) {
      const line = wander(next, 60, step);
      const index = indexRoute(line);
      for (let probe = 0; probe < 250; probe += 1) {
        // Around the line itself, where the answer is a close call.
        const at = Math.floor(next() * (line.length - 1));
        const along = next();
        const from = line[at]!;
        const to = line[at + 1]!;
        const point = {
          lon: from.lon + (to.lon - from.lon) * along + (next() - 0.5) * 0.0012,
          lat: from.lat + (to.lat - from.lat) * along + (next() - 0.5) * 0.0012,
        };
        const exact = nearestByHand(point, line);
        for (const meters of [20, 30, 40]) {
          expect(index.passesWithin(point, meters), `${exact} m from the route, asked about ${meters} m`).toBe(exact <= meters);
          if (exact <= meters) near += 1;
        }
      }
    }
    expect(near).toBeGreaterThan(1_000);
  });

  it("finds straight north-south and east-west roads on a square's own edge", () => {
    for (const line of [
      [{ lon: -75.8, lat: 40.7 }, { lon: -75.8, lat: 40.75 }],
      [{ lon: -75.8, lat: 40.7 }, { lon: -75.75, lat: 40.7 }],
      [{ lon: -75.75, lat: 40.75 }, { lon: -75.8, lat: 40.7 }],
    ]) {
      expect(matchRecord(indexRoute(line), { type: "line", coordinates: [...line].reverse() }).strength).toBe("traverses");
    }
  });

  it("calls a road crossed at a junction touched, not ridden", () => {
    const route = indexRoute([{ lon: -75.8, lat: 40.7 }, { lon: -75.8, lat: 40.75 }]);
    const crossing = [{ lon: -75.81, lat: 40.7203 }, { lon: -75.79, lat: 40.7203 }];
    expect(matchRecord(route, { type: "line", coordinates: crossing }).strength).toBe("touches");
  });
});
