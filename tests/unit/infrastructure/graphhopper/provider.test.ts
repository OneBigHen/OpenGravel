/**
 * GraphHopper provider transport — port of the legacy transport/cancellation
 * tests in `tests/unit/graphhopper.test.ts` (baseline `06785c00…`), plus the
 * VNext cancellation contract (06 §28, port doc): caller cancellation is never
 * converted into a provider error, and a 30 s engine timeout is.
 */

import { describe, expect, it, vi } from "vitest";

import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import type { Coordinate } from "@/domain/ride/types";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import { createGraphHopperProvider } from "@/infrastructure/routing/graphhopper/provider";
import { GraphHopperProviderError } from "@/infrastructure/routing/graphhopper/response-parser";

const HARRISBURG: Coordinate = { lon: -76.8867, lat: 40.2732 };
const LANCASTER: Coordinate = { lon: -76.3055, lat: 40.0379 };

const REQUEST: ProviderRouteRequest = {
  requestId: "req_live",
  origin: HARRISBURG,
  destination: LANCASTER,
  stops: [],
  shaping: [],
  profile: "motorcycle_twisty",
  avoidPolygons: [],
  options: {
    includeAlternatives: false,
    avoidHighways: false,
    tollPolicy: "allow-with-warning",
    vehicle: "motorcycle",
  },
};

const RESPONSE_FIXTURE = {
  info: { version: "11.0" },
  paths: [
    {
      distance: 61_128.978,
      time: 4_335_684,
      ascend: 420,
      descend: 390,
      points: {
        type: "LineString",
        coordinates: [
          [-76.8867, 40.2732],
          [-76.7, 40.15],
          [-76.5, 40.2],
          [-76.3055, 40.0379],
        ],
      },
      instructions: [
        { distance: 1_000, time: 80_000, sign: 0, text: "Continue" },
        { distance: 800, time: 60_000, sign: 2, text: "Turn right" },
      ],
    },
  ],
};

/** One recorded provider call: the URL and the parsed JSON body. */
interface RecordedCall {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: Record<string, unknown>;
}

/**
 * A `fetch`-shaped stub that records calls and answers with the queued
 * responses in order. Using the real `typeof fetch` signature (instead of a
 * mock with loose types) keeps the assertions typed.
 */
function stubFetch(responses: readonly (() => Response | Promise<Response>)[]): {
  calls: RecordedCall[];
  fetcher: typeof fetch;
} {
  const calls: RecordedCall[] = [];
  let index = 0;
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      init: init ?? {},
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (next === undefined) throw new Error("no stubbed response");
    return next();
  };
  return { calls, fetcher };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A stub that never answers until its signal aborts, like a hung engine. */
const pendingFetch: typeof fetch = (_input, init) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener(
      "abort",
      () => reject(init.signal?.reason ?? new DOMException("aborted", "AbortError")),
      { once: true },
    );
  });

