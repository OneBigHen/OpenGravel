import { describe, expect, it } from "vitest";

import {
  bendAhead,
  bendWords,
  bendsBetweenTurns,
  createCurveVoice,
  routeBends,
  spokenBend,
} from "@/application/ride-session/curves-ahead";
import type { Coordinate } from "@/domain/ride/types";

const ORIGIN = { lat: 40.6, lon: -75.9 };
const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

/** Metres east/north of the origin as a coordinate. */
function at(x: number, y: number): Coordinate {
  return { lon: ORIGIN.lon + x / M_PER_DEG_LON, lat: ORIGIN.lat + y / M_PER_DEG_LAT };
}

/**
 * North for `lead` m, then an arc of `radius` turning `turn` degrees
 * (positive = right), then straight on for `tail` m.
 */
function road(lead: number, radius: number, turn: number, tail: number): Coordinate[] {
  const points: Coordinate[] = [];
  for (let y = 0; y <= lead; y += 20) points.push(at(0, y));
  const side = Math.sign(turn);
  const cx = side * radius;
  const steps = Math.max(4, Math.ceil(Math.abs(turn) / 5));
  for (let i = 1; i <= steps; i += 1) {
    const a = ((turn * i) / steps) * (Math.PI / 180);
    points.push(at(cx - side * radius * Math.cos(a), lead + radius * Math.sin(Math.abs(a))));
  }
  const end = (turn * Math.PI) / 180;
  const last = { x: cx - side * radius * Math.cos(end), y: lead + radius * Math.sin(Math.abs(end)) };
  const heading = { x: Math.sin(end), y: Math.cos(end) };
  for (let d = 20; d <= tail; d += 20) points.push(at(last.x + heading.x * d, last.y + heading.y * d));
  return points;
}

describe("routeBends", () => {
  it("finds nothing on a straight road", () => {
    expect(routeBends(road(800, 1000, 0.1, 0))).toEqual([]);
  });

  it("calls a 180° bend on a 20 m radius a hairpin, on the right side", () => {
    const bends = routeBends(road(400, 20, 180, 300));
    expect(bends).toHaveLength(1);
    expect(bends[0]).toMatchObject({ direction: "right", severity: "hairpin" });
    expect(bends[0]!.startMeters).toBeGreaterThan(370);
    expect(bends[0]!.startMeters).toBeLessThan(420);
  });

  it("calls a 90° left on a 45 m radius tight, not a hairpin", () => {
    const bends = routeBends(road(300, 45, -90, 300));
    expect(bends).toHaveLength(1);
    expect(bends[0]).toMatchObject({ direction: "left", severity: "tight" });
    expect(bendWords(bends[0]!)).toBe("Tight left");
  });

  it("never calls a gentle 300 m sweeper", () => {
    expect(routeBends(road(300, 300, 70, 300))).toEqual([]);
  });

  it("drops a bend that is the turn instruction itself", () => {
    const bends = routeBends(road(300, 15, 90, 300));
    expect(bends).toHaveLength(1);
    expect(bendsBetweenTurns(bends, [310])).toEqual([]);
    expect(bendsBetweenTurns(bends, [900])).toHaveLength(1);
  });
});

describe("bendAhead and the voice", () => {
  const bends = routeBends(road(600, 20, 180, 300));

  it("shows a bend inside 500 m and not one further on or already behind", () => {
    const start = bends[0]!.startMeters;
    expect(bendAhead(bends, start - 350)?.inMeters).toBeCloseTo(350, 5);
    expect(bendAhead(bends, start - 900)).toBeNull();
    expect(bendAhead(bends, start + 10)).toBeNull();
  });

  it("speaks feet or metres, and 'now' when it is on top of the rider", () => {
    const bend = bends[0]!;
    expect(spokenBend({ bend, inMeters: 92 }, "imperial")).toBe("Hairpin right in 300 feet.");
    expect(spokenBend({ bend, inMeters: 92 }, "metric")).toBe("Hairpin right in 100 meters.");
    expect(spokenBend({ bend, inMeters: 20 }, "imperial")).toBe("Hairpin right now.");
  });

  it("speaks each bend once, inside 250 m", async () => {
    const line = road(600, 20, 180, 300);
    let length = 0;
    for (let i = 1; i < line.length; i += 1) {
      const a = line[i - 1]!, b = line[i]!;
      length += Math.hypot((b.lon - a.lon) * M_PER_DEG_LON, (b.lat - a.lat) * M_PER_DEG_LAT);
    }
    const said: string[] = [];
    const voice = createCurveVoice(line, [], () => "imperial");
    const speech = { speakText: (text: string) => { said.push(text); return Promise.resolve(true); } };
    await voice(100 / length, speech);
    expect(said).toEqual([]);
    await voice(450 / length, speech);
    await voice(470 / length, speech);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^Hairpin right in \d+ feet\.$/);
  });

  function lengthOf(line: Coordinate[]): number {
    let length = 0;
    for (let i = 1; i < line.length; i += 1) {
      const a = line[i - 1]!, b = line[i]!;
      length += Math.hypot((b.lon - a.lon) * M_PER_DEG_LON, (b.lat - a.lat) * M_PER_DEG_LAT);
    }
    return length;
  }

  it("lets a turn before the bend go first", async () => {
    const line = road(600, 20, 180, 300);
    const length = lengthOf(line);
    const said: string[] = [];
    const voice = createCurveVoice(line, [500], () => "imperial");
    const offered = await voice(450 / length, { speakText: (text: string) => { said.push(text); return Promise.resolve(true); } });
    expect(offered).toBe(false);
    expect(said).toEqual([]);
  });

  it("drops a sentence whose distance went stale while it waited, and offers it again", async () => {
    const line = road(600, 20, 180, 300);
    const length = lengthOf(line);
    let stillWanted: ((progress: number) => boolean) | undefined;
    const voice = createCurveVoice(line, [], () => "imperial");
    await voice(400 / length, { speakText: (_text: string, still?: (progress: number) => boolean) => { stillWanted = still; return Promise.resolve(false); } });
    expect(stillWanted?.(410 / length)).toBe(true);
    expect(stillWanted?.(500 / length)).toBe(false);
    const said: string[] = [];
    await voice(500 / length, { speakText: (text: string) => { said.push(text); return Promise.resolve(true); } });
    expect(said).toHaveLength(1);
  });
});
