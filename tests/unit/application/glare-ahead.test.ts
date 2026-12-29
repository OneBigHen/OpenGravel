import { describe, expect, it, vi } from "vitest";

import { solarPositionAt } from "@/application/map/solar-position";
import { createGlareVoice, createGlareVoiceCache, spokenGlare } from "@/application/ride-session/glare-ahead";
import type { Coordinate } from "@/domain/ride/types";

const START: Coordinate = { lat: 40.6, lon: -76 };
// Monday 14 December 2026, 3:45 pm in Pennsylvania: the sun is low in the southwest.
const LOW_SUN = Date.parse("2026-12-14T20:45:00Z");
const MIDNIGHT = Date.parse("2026-12-15T05:00:00Z");
const SPEED = 20; // m/s, 45 mph

/** `km` from `from` on `bearing`, a point every 100 m. */
function leg(from: Coordinate, bearing: number, km: number): Coordinate[] {
  const rad = (bearing * Math.PI) / 180;
  return Array.from({ length: km * 10 + 1 }, (_, step) => {
    const d = step / 10;
    return { lat: from.lat + (d / 111.2) * Math.cos(rad), lon: from.lon + (d / (111.2 * Math.cos((from.lat * Math.PI) / 180))) * Math.sin(rad) };
  });
}

const sun = solarPositionAt(START, LOW_SUN)!;

function speaker() {
  const spoken: string[] = [];
  const speakText = vi.fn(async (text: string) => { spoken.push(text); return true; });
  return { spoken, speech: { speakText } };
}

describe("spoken low sun on the ride", () => {
  it("is set up with a low sun in the southwest", () => {
    expect(sun.altitude).toBeGreaterThan(3);
    expect(sun.altitude).toBeLessThan(15);
    expect(sun.azimuth).toBeGreaterThan(200);
    expect(sun.azimuth).toBeLessThan(250);
  });

  it("warns about a minute before the road turns into the sun, once", async () => {
    // 10 km with the sun behind, then 10 km straight into it.
    const away = leg(START, (sun.azimuth + 180) % 360, 10);
    const line = [...away, ...leg(away.at(-1)!, sun.azimuth, 10).slice(1)];
    const total = 20_000;
    let clock = LOW_SUN;
    const voice = createGlareVoice(line, total / SPEED, () => clock, () => true);
    const { spoken, speech } = speaker();

    // Five kilometres before the turn: too early to say anything.
    clock = LOW_SUN + (5_000 / SPEED) * 1000;
    expect(await voice(5_000 / total, speech)).toBe(false);
    // 1.5 km before (75 s at 45 mph): the warning.
    clock = LOW_SUN + (8_500 / SPEED) * 1000;
    expect(await voice(8_500 / total, speech)).toBe(true);
    expect(spoken).toEqual([expect.stringMatching(/^Low sun in your eyes in about a minute, for \d+ minutes\.$/)]);
    // Closer still: already said.
    clock = LOW_SUN + (9_200 / SPEED) * 1000;
    expect(await voice(9_200 / total, speech)).toBe(false);
    expect(spoken).toHaveLength(1);
  });

  it("says it at once when the ride starts with the sun ahead, and says nothing at night", async () => {
    const line = leg(START, sun.azimuth, 12);
    const { spoken, speech } = speaker();
    expect(await createGlareVoice(line, 12_000 / SPEED, () => LOW_SUN, () => true)(0, speech)).toBe(true);
    expect(spoken[0]).toMatch(/^Low sun in your eyes for the next \d+ minutes\.$/);
    const night = speaker();
    expect(await createGlareVoice(line, 12_000 / SPEED, () => MIDNIGHT, () => true)(0, night.speech)).toBe(false);
    expect(night.spoken).toEqual([]);
  });

  it("says a long stretch once while the rider rides through it", async () => {
    const line = leg(START, sun.azimuth, 12);
    const total = 12_000;
    let clock = LOW_SUN;
    const voice = createGlareVoice(line, total / SPEED, () => clock, () => true);
    const { spoken, speech } = speaker();
    for (let meters = 0; meters <= 6_000; meters += 350) {
      clock = LOW_SUN + (meters / SPEED) * 1000;
      await voice(meters / total, speech);
    }
    expect(spoken).toHaveLength(1);
  });

  it("lets the surface line speak when the low-sun sentence was dropped", async () => {
    const line = leg(START, sun.azimuth, 12);
    const dropped = { speakText: vi.fn(async () => false) };
    expect(await createGlareVoice(line, 600, () => LOW_SUN, () => true)(0, dropped)).toBe(false);
  });

  it("keeps what it said across an engine restart on the same route", async () => {
    const line = leg(START, sun.azimuth, 12);
    const cache = createGlareVoiceCache(() => LOW_SUN);
    const { spoken, speech } = speaker();
    await cache("ride-1", line, 600, () => true)(0, speech);
    await cache("ride-1", line, 600, () => true)(0.01, speech);
    expect(spoken).toHaveLength(1);
  });

  it("says nothing under cloud, and speaks once the sky opens", async () => {
    const line = leg(START, sun.azimuth, 12);
    let clear = false;
    const voice = createGlareVoice(line, 12_000 / SPEED, () => LOW_SUN, () => clear);
    const { spoken, speech } = speaker();
    expect(await voice(0, speech)).toBe(false);
    expect(spoken).toEqual([]);
    clear = true;
    expect(await voice(0.01, speech)).toBe(true);
  });

  it("words the minutes the way a rider hears them", () => {
    expect(spokenGlare(70, 250)).toBe("Low sun in your eyes in about a minute, for 4 minutes.");
    expect(spokenGlare(0, 50)).toBe("Low sun in your eyes for the next minute.");
    expect(spokenGlare(80, 70)).toBe("Low sun in your eyes in about a minute, for a minute.");
    expect(spokenGlare(70, 1800, true)).toBe("Low sun in your eyes in about a minute, for at least 30 minutes.");
    expect(spokenGlare(0, 1800, true)).toBe("Low sun in your eyes for at least 30 minutes.");
  });
});