describe("GraphHopper provider", () => {
  it("requests bounded round-trip candidates for planning-time discovery", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });
    const request: ProviderRouteRequest = {
      ...REQUEST,
      destination: HARRISBURG,
      // The fixture path is 72 min: inside the tolerance, so no correction.
      discovery: {
        targetMinutes: 75,
        toleranceMinutes: 15,
      },
    };

    const answer = await provider.candidates(request, new AbortController().signal);

    expect(calls).toHaveLength(3);
    expect(calls.map(({ body }) => body["algorithm"])).toEqual(Array(3).fill("round_trip"));
    expect(new Set(calls.map(({ body }) => body["round_trip.seed"])).size).toBe(3);
    expect(answer.candidates).toHaveLength(3);
  });

  it("asks the engine for the same loops when the same loop is requested again (QA-13)", async () => {
    const seedsFor = async (request: ProviderRouteRequest): Promise<unknown[]> => {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE), () => jsonResponse(RESPONSE_FIXTURE), () => jsonResponse(RESPONSE_FIXTURE)]);
      await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates(request, new AbortController().signal);
      return calls.map(({ body }) => body["round_trip.seed"]).sort();
    };
    const discovery = { targetMinutes: 75, toleranceMinutes: 15 };
    const base: ProviderRouteRequest = { ...REQUEST, destination: HARRISBURG, discovery };
    const first = await seedsFor({ ...base, requestId: "req_aaaa-1111" });
    const second = await seedsFor({ ...base, requestId: "req_bbbb-2222" });
    expect(second).toEqual(first);
    // A rider's explicit "Try another loop" is the one thing that moves the seeds.
    const another = await seedsFor({ ...base, requestId: "req_cccc-3333", discovery: { ...discovery, variation: 1 } });
    expect(another).not.toEqual(first);
    // A different start is a different loop.
    const elsewhere = await seedsFor({ ...base, origin: LANCASTER, destination: LANCASTER, requestId: "req_aaaa-1111" });
    expect(elsewhere).not.toEqual(first);
    // The balanced-curves search keeps its own seed family.
    const balanced = await seedsFor({ ...base, requestId: "req_aaaa-1111:balanced-curves" });
    expect(balanced).not.toEqual(first);
    expect(await seedsFor({ ...base, requestId: "req_zzzz:balanced-curves" })).toEqual(balanced);
  });

  it("asks one engine seed for a loop's first answer, the same seed the full set starts with", async () => {
    const fixtures = [() => jsonResponse(RESPONSE_FIXTURE), () => jsonResponse(RESPONSE_FIXTURE), () => jsonResponse(RESPONSE_FIXTURE)];
    const discovery = { targetMinutes: 75, toleranceMinutes: 15 };
    const full = stubFetch(fixtures);
    const first = stubFetch(fixtures);
    const request: ProviderRouteRequest = { ...REQUEST, destination: HARRISBURG, discovery };

    await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: full.fetcher })
      .candidates(request, new AbortController().signal);
    const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: first.fetcher })
      .candidates({ ...request, discovery: { ...discovery, seedCount: 1 } }, new AbortController().signal);

    expect(first.calls).toHaveLength(1);
    expect(answer.candidates).toHaveLength(1);
    expect(first.calls[0]?.body["round_trip.seed"]).toBe(full.calls[0]?.body["round_trip.seed"]);
  });

  it("never asks for fewer than one or more than three loop seeds", async () => {
    const discovery = { targetMinutes: 75, toleranceMinutes: 15 };
    for (const [seedCount, expected] of [[0, 1], [-4, 1], [9, 3], [Number.NaN, 3]] as const) {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE)]);
      await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher })
        .candidates({ ...REQUEST, destination: HARRISBURG, discovery: { ...discovery, seedCount } }, new AbortController().signal);
      expect(calls).toHaveLength(expected);
    }
  });

  it("asks every round-trip seed for the rider's heading", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });
    const request: ProviderRouteRequest = {
      ...REQUEST,
      destination: HARRISBURG,
      discovery: {
        targetMinutes: 75,
        toleranceMinutes: 15,
        headingDegrees: 270,
      },
    };

    await provider.candidates(request, new AbortController().signal);

    expect(calls.map(({ body }) => body["headings"])).toEqual(Array(3).fill([270]));
  });

  it("lets the engine choose when the rider asked for any way", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });
    const request: ProviderRouteRequest = {
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15 },
    };

    await provider.candidates(request, new AbortController().signal);

    expect(calls.every(({ body }) => body["headings"] === undefined)).toBe(true);
  });

  it("points a loop another way when its first leg runs off the map, and keeps the rider's own way", async () => {
    const offMap = () => jsonResponse({ message: "Could not find a valid point after 3 tries, for the point:39.79,-79.14" }, 400);
    const { calls, fetcher } = stubFetch([offMap, offMap, () => jsonResponse(RESPONSE_FIXTURE)]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const answer = await provider.candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, seedCount: 1 },
    }, new AbortController().signal);

    expect(answer.candidates).toHaveLength(1);
    expect(calls[0]?.body["headings"]).toBeUndefined();
    const headings = calls.slice(1, 3).map(({ body }) => (body["headings"] as number[] | undefined)?.[0]);
    expect(headings.every((heading) => typeof heading === "number")).toBe(true);
    expect(new Set(headings).size).toBe(2);
    expect(calls.slice(0, 3).every(({ body }) => body["round_trip.seed"] === calls[0]?.body["round_trip.seed"])).toBe(true);

    // A loop the rider pointed is never turned another way.
    const chosen = stubFetch([offMap, () => jsonResponse(RESPONSE_FIXTURE)]);
    await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: chosen.fetcher }).candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, seedCount: 1, headingDegrees: 180 },
    }, new AbortController().signal).catch(() => undefined);
    expect(chosen.calls.every(({ body }) => (body["headings"] as number[] | undefined)?.[0] === 180)).toBe(true);

    // A different refusal on the second heading stops the turning: it keeps its own handling.
    const other = () => jsonResponse({ message: "No path found due to maximum nodes exceeded 1000000" }, 400);
    const mixed = stubFetch([offMap, other, offMap, offMap, offMap, offMap, offMap, offMap]);
    await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: mixed.fetcher }).candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, seedCount: 1 },
    }, new AbortController().signal).catch(() => undefined);
    // The call after the different refusal is the existing recovery (no heading), not another turn.
    expect(mixed.calls[1]?.body["headings"]).toBeDefined();
    expect(mixed.calls[2]?.body["headings"]).toBeUndefined();
  });

  it("gives each loop seed its own prize heading, and turns a little either way first when one runs off the map", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, prize: { seedHeadings: [10, 130, 250], connectedRoadsOnly: true } },
    }, new AbortController().signal);
    expect(calls.map(({ body }) => (body["headings"] as number[])[0]!).sort((a, b) => a - b)).toEqual([10, 130, 250]);
    expect(new Set(calls.map(({ body }) => body["round_trip.seed"])).size).toBe(3);

    // Two seeds with prize headings and one the engine still chooses.
    const partial = stubFetch([
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: partial.fetcher }).candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, prize: { seedHeadings: [10, 130], connectedRoadsOnly: true } },
    }, new AbortController().signal);
    expect(partial.calls.filter(({ body }) => body["headings"] === undefined)).toHaveLength(1);

    const offMap = () => jsonResponse({ message: "Could not find a valid point after 3 tries, for the point:39.79,-79.14" }, 400);
    const turned = stubFetch([offMap, offMap, () => jsonResponse(RESPONSE_FIXTURE)]);
    const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: turned.fetcher }).candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, seedCount: 1, prize: { seedHeadings: [100], connectedRoadsOnly: true } },
    }, new AbortController().signal);
    expect(answer.candidates).toHaveLength(1);
    expect(turned.calls.map(({ body }) => (body["headings"] as number[])[0])).toEqual([100, 135, 65]);

    // A bearing that had to turn keeps its turn for the length corrections that follow.
    const long = () => jsonResponse({ ...RESPONSE_FIXTURE, paths: [{ ...RESPONSE_FIXTURE.paths[0]!, time: 200 * 60_000 }] });
    const kept = stubFetch([offMap, long, () => jsonResponse(RESPONSE_FIXTURE)]);
    await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: kept.fetcher }).candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15, seedCount: 1, prize: { seedHeadings: [100], connectedRoadsOnly: true } },
    }, new AbortController().signal);
    expect(kept.calls.map(({ body }) => (body["headings"] as number[])[0])).toEqual([100, 135, 135]);
    expect(kept.calls[2]!.body["round_trip.distance"]).toBeLessThan(kept.calls[1]!.body["round_trip.distance"] as number);
  });

  it("keeps successful loop seeds when one optional round-trip attempt has no path", async () => {
    const { fetcher } = stubFetch([
      () => jsonResponse(RESPONSE_FIXTURE),
      () => jsonResponse({ message: "Connection not found" }, 400),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const answer = await provider.candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15 },
    }, new AbortController().signal);

    expect(answer.candidates).toHaveLength(2);
  });

  it("corrects a loop's distance toward its ride time when the engine overshoots", async () => {
    // An engine whose loops run 1.8x the distance asked for, at 48 mph.
    const calls: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push(body);
      const askedMeters = Number(body["round_trip.distance"]);
      const meters = askedMeters * 1.8;
      const path = { ...RESPONSE_FIXTURE.paths[0], distance: meters, time: Math.round((meters / 21.4579) * 1000) };
      return jsonResponse({ ...RESPONSE_FIXTURE, paths: [path] });
    };
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const answer = await provider.candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 180, toleranceMinutes: 27 },
    }, new AbortController().signal);

    // Each of the three seeds asks once, misses by 144 min, and asks again.
    expect(calls).toHaveLength(6);
    const distances = calls.map((body) => Number(body["round_trip.distance"]));
    expect(Math.min(...distances)).toBeLessThan(Math.max(...distances) * 0.8);
    for (const candidate of answer.candidates) {
      expect(Math.abs(candidate.durationSeconds - 180 * 60)).toBeLessThanOrEqual(27 * 60);
    }
  });

  it("caps a loop search's size and asks a smaller loop again when the cap is hit", async () => {
    // An engine whose search runs away for any ask above 100 km.
    const calls: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push(body);
      if (Number(body["round_trip.distance"]) > 100_000) {
        return jsonResponse({ message: "No path found due to maximum nodes exceeded 480000" }, 400);
      }
      return jsonResponse(RESPONSE_FIXTURE);
    };
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const answer = await provider.candidates({
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 240, toleranceMinutes: 3000 },
    }, new AbortController().signal);

    expect(calls.every((body) => body["max_visited_nodes"] === 480_000)).toBe(true);
    // Each of the three seeds hit the cap once, then got a half-size ask.
    expect(answer.candidates).toHaveLength(3);
    expect(calls).toHaveLength(6);
    const first = Number(calls[0]?.["round_trip.distance"]);
    const retry = Number(calls.find((body) => Number(body["round_trip.distance"]) <= 100_000)?.["round_trip.distance"]);
    expect(retry / first).toBeCloseTo(0.5, 1);
  });

  it("does not cap an ordinary route", async () => {
    const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE)]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });
    await provider.candidates(REQUEST, new AbortController().signal);
    expect(calls[0]?.body["max_visited_nodes"]).toBeUndefined();
  });

  describe("loops that ride down a dead-end road and back", () => {
    // East of a fixed point by `east` metres, north by `north` metres.
    const at = (east: number, north = 0): [number, number] => [
      -77 + east / (111_195 * Math.cos((40 * Math.PI) / 180)),
      40 + north / 111_195,
    ];
    // Ride 1 km east, 600 m down a side road to its end, back, then north.
    const RETRACING = {
      ...RESPONSE_FIXTURE,
      paths: [{
        ...RESPONSE_FIXTURE.paths[0],
        points: { type: "LineString", coordinates: [at(-1000), at(0), at(600), at(0), at(0, 1000)] },
      }],
    };
    const loop: ProviderRouteRequest = {
      ...REQUEST,
      destination: HARRISBURG,
      discovery: { targetMinutes: 75, toleranceMinutes: 15 },
    };
    it("asks again with another seed and keeps the answer that does not retrace", async () => {
      // The first answer for each of the three seeds retraces; the next ones do not.
      let asked = 0;
      const seeds: number[] = [];
      const fetcher: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        seeds.push(Number(body["round_trip.seed"]));
        asked += 1;
        return jsonResponse(asked <= 3 ? RETRACING : RESPONSE_FIXTURE);
      };
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

      const answer = await provider.candidates(loop, new AbortController().signal);

      expect(asked).toBe(6);
      expect(new Set(seeds).size).toBe(6);
      expect(answer.candidates).toHaveLength(3);
      for (const candidate of answer.candidates) {
        expect(candidate.geometry).toHaveLength(RESPONSE_FIXTURE.paths[0]!.points.coordinates.length);
        expect(countDeadEndSpurs(candidate.geometry)).toBe(0);
      }
    });

    it("stops after two fresh seeds and hands back the first answer when every seed retraces", async () => {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RETRACING)]);
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

      const answer = await provider.candidates(loop, new AbortController().signal);

      // Three seeds, each asked once and then re-seeded twice.
      expect(calls).toHaveLength(9);
      expect(answer.candidates).toHaveLength(3);
      expect(answer.candidates[0]!.geometry).toHaveLength(5);
      expect(countDeadEndSpurs(answer.candidates[0]!.geometry)).toBe(1);
    });

    it("re-asks a loop's dead end only when the loop fits the ride time", async () => {
      // An engine whose every loop rides a dead end and takes 200 minutes,
      // whatever distance is asked: the corrections cannot fit a 75-minute loop.
      const long = { ...RETRACING, paths: [{ ...RETRACING.paths[0]!, time: 200 * 60_000 }] };
      const prize = { seedHeadings: [10, 130, 250], connectedRoadsOnly: true };
      const plain = stubFetch([() => jsonResponse(long)]);
      await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: plain.fetcher }).candidates(loop, new AbortController().signal);
      // Three seeds, each corrected until its length stops changing. No fresh
      // seed is asked for a loop that does not fit.
      expect(plain.calls).toHaveLength(9);
      const prized = stubFetch([() => jsonResponse(long)]);
      const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: prized.fetcher })
        .candidates({ ...loop, discovery: { ...loop.discovery!, prize } }, new AbortController().signal);
      expect(prized.calls).toHaveLength(9);
      expect(answer.candidates).toHaveLength(3);
      // One that fits is still re-asked for its dead end.
      const fitting = stubFetch([() => jsonResponse(RETRACING)]);
      await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: fitting.fetcher })
        .candidates({ ...loop, discovery: { ...loop.discovery!, prize } }, new AbortController().signal);
      expect(fitting.calls).toHaveLength(9);
    });

    describe("cutting the dead end off a good loop", () => {
      // A 20 km square ride with a 600 m stub off its first side. 74 of its 75 minutes are the ride.
      const SQUARE = [at(0), at(0, 5000), at(5000, 5000), at(5000), at(100)];
      const STUBBED = [at(0), at(0, 2500), at(-600, 2500), at(0, 2500), at(0, 5000), at(5000, 5000), at(5000), at(100)];
      const answerWith = (coordinates: readonly [number, number][], minutes = 75) => ({
        ...RESPONSE_FIXTURE,
        paths: [{ ...RESPONSE_FIXTURE.paths[0], time: minutes * 60_000, points: { type: "LineString", coordinates } }],
      });
      const start = { lon: at(0)[0], lat: at(0)[1] };
      const square: ProviderRouteRequest = { ...loop, origin: start, destination: start, stops: [] };
      const engine = (follow: () => Response) => {
        const loops: Record<string, unknown>[] = [];
        const follows: Record<string, unknown>[] = [];
        const fetcher: typeof fetch = async (_input, init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          if (body["algorithm"] === "round_trip") {
            loops.push(body);
            return jsonResponse(answerWith(STUBBED));
          }
          follows.push(body);
          return follow();
        };
        return { loops, follows, provider: createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }) };
      };

      it("follows the rest of the ride instead of looking for another loop", async () => {
        const { loops, follows, provider } = engine(() => jsonResponse(answerWith(SQUARE)));
        const answer = await provider.candidates(square, new AbortController().signal);
        expect(loops).toHaveLength(3);
        expect(follows.length).toBeGreaterThanOrEqual(3);
        // The engine is led round the square and never into the stub.
        for (const body of follows) {
          const points = body["points"] as [number, number][];
          expect(points.length).toBeGreaterThan(3);
          expect(Math.min(...points.map(([lon]) => lon))).toBeGreaterThan(at(-50)[0]);
        }
        expect(answer.candidates).toHaveLength(3);
        for (const candidate of answer.candidates) expect(countDeadEndSpurs(candidate.geometry)).toBe(0);
      });

      it("does the same for the first answer", async () => {
        const { loops, provider } = engine(() => jsonResponse(answerWith(SQUARE)));
        const answer = await provider.candidates({ ...square, discovery: { ...square.discovery!, firstAnswer: true } }, new AbortController().signal);
        expect(loops.length).toBeLessThanOrEqual(3);
        for (const candidate of answer.candidates) expect(countDeadEndSpurs(candidate.geometry)).toBe(0);
      });

      it.each([
        ["the engine rides the stub anyway", () => jsonResponse(answerWith(STUBBED))],
        ["the rest no longer fits the ride time", () => jsonResponse(answerWith(SQUARE, 30))],
        ["the engine rides other roads home", () => jsonResponse(answerWith([at(0), at(0, 5000), at(5000, 5000), at(5000, 2000), at(100, 2000), at(100)]))],
        ["the engine cannot join the rest", () => jsonResponse({ message: "Connection between locations not found" }, 400)],
      ])("asks for other loops as before when %s", async (_why, follow) => {
        const { loops, provider } = engine(follow);
        const answer = await provider.candidates(square, new AbortController().signal);
        expect(loops).toHaveLength(9);
        expect(answer.candidates).toHaveLength(3);
        expect(countDeadEndSpurs(answer.candidates[0]!.geometry)).toBe(1);
      });

      it("turns down the rest of a ride over a closed bridge the engine cannot avoid", async () => {
        const bridge = { lon: at(2500, 5000)[0], lat: at(2500, 5000)[1] };
        const loops: unknown[] = [];
        let follows = 0;
        // The loop found first passes 25 m beside the bridge; the followed one drifts onto it.
        const CLEAR = [at(0), at(0, 2500), at(-600, 2500), at(0, 2500), at(0, 4975), at(5000, 4975), at(5000), at(100)];
        const fetcher: typeof fetch = async (_input, init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          if (body["algorithm"] === "round_trip") { loops.push(body); return jsonResponse(answerWith(CLEAR)); }
          follows += 1;
          return JSON.stringify(body).includes("opengravel_avoid_0")
            ? jsonResponse({ message: "Connection between locations not found" }, 400)
            : jsonResponse(answerWith(SQUARE));
        };
        const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher, closedSpots: async () => [bridge] });
        const answer = await provider.candidates(square, new AbortController().signal);
        expect(follows).toBeGreaterThan(0);
        expect(loops).toHaveLength(9);
        expect(answer.candidates[0]!.geometry).toHaveLength(CLEAR.length);
      });

      it("gives up on a slow engine in time to send the first answer", async () => {
        vi.useFakeTimers();
        try {
          const fetcher: typeof fetch = async (_input, init) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            if (body["algorithm"] !== "round_trip") return new Promise<Response>(() => undefined);
            return jsonResponse(answerWith(STUBBED));
          };
          let answeredAt = -1;
          const begun = Date.now();
          const pending = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher })
            .candidates({ ...square, discovery: { ...square.discovery!, firstAnswer: true } }, new AbortController().signal)
            .then((answer) => { answeredAt = Date.now() - begun; return answer; });
          await vi.advanceTimersByTimeAsync(10_000);
          expect(answeredAt).toBeGreaterThan(0);
          expect(answeredAt).toBeLessThan(2_500);
          expect((await pending).candidates.length).toBeGreaterThan(0);
        } finally {
          vi.useRealTimers();
        }
      });

      it("never cuts a loop that goes through chosen stops", async () => {
        const { follows, provider } = engine(() => jsonResponse(answerWith(STUBBED)));
        await provider.candidates({ ...square, stops: [{ lon: at(-600, 2500)[0], lat: at(-600, 2500)[1] }] }, new AbortController().signal);
        // Every ask is the same few places in turn; none traces the rest of a ride.
        expect(follows.length).toBeGreaterThan(0);
        for (const body of follows) {
          expect(body["points"]).toHaveLength((follows[0]!["points"] as unknown[]).length);
          expect(body["points"]).toContainEqual(at(-600, 2500));
        }
      });
    });

    it("leaves the engine's plain loop alone when asked to", async () => {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RETRACING)]);
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher, reseedDeadEndLoops: false });

      const answer = await provider.candidates(loop, new AbortController().signal);

      expect(calls).toHaveLength(3);
      expect(answer.candidates).toHaveLength(3);
    });

    it("starts a fresh seed from the distance correction the first one learned", async () => {
      // An engine whose loops run 3.5x the distance asked for, at 48 mph. The
      // original seeds retrace; fresh seeds do not.
      const originals = new Set<number>();
      const asked: { seed: number; meters: number }[] = [];
      const fetcher: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const seed = Number(body["round_trip.seed"]);
        const meters = Number(body["round_trip.distance"]);
        if (asked.length < 3) originals.add(seed);
        asked.push({ seed, meters });
        const real = meters * 3.5;
        const base = originals.has(seed) ? RETRACING : RESPONSE_FIXTURE;
        const path = { ...base.paths[0], distance: real, time: Math.round((real / 21.4579) * 1000) };
        return jsonResponse({ ...base, paths: [path] });
      };
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

      const answer = await provider.candidates({
        ...loop,
        discovery: { targetMinutes: 180, toleranceMinutes: 27 },
      }, new AbortController().signal);

      const firstAsk = asked[0]!.meters;
      const fresh = asked.filter((call) => !originals.has(call.seed));
      expect(fresh.length).toBeGreaterThan(0);
      // The fresh seed's first ask is already corrected, not the raw estimate.
      expect(fresh[0]!.meters).toBeLessThan(firstAsk * 0.8);
      expect(answer.candidates).toHaveLength(3);
      for (const candidate of answer.candidates) {
        expect(countDeadEndSpurs(candidate.geometry)).toBe(0);
        expect(Math.abs(candidate.durationSeconds - 180 * 60)).toBeLessThanOrEqual(27 * 60);
      }
    });

    /** An engine whose loop time depends on the length and seed asked. */
    const timedEngine = (minutesFor: (km: number, seed: number) => number | "capped" | "unconnected"): { readonly asked: number[]; readonly fetcher: typeof fetch } => {
      const asked: number[] = [];
      return { asked, fetcher: async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const km = Number(body["round_trip.distance"]) / 1_000;
        asked.push(km);
        const minutes = minutesFor(km, Number(body["round_trip.seed"]));
        if (minutes === "capped") return jsonResponse({ message: "No path found due to maximum nodes exceeded 250000" }, 400);
        if (minutes === "unconnected") return jsonResponse({ message: "Connection between locations not found" }, 400);
        return jsonResponse({ ...RESPONSE_FIXTURE, paths: [{ ...RESPONSE_FIXTURE.paths[0], time: minutes * 60_000 }] });
      } };
    };
    const twoHours: ProviderRouteRequest = { ...loop, discovery: { targetMinutes: 120, toleranceMinutes: 18, seedCount: 1 } };

    it("asks between two lengths once an answer on each side of the ride time is known", async () => {
      // Hatboro, 2026-12-22: 43 km came back 47 min and 90 km came back 254 min
      // for a 2 h ask, and scaling by the miss jumped between the two.
      const { asked, fetcher } = timedEngine((km) => km < 65 ? 75 : km < 85 ? 118 : 260);
      const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates(twoHours, new AbortController().signal);
      expect(asked[0]).toBeCloseTo(60, 0);
      expect(asked[1]).toBeCloseTo(96, 0);
      expect(asked[2]).toBeGreaterThan(65);
      expect(asked[2]).toBeLessThan(85);
      expect(answer.candidates[0]?.durationSeconds).toBe(118 * 60);
    });

    it("asks a slightly shorter loop once when a corrected length has no road to its turn-around", async () => {
      // Bald Eagle, 2026-12-22: 63 km had no connection, 56 km was the 219 min dirt loop.
      const { asked, fetcher } = timedEngine((km) => km < 65 ? 75 : km > 90 ? "unconnected" : 118);
      const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates(twoHours, new AbortController().signal);
      expect(asked).toHaveLength(3);
      expect(answer.candidates[0]?.durationSeconds).toBe(118 * 60);
    });

    it("asks a shorter loop when a correction runs into the search cap", async () => {
      const { fetcher } = timedEngine((km) => km > 85 ? "capped" : km < 65 ? 75 : 112);
      const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates(twoHours, new AbortController().signal);
      expect(answer.candidates[0]?.durationSeconds).toBe(112 * 60);
    });

    it("gives up sooner on a stubborn seed once another one fits the ride time", async () => {
      // Hatboro 4 h, 2026-12-22: ten more seconds of asks after a good loop was in.
      const callsWhen = async (fits: boolean): Promise<number> => {
        vi.useFakeTimers();
        try {
          let stubborn: number | undefined;
          let calls = 0;
          const fetcher: typeof fetch = async (_input, init) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            const seed = Number(body["round_trip.seed"]);
            stubborn ??= seed;
            const mine = seed === stubborn;
            // Two seconds an ask, and never near two hours whatever the length.
            if (mine) { calls += 1; await new Promise((resolve) => { setTimeout(resolve, 2_000); }); }
            const short = Number(body["round_trip.distance"]) < 75_000;
            const minutes = !mine && fits ? 118 : short ? 60 : 300;
            return jsonResponse({ ...RESPONSE_FIXTURE, paths: [{ ...RESPONSE_FIXTURE.paths[0], time: minutes * 60_000 }] });
          };
          const pending = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher })
            .candidates({ ...twoHours, discovery: { targetMinutes: 120, toleranceMinutes: 18, seedCount: 2 } }, new AbortController().signal);
          await vi.advanceTimersByTimeAsync(20_000);
          expect((await pending).candidates).toHaveLength(2);
          return calls;
        } finally {
          vi.useRealTimers();
        }
      };
      expect(await callsWhen(false)).toBe(3);
      expect(await callsWhen(true)).toBe(2);
    });

    describe("the quick first answer", () => {
      it("tries another direction when no length of the first one fits the ride time", async () => {
        const seeds: number[] = [];
        const { fetcher } = timedEngine((_km, seed) => {
          if (!seeds.includes(seed)) seeds.push(seed);
          return seeds.indexOf(seed) === 0 ? 47 : 115;
        });
        const answer = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates({
          ...twoHours, discovery: { ...twoHours.discovery!, firstAnswer: true },
        }, new AbortController().signal);
        expect(seeds).toHaveLength(2);
        expect(answer.candidates[0]?.durationSeconds).toBe(115 * 60);
      });

      const quick: ProviderRouteRequest = { ...loop, discovery: { ...loop.discovery!, seedCount: 1, firstAnswer: true } };

      it("still turns down a loop that rides down a dead end and back", async () => {
        let asked = 0;
        const fetcher: typeof fetch = async () => {
          asked += 1;
          return jsonResponse(asked === 1 ? RETRACING : RESPONSE_FIXTURE);
        };
        const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

        const answer = await provider.candidates(quick, new AbortController().signal);

        expect(asked).toBe(2);
        expect(answer.candidates).toHaveLength(1);
        expect(countDeadEndSpurs(answer.candidates[0]!.geometry)).toBe(0);
      });

      it("asks again with the next seed when the engine cannot place a loop on the first one", async () => {
        let asked = 0;
        const fetcher: typeof fetch = async () => {
          asked += 1;
          return asked === 1
            ? jsonResponse({ message: "Could not find a valid point around the start" }, 400)
            : jsonResponse(RESPONSE_FIXTURE);
        };
        const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

        const answer = await provider.candidates(quick, new AbortController().signal);

        expect(asked).toBe(2);
        expect(answer.candidates).toHaveLength(1);
      });

      it("starts a second seed when the first one is still wandering, and takes whichever answers first", async () => {
        vi.useFakeTimers();
        try {
          const seeds: number[] = [];
          const fetcher: typeof fetch = (_input, init) => {
            const seed = Number((JSON.parse(String(init?.body)) as Record<string, unknown>)["round_trip.seed"]);
            seeds.push(seed);
            // The first seed never comes back; the second answers at once.
            return seeds.length === 1 ? pendingFetch(_input, init) : Promise.resolve(jsonResponse(RESPONSE_FIXTURE));
          };
          const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });
          const pending = provider.candidates(quick, new AbortController().signal);

          await vi.advanceTimersByTimeAsync(1_000);
          expect(seeds).toHaveLength(1);
          await vi.advanceTimersByTimeAsync(3_000);
          const answer = await pending;

          expect(seeds).toHaveLength(2);
          expect(seeds[1]).not.toBe(seeds[0]);
          expect(answer.candidates).toHaveLength(1);
        } finally {
          vi.useRealTimers();
        }
      });

      it("goes out once two directions fit, without the one that jumps between far too short and far too long", async () => {
        // Hatboro 2 h, 2026-12-24: two good loops were in after two seconds, and
        // the third way answered 35 and 131 miles in turn for seven more.
        vi.useFakeTimers();
        try {
          const seeds: number[] = [];
          let jumping = 0;
          const fetcher: typeof fetch = async (_input, init) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            const seed = Number(body["round_trip.seed"]);
            if (!seeds.includes(seed)) seeds.push(seed);
            const jumps = seeds.indexOf(seed) === 2;
            if (jumps) jumping += 1;
            const slow = jumps && jumping > 1;
            await new Promise((resolve) => { setTimeout(resolve, slow ? 1_500 : jumps ? 100 : 300); });
            const minutes = jumps ? (Number(body["round_trip.distance"]) < 75_000 ? 60 : 300) : 118;
            return jsonResponse({ ...RESPONSE_FIXTURE, paths: [{ ...RESPONSE_FIXTURE.paths[0], time: minutes * 60_000 }] });
          };
          let answeredAt = Number.POSITIVE_INFINITY;
          const started = Date.now();
          const pending = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates({
            ...twoHours, discovery: { targetMinutes: 120, toleranceMinutes: 18, firstAnswer: true },
          }, new AbortController().signal).then((answer) => { answeredAt = Date.now() - started; return answer; });
          await vi.advanceTimersByTimeAsync(10_000);
          expect(answeredAt).toBeLessThan(500);
          expect((await pending).candidates.map((candidate) => candidate.durationSeconds)).toEqual([118 * 60, 118 * 60]);
          // The ask already on its way runs out; no other follows it.
          expect(jumping).toBe(2);
          expect(seeds).toHaveLength(3);
        } finally {
          vi.useRealTimers();
        }
      });

      it("makes no more calls than the full plan would for the same loop", async () => {
        const { calls, fetcher } = stubFetch([() => jsonResponse(RETRACING)]);
        const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

        await provider.candidates(quick, new AbortController().signal);

        // One seed, re-asked at most twice: never the full plan's nine.
        expect(calls.length).toBeLessThanOrEqual(3);
      });
    });

    it("never spends extra calls on the hosted plan, which bills each one", async () => {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RETRACING)]);
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher, hosted: { apiKey: "key" } });

      await provider.candidates(loop, new AbortController().signal);

      expect(calls).toHaveLength(3);
    });

    it("does not ask twice about a loop that is fine", async () => {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE)]);
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

      await provider.candidates(loop, new AbortController().signal);

      expect(calls).toHaveLength(3);
    });

    it("never re-asks a point-to-point route", async () => {
      const { calls, fetcher } = stubFetch([() => jsonResponse(RETRACING)]);
      const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

      await provider.candidates(REQUEST, new AbortController().signal);

      expect(calls).toHaveLength(1);
    });
  });

  it("describes itself in provider-internal vocabulary only", () => {
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test" });

    expect(provider.id).toBe("graphhopper");
    expect(provider.capabilities()).toEqual({
      profiles: [
        "motorcycle_fastest",
        "motorcycle_twisty",
        "motorcycle_scenic",
        "motorcycle_adventure",
      ],
      supportsAlternatives: true,
      supportsAvoidPolygons: true,
    });
  });

  it("posts the ported request body and returns VNext candidates", async () => {
    const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE)]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test/", fetcher });

    const result = await provider.candidates(REQUEST, new AbortController().signal);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://router.test/route");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.body).toMatchObject({
      profile: "motorcycle_twisty",
      points: [
        [-76.8867, 40.2732],
        [-76.3055, 40.0379],
      ],
      points_encoded: false,
      details: [
        "road_class",
        "surface",
        "track_type",
        "max_speed",
        "max_speed_estimated",
        "toll",
        "road_environment",
        "urban_density",
        "curvature",
        "time",
        "smoothness",
        "road_class_link",
        "roundabout",
        "car_access",
        "road_access",
      ],
    });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      providerId: "graphhopper",
      profile: "motorcycle_twisty",
      distanceMeters: 61_128.978,
      durationSeconds: 4_335.684,
      providerMetadata: { engineVersion: "11.0" },
    });
    expect(result.candidates[0]?.geometry).toHaveLength(4);
    expect(result.candidates[0]?.instructions?.[1]?.type).toBe("turn");
  });

  it("passes the caller's signal to the engine together with the timeout", async () => {
    const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE)]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });
    const controller = new AbortController();

    await provider.candidates(REQUEST, controller.signal);

    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.init.signal?.aborted).toBe(false);
  });

  it("shares one engine search between identical requests when asked to", async () => {
    const { calls, fetcher } = stubFetch([() => jsonResponse(RESPONSE_FIXTURE), () => jsonResponse(RESPONSE_FIXTURE)]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.share.test", fetcher, shareIdenticalRequests: true });
    const [first, second] = await Promise.all([
      provider.candidates(REQUEST, new AbortController().signal),
      provider.candidates(REQUEST, new AbortController().signal),
    ]);
    expect(calls).toHaveLength(1);
    expect(second.candidates.length).toBe(first.candidates.length);
  });

  it("rejects with the caller's abort reason instead of a provider error", async () => {
    const provider = createGraphHopperProvider({
      baseUrl: "http://router.test",
      fetcher: pendingFetch,
    });
    const controller = new AbortController();
    const pending = provider.candidates(REQUEST, controller.signal);
    controller.abort();

    const caught: unknown = await pending.then(
      () => null,
      (error: unknown) => error,
    );

    expect(caught).not.toBeInstanceOf(GraphHopperProviderError);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("AbortError");
  });

  it("maps an engine timeout to provider-timeout, never to cancellation", async () => {
    const provider = createGraphHopperProvider({
      baseUrl: "http://router.test",
      fetcher: pendingFetch,
      timeoutMs: 10,
    });

    await expect(
      provider.candidates(REQUEST, new AbortController().signal),
    ).rejects.toMatchObject({ code: "provider-timeout", recoverable: true });
  });

  it("retries once without a detail the active graph cannot serve", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse({ message: "Cannot find the path details: [curvature]" }, 400),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const result = await provider.candidates(REQUEST, new AbortController().signal);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.details).toContain("curvature");
    expect(calls[1]?.body.details).not.toContain("curvature");
    expect(calls[1]?.body.details).toContain("surface");
    expect(result.candidates[0]?.providerMetadata).toMatchObject({ degraded: true });
  });

  it("drops every detail one rejection names, not just the first", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse({ message: "Cannot find the path details: [curvature, urban_density]" }, 400),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    await provider.candidates(REQUEST, new AbortController().signal);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.body.details).not.toContain("curvature");
    expect(calls[1]?.body.details).not.toContain("urban_density");
    expect(calls[1]?.body.details).toContain("road_class");
  });

  it("retries once when the active graph lacks the smoothness encoded value", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse({ message: "Cannot compile expression: 'smoothness' not available" }, 400),
      () => jsonResponse(RESPONSE_FIXTURE),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const result = await provider.candidates(REQUEST, new AbortController().signal);

    expect(calls).toHaveLength(2);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.providerMetadata).toMatchObject({ degraded: true });
  });

  it("does not retry a failure that names nothing it can drop", async () => {
    const { calls, fetcher } = stubFetch([
      () => jsonResponse({ message: "Cannot compile expression: unknown condition" }, 400),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    await expect(
      provider.candidates(REQUEST, new AbortController().signal),
    ).rejects.toMatchObject({ code: "validation" });
    expect(calls).toHaveLength(1);
  });

  it("normalizes an out-of-coverage rejection without leaking the engine message", async () => {
    const { fetcher } = stubFetch([
      () => jsonResponse({ message: "Point 1 is out of bounds" }, 400),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    const caught: unknown = await provider.candidates(REQUEST, new AbortController().signal).then(
      () => null,
      (error: unknown) => error,
    );

    expect(caught).toMatchObject({
      code: "outside-coverage",
      httpStatus: 400,
      recoverable: false,
    });
    expect((caught as Error).message).not.toContain("out of bounds");
  });

  it("reports an engine with no route as no-route, not as an empty success", async () => {
    const { fetcher } = stubFetch([() => jsonResponse({ paths: [] })]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    await expect(
      provider.candidates(REQUEST, new AbortController().signal),
    ).rejects.toMatchObject({ code: "no-route" });
  });

  it("rejects unusable geometry instead of returning a synthetic candidate", async () => {
    const { fetcher } = stubFetch([
      () => jsonResponse({ paths: [{ points: { coordinates: [[-76.9, 40.2]] } }] }),
    ]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher });

    await expect(
      provider.candidates(REQUEST, new AbortController().signal),
    ).rejects.toMatchObject({ code: "provider-unavailable" });
  });

  it("does not expose the configured router URL when the connection fails", async () => {
    const internalUrl = "http://graphhopper.internal:8989/private";
    const fetcher: typeof fetch = async () => {
      throw new TypeError(`fetch failed while requesting ${internalUrl}/route`);
    };
    const provider = createGraphHopperProvider({ baseUrl: internalUrl, fetcher });

    const caught: unknown = await provider.candidates(REQUEST, new AbortController().signal).then(
      () => null,
      (error: unknown) => error,
    );

    expect(caught).toMatchObject({
      code: "provider-unavailable",
      recoverable: true,
    });
    expect((caught as Error).message).not.toContain(internalUrl);
  });
});

describe("GraphHopper provider — knows the graph it routes on (RM-4)", () => {
  const strongCurvy: ProviderRouteRequest = { ...REQUEST, options: { ...REQUEST.options, roadCharacter: "curvy", traffic: "protect-ride", curvePressure: "strong" } };
  function graphFetcher(info: () => Response) {
    const routes: unknown[] = [];
    let infoCalls = 0;
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/info")) { infoCalls += 1; return info(); }
      routes.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(RESPONSE_FIXTURE), { status: 200 });
    }) as typeof fetch;
    return { fetcher, routes, infoCalls: () => infoCalls };
  }
  const v2Info = () => new Response(JSON.stringify({ encoded_values: { surface: [], og_curve: [], og_through: [] } }), { status: 200 });

  it("reads /info once and keeps it; a failed read is asked again", async () => {
    let fail = true;
    const recorded = graphFetcher(() => (fail ? new Response("down", { status: 503 }) : v2Info()));
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: recorded.fetcher });
    await expect(provider.graph!(new AbortController().signal)).resolves.toBeNull();
    fail = false;
    await expect(provider.graph!(new AbortController().signal)).resolves.toEqual({ encodedValues: ["surface", "og_curve", "og_through"] });
    await provider.graph!(new AbortController().signal);
    expect(recorded.infoCalls()).toBe(2);
  });

  it("sends og_curve only once the graph lists it, and the same busy-road block either way", async () => {
    const recorded = graphFetcher(v2Info);
    const provider = createGraphHopperProvider({ baseUrl: "http://router.test", fetcher: recorded.fetcher, riderModesEnabled: true });
    await provider.candidates(strongCurvy, new AbortController().signal);
    expect(JSON.stringify(recorded.routes[0])).not.toContain("og_curve");
    expect(JSON.stringify(recorded.routes[0])).toContain("road_class == PRIMARY");
    await provider.graph!(new AbortController().signal);
    await provider.candidates(strongCurvy, new AbortController().signal);
    expect(JSON.stringify(recorded.routes[1])).toContain("og_curve < 0.25");
    expect(JSON.stringify(recorded.routes[1])).toContain("road_class == PRIMARY");
  });
});

