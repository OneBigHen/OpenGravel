import { describe, expect, it } from "vitest";

import { AHEAD_KEEP_MS, aheadFacts, isAheadReport, isWetNow, pointsAhead, sunShows, type AheadReport, type SkySample } from "@/application/ride-ahead/sky";

const NOW = Date.UTC(2026, 6, 4, 18);
const MIN = 60_000;
const hour = (over: Readonly<Record<number, Partial<SkySample>>> = {}): readonly SkySample[] => Array.from({ length: 7 }, (_, nth) => ({ inSeconds: nth * 600, tempF: 71, rainMm: 0, snow: false, thunder: false, gustMph: 12, ...over[nth] }));
const report = (over: Partial<AheadReport> = {}): AheadReport => ({ askedAtMs: NOW, sky: hour(), road: null, warnings: [], ...over });
const texts = (said: AheadReport | null, over: Partial<Parameters<typeof aheadFacts>[1]> = {}) => aheadFacts(said, { nowMs: NOW, sunsetMs: null, endsMs: null, ...over }).map(({ text }) => text);

describe("the coming hour", () => {
  it("says when it stays dry, and only when every part of the hour was answered", () => {
    expect(texts(report())).toEqual(["71°F, no rain for an hour"]);
    expect(texts(report({ sky: hour({ 5: { rainMm: null } }) }))).toEqual(["71°F"]);
    expect(texts(report({ sky: null }))).toEqual([]);
    expect(texts(null)).toEqual([]);
  });

  it("counts rain down as the rider goes, and says when it ends", () => {
    const rain = report({ sky: hour({ 3: { rainMm: 0.6 }, 4: { rainMm: 1 } }) });
    expect(texts(rain)).toEqual(["Rain in 30 min", "71°F"]);
    expect(texts(rain, { nowMs: NOW + 15 * MIN })[0]).toBe("Rain in 15 min");
    expect(texts(report({ sky: hour({ 0: { rainMm: 0.6 }, 1: { rainMm: 0.6 } }) }))[0]).toBe("Rain, dry in 20 min");
    expect(texts(report({ sky: hour({ 0: { rainMm: 0.1, snow: true } }) }))[0]).toBe("Snow, dry in 10 min");
  });

  it("knows rain on the rider from rain to come, and an old or missing answer from both", () => {
    const now = report({ sky: hour({ 0: { rainMm: 0.6 } }) });
    expect(isWetNow(now, NOW)).toBe(true);
    expect(isWetNow(now, NOW + 12 * MIN)).toBe(false);
    expect(isWetNow(report({ sky: hour({ 2: { snow: true } }) }), NOW)).toBe(false);
    expect(isWetNow(now, NOW + AHEAD_KEEP_MS)).toBe(false);
    expect([isWetNow(null, NOW), isWetNow(report({ sky: null }), NOW)]).toEqual([false, false]);
  });

  it("knows the sun is out only from a forecast that says so", () => {
    const sky = (over: Partial<SkySample>) => report({ sky: hour({ 0: over }) });
    expect(sunShows(sky({ cloudPct: 20 }), NOW, NOW)).toBe(true);
    for (const over of [{ cloudPct: 100 }, { cloudPct: null }, {}, { cloudPct: 20, rainMm: 1 }]) expect(sunShows(sky(over), NOW, NOW)).toBe(false);
    expect(sunShows(null, NOW, NOW)).toBe(false);
    expect(sunShows(sky({ cloudPct: 20 }), NOW + AHEAD_KEEP_MS, NOW + AHEAD_KEEP_MS)).toBe(false);
  });

  it("leaves out what the rider switched off, and the next thing takes its place", () => {
    const busy = report({ sky: hour({ 2: { thunder: true, rainMm: 4, gustMph: 48 } }), warnings: [{ event: "Severe Thunderstorm Warning", inSeconds: 1200 }] });
    expect(texts(busy, { hidden: new Set(["weather"]) })).toEqual(["Severe Thunderstorm Warning in 20 min"]);
    expect(texts(busy, { hidden: new Set(["storms"]) })).toEqual(["Rain in 20 min", "Gusts to 48 mph"]);
    expect(texts(report(), { hidden: new Set(["weather"]) })).toEqual([]);
  });

  it("puts the worst first and never more than two", () => {
    const facts = aheadFacts(report({ sky: hour({ 2: { thunder: true, rainMm: 4, gustMph: 48 } }), warnings: [{ event: "Severe Thunderstorm Warning", inSeconds: 1200 }] }), { nowMs: NOW, sunsetMs: null, endsMs: null });
    expect(facts.map(({ text }) => text)).toEqual(["Severe Thunderstorm Warning in 20 min", "Gusts to 48 mph"]);
    expect(facts[0]).toMatchObject({ tone: "danger", say: "Severe Thunderstorm Warning on your way, in about 20 minutes." });
  });

  it("tells a road cold enough to freeze, and never that there is or is not ice", () => {
    const road = { inSeconds: 0, tempF: 32.2, dry: false, name: "I-68 @ US-219" };
    expect(texts(report({ road }))[0]).toBe("Road 32°F, could be icy");
    expect(texts(report({ road: { ...road, inSeconds: 1200 } }))[0]).toBe("Road 32°F in 20 min, could be icy");
    for (const quiet of [{ ...road, dry: true }, { ...road, tempF: 39 }]) expect(texts(report({ road: quiet }))[0]).toBe("71°F, no rain for an hour");
  });

  it("drops an answer about roads already ridden, and keeps what needs no signal", () => {
    const fall = Date.UTC(2026, 10, 10, 21, 30);
    expect(texts(report({ askedAtMs: NOW - AHEAD_KEEP_MS }))).toEqual([]);
    expect(texts(null, { nowMs: fall, sunsetMs: fall + 20 * MIN, endsMs: fall + 90 * MIN })).toEqual(["Deer hour", "Sunset in 20 min"]);
    expect(texts(null, { sunsetMs: NOW + 40 * MIN, endsMs: NOW + 20 * MIN })).toEqual([]);
  });

  it("names the next road work from two miles out, with or without a forecast", () => {
    const work = [{ fromMeters: 10_000, toMeters: 10_000 }, { fromMeters: 20_000, toMeters: 26_000 }];
    const at = (alongMeters: number | null, said: AheadReport | null = null) => texts(said, { work, alongMeters });
    expect(at(5_000)).toEqual([]);
    expect(at(null)).toEqual([]);
    expect(at(8_400)).toEqual(["Road work in 1 mi"]);
    expect(at(9_950)).toEqual(["Road work here"]);
    expect(at(10_200)).toEqual([]);
    expect(at(21_172)).toEqual(["Road work for 3 mi"]);
    expect(at(26_200)).toEqual([]);
    expect(at(8_400, report({ sky: hour({ 3: { rainMm: 1 } }) }))).toEqual(["Road work in 1 mi", "Rain in 30 min"]);
    // Each one is news of its own.
    const news = [8_400, 19_000].map((alongMeters) => aheadFacts(null, { nowMs: NOW, sunsetMs: null, endsMs: null, work, alongMeters })[0]!);
    expect(news.map(({ nth }) => nth)).toEqual([10_000, 20_000]);
    expect(news[0]!.say).toBe("Road work reported in a mile.");
  });

  it("names reported trouble on the road as trouble, before road work, and lets the rider hide both", () => {
    const spot = [{ fromMeters: 10_000, toMeters: 10_000 }];
    const context = { nowMs: NOW, sunsetMs: null, endsMs: null, work: spot, trouble: spot, alongMeters: 8_400 };
    expect(aheadFacts(null, context).map(({ text }) => text)).toEqual(["Road trouble in 1 mi", "Road work in 1 mi"]);
    expect(aheadFacts(null, context)[0]!.say).toBe("Road trouble reported in a mile.");
    expect(aheadFacts(null, { ...context, hidden: new Set(["hazards"] as const) })).toEqual([]);
  });

  it("names the water across the road from a mile out, a run of fords once, and never that it can be ridden", () => {
    const river = { name: "Pine Creek", level: "normal" as const, awayMeters: 5_000 };
    const water = { alongMeters: [10_000, 10_400, 10_900, 30_000], river, riversRead: true };
    const at = (alongMeters: number, over: object = {}) => aheadFacts(null, { nowMs: NOW, sunsetMs: null, endsMs: null, water: { ...water, ...over }, alongMeters })[0];
    expect(at(8_000)).toBeUndefined();
    expect(at(9_195)).toMatchObject({ text: "3 water crossings in 0.5 mi", tone: "warn", nth: 10_000 });
    // Inside the run it counts on, and is no news.
    expect(at(10_100)).toMatchObject({ text: "2 water crossings in 1000 ft", nth: 10_000 });
    expect(at(10_895)).toMatchObject({ text: "Water crossing here", nth: 10_000 });
    expect(at(10_950)).toBeUndefined();
    expect(at(29_195)).toMatchObject({ text: "Water crossing in 0.5 mi", nth: 30_000 });
    expect(at(29_195, { river: { ...river, level: "very-high" } })).toMatchObject({ text: "Water crossing in 0.5 mi, rivers are high", tone: "danger" });
    expect(at(29_195, { alongMeters: [] })).toBeUndefined();
  });

  it("names angled tracks and steel decks from half a mile, a street of tram rails once, and says when they are wet", () => {
    const water = { alongMeters: [], river: null, riversRead: false, grip: { rails: [10_000, 10_300, 10_600, 30_000], decks: [30_200] } };
    const at = (alongMeters: number, said: AheadReport | null = null) => aheadFacts(said, { nowMs: NOW, sunsetMs: null, endsMs: null, water, alongMeters })[0];
    expect(at(9_000)).toBeUndefined();
    expect(at(9_600)).toMatchObject({ kind: "rails", text: "Angled tracks in 0.2 mi", tone: "warn", nth: 10_000 });
    expect(at(10_200)).toMatchObject({ kind: "rails", nth: 10_000 });
    expect(at(10_700)).toBeUndefined();
    expect(at(29_990)).toMatchObject({ text: "Angled tracks here", say: "Railroad tracks cross at an angle here." });
    expect(at(30_050)).toMatchObject({ kind: "deck", nth: 30_200 });
    expect(at(29_990, report({ sky: hour({ 0: { rainMm: 1 } }) }))).toMatchObject({ text: "Angled tracks here, wet", say: "Railroad tracks cross at an angle here. It could be wet." });
    expect(at(29_990, report({ sky: hour({ 3: { rainMm: 1 } }) }))!.text).toBe("Angled tracks here");
    // Water across the road is worse.
    expect(aheadFacts(null, { nowMs: NOW, sunsetMs: null, endsMs: null, water: { ...water, alongMeters: [30_100] }, alongMeters: 29_990 }).map(({ kind }) => kind)).toEqual(["water", "rails"]);
  });

  it("names bends with repeated motorcycle crashes from half a mile, until the last of them is behind", () => {
    const bends = { fromYear: 2018, toYear: 2025, spots: [{ fromMeters: 10_000, toMeters: 10_200, crashes: 5, severe: 2 }] };
    const water = { alongMeters: [], river: null, riversRead: false, bends };
    const at = (alongMeters: number, said: AheadReport | null = null, hidden: ReadonlySet<string> = new Set()) => aheadFacts(said, { nowMs: NOW, sunsetMs: null, endsMs: null, water, alongMeters, hidden })[0];
    expect(at(9_000)).toBeUndefined();
    expect(at(9_600)).toMatchObject({ kind: "bends", text: "Crash bends in 0.2 mi", tone: "warn", nth: 10_000 });
    expect(at(9_600)!.say).toMatch(/^Take care on the bends in .+\. 5 motorcycle crashes were reported there\.$/);
    expect(at(10_100)!.text).toBe("Crash bends here");
    expect(at(9_600, report({ sky: hour({ 0: { rainMm: 1 } }) }))!.text).toBe("Crash bends in 0.2 mi, wet");
    expect(at(10_250)).toBeUndefined();
    expect(at(9_600, null, new Set(["hazards"]))).toBeUndefined();
  });

  it("refuses an answer in another shape", () => {
    expect(isAheadReport(report())).toBe(true);
    for (const bad of [null, {}, { ...report(), sky: [{ inSeconds: 0, tempF: "71" }] }, { ...report(), warnings: "none" }]) expect(isAheadReport(bad)).toBe(false);
  });
});

describe("where the rider will be", () => {
  const line = Array.from({ length: 101 }, (_, nth) => ({ lon: -77 + nth / 100, lat: 41 }));
  const along = line.map((_, nth) => nth * 1_000);
  it("goes along the ride at its own pace and stops at its end", () => {
    const points = pointsAhead({ here: line[10]!, line, along, alongMeters: 10_000, remainingSeconds: 9_000 });
    expect(points).toHaveLength(7);
    expect(points[0]).toEqual({ ...line[10], inSeconds: 0 });
    expect(points[3]!.lon).toBeCloseTo(line[28]!.lon, 6);
    expect(pointsAhead({ here: line[99]!, line, along, alongMeters: 99_000, remainingSeconds: 90 }).at(-1)!.lon).toBe(line[100]!.lon);
  });
  it("stays where the rider is without a line", () => {
    expect(new Set(pointsAhead({ here: line[0]!, line: [], along: [0], alongMeters: null, remainingSeconds: null }).map(({ lon }) => lon)).size).toBe(1);
  });
});