describe("closed bridges", () => {
  const BRIDGE: Coordinate = { lon: -76.7, lat: 40.15 };
  const over = (): Response => new Response(JSON.stringify(RESPONSE_FIXTURE));
  const round = (): Response => new Response(JSON.stringify({
    ...RESPONSE_FIXTURE,
    paths: [{ ...RESPONSE_FIXTURE.paths[0]!, distance: 64_000, points: { type: "LineString", coordinates: [[-76.8867, 40.2732], [-76.7, 40.3], [-76.3055, 40.0379]] } }],
  }));
  const noWay = (): Response => new Response(JSON.stringify({ message: "Connection between locations not found" }), { status: 400 });
  const plan = async (responses: readonly (() => Response)[], request: ProviderRouteRequest = REQUEST, spots: readonly Coordinate[] = [BRIDGE]) => {
    const { calls, fetcher } = stubFetch(responses);
    const provider = createGraphHopperProvider({ baseUrl: "http://router", fetcher, closedSpots: async () => spots });
    const set = await provider.candidates(request, new AbortController().signal);
    const routed = calls.filter((call) => call.url.endsWith("/route"));
    return { meters: set.candidates[0]!.distanceMeters, areas: routed.map((call) => JSON.stringify((call.body["custom_model"] as { areas?: unknown } | undefined)?.areas ?? null)) };
  };

  it("asks again round a closed bridge the answer rides over", async () => {
    const { meters, areas } = await plan([over, round]);
    expect(meters).toBe(64_000);
    expect(areas).toHaveLength(2);
    expect(areas[0]).toBe("null");
    expect(areas[1]).toContain("opengravel_avoid_0");
  });

  it("costs nothing on a ride that crosses none", async () => {
    expect((await plan([over], REQUEST, [{ lon: -76.7, lat: 40.151 }])).areas).toHaveLength(1);
  });

  it("keeps the ride when there is no other way, for the planner to warn about", async () => {
    expect((await plan([over, noWay])).meters).toBeCloseTo(61_128.978, 1);
  });

  it("does not bend a line laid on the roads, or a ride to the bridge itself", async () => {
    expect((await plan([over], { ...REQUEST, tracesLine: true })).areas).toHaveLength(1);
    expect((await plan([over], { ...REQUEST, stops: [BRIDGE] })).areas).toHaveLength(1);
  });

  it("plans as before when the list cannot be read", async () => {
    const { calls, fetcher } = stubFetch([over]);
    const provider = createGraphHopperProvider({ baseUrl: "http://router", fetcher, closedSpots: async () => { throw new Error("down"); } });
    expect((await provider.candidates(REQUEST, new AbortController().signal)).candidates).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });
});
