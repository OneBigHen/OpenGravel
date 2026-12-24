import { describe, expect, it, vi } from "vitest";

import { rideTruth } from "@/application/planner/ride-truth";
import { createRoadAuthorityCoordinator } from "@/application/route-intelligence/coordinator";
import type { RoadAuthoritySource } from "@/application/route-intelligence/road-authority-source";
import {
  createClosedBridgeList,
  createPaClosedBridgesSource,
  crossingOf,
  mayBeSameRoad,
  parseClosedBridges,
  roadNameOf,
  type ClosedBridgeSnapshot,
} from "@/infrastructure/route-intelligence/pa-bridges/closed-bridges";

const bridge = (key: number, x: number, y: number, more: Record<string, unknown> = {}) => ({
  attributes: { BRKEY: key, FACILITY: "T-471 GOLF ROAD", FEATINT: "PICKERING CREEK", POST_STATUS: "C", SERVTYPON: "1", SERVTYPUND: "5", ...more },
  geometry: { x, y },
});
const answer = (features: unknown[], more: object = {}) => new Response(JSON.stringify({ features, ...more }));
/** The state's two answers: the closed bridges, then the open ones beside them. */
const state = (closed: unknown[], open: unknown[] = []) => vi.fn(async (_url: unknown, init?: RequestInit) =>
  new URLSearchParams(String(init?.body)).get("where") === "POST_STATUS='C'" ? answer(closed) : answer(open, { exceededTransferLimit: true }));
const list = (doFetch: ReturnType<typeof vi.fn>, more: Partial<Parameters<typeof createClosedBridgeList>[0]> = {}) =>
  createClosedBridgeList({ userAgent: "test", fetch: doFetch as unknown as typeof fetch, ...more });

describe("what the state calls a road", () => {
  it("keeps the road's name and drops its number", () => {
    expect(roadNameOf("MCCORMICK RD")).toBe("McCormick Road");
    expect(roadNameOf("T-471 GOLF ROAD")).toBe("Golf Road");
    expect(roadNameOf("CREEK ROAD(T542)")).toBe("Creek Road");
    expect(roadNameOf("T-706, BARTA RD")).toBe("Barta Road");
    expect(roadNameOf("Gobster Pond Road")).toBe("Gobster Pond Road");
  });
  it("shows no name rather than a number, a note or half a name", () => {
    for (const raw of ["SR 1001", "T-347 (CO. BR. #7)", "NO NAME", "T-308   CTY BR # 2", "EAGLE FURNAC", "LR 1124 INCOMPLETE", null]) expect(roadNameOf(raw)).toBeNull();
  });
  it("names the creek only when it reads as one", () => {
    expect(crossingOf("PICKERING CREEK", "5")).toBe("Pickering Creek");
    expect(crossingOf("Est Brn of Stndg Stn Crk", "5")).toBe("a stream");
    expect(crossingOf("UNNAMED TRIBUTARY", "5")).toBe("a stream");
    expect(crossingOf("CONRAIL", "2")).toBe("a railroad");
  });
});

describe("the road under the listed point", () => {
  it("is the bridge's own, however it is spelt", () => {
    for (const [listed, mapped] of [
      ["T-471 GOLF ROAD", "Golf Road"], ["OLD BROADHEAD RD", "Brodhead Road"], ["CEMETERY ROAD", "Cemetary Road"], ["DEPUES ROAD", "De Pues Road"],
      ["T-719 SCHOOL HOUSE", "Schoolhouse Road"], ["SIXTH ST", "West 6th Street"], ["CREEK ROAD(T542)", "Creek Road"],
    ] as const) expect(mayBeSameRoad(listed, mapped), `${listed} / ${mapped}`).toBe(true);
  });
  it("is another road when both have a name and they differ", () => {
    for (const [listed, mapped] of [["FIRST STREET", "Glass Street"], ["Broadway Avenue", "Keystone Street"], ["OLD BETHLEHEM PIKE", "Park Avenue"], ["Elm Street", "Herz Court"], ["6TH AVENUE", "16th Avenue"]] as const) {
      expect(mayBeSameRoad(listed, mapped), `${listed} / ${mapped}`).toBe(false);
    }
  });
  it("is not ruled out by a number, a note or no name at all", () => {
    for (const listed of ["T-308   CTY BR # 2", "TOWNSHIP ROAD 567", "WESTFIELD TWP T374", "BRIDGE CLOSED", "NO NAME", null]) expect(mayBeSameRoad(listed, "Frog Farm Road"), String(listed)).toBe(true);
    expect(mayBeSameRoad("GOLF ROAD", null)).toBe(true);
  });
});

describe("the closed-bridge list", () => {
  it("leaves out a bridge whose point lies on another road", async () => {
    const names: Record<string, string | null> = { "-75.1": "Glass Street", "-75.2": "Golf Road", "-75.3": null };
    const read = await list(state([bridge(1, -75.1, 40), bridge(2, -75.2, 40), bridge(3, -75.3, 40), bridge(4, -75.4, 40)]), {
      roadNameAt: async ({ lon }) => { const name = names[String(lon)]; if (name === undefined) throw new Error("router busy"); return name; },
    }).read();
    expect(read?.snapshot.bridges.map((each) => each.id)).toEqual(["2", "3", "4"]);
  });

  it("leaves out a bridge that stood over another road: its point is on the open road below", () => {
    const parsed = parseClosedBridges({ features: [bridge(1, -75.1, 40), bridge(2, -75.2, 40, { SERVTYPUND: "1" }), bridge(3, -75.3, 40, { SERVTYPUND: "6" }), bridge(4, -75.4, 40, { SERVTYPON: "3" }), bridge(5, -75.5, 40, { POST_STATUS: "P" })] });
    expect(parsed.map((each) => each.id)).toEqual(["1"]);
  });

  it("leaves out a bridge with an open one beside it", async () => {
    const read = await list(state([bridge(1, -75.1, 40), bridge(2, -75.2, 40)], [bridge(9, -75.2002, 40, { POST_STATUS: "A" })])).read();
    expect(read?.snapshot.bridges.map((each) => each.id)).toEqual(["1"]);
    expect(read?.stale).toBe(false);
  });

  it("is asked for once, however many rides want it", async () => {
    const doFetch = state([bridge(1, -75.1, 40)]);
    const bridges = list(doFetch);
    await Promise.all([bridges.read(), bridges.read(), bridges.read()]);
    await bridges.read();
    expect(doFetch).toHaveBeenCalledTimes(2);
  });

  it("answers nobody-knows when the state is down, and does not ask again at once", async () => {
    const doFetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: 500 } })));
    const bridges = list(doFetch);
    expect(await bridges.read()).toBeNull();
    expect(await bridges.read()).toBeNull();
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it("starts from the kept list, serves an old one while it is renewed, and drops one too old", async () => {
    const kept: ClosedBridgeSnapshot = { fetchedAt: "2026-12-20T00:00:00.000Z", bridges: [{ id: "7", coordinate: { lon: -75, lat: 40 }, road: null, listedAs: null, over: "a stream" }] };
    const store = { read: async () => kept, write: vi.fn(async () => undefined) };
    const down = vi.fn(async () => { throw new Error("offline"); });
    const at = (iso: string) => list(down, { store, now: () => Date.parse(iso) }).read();
    expect(await at("2026-12-20T06:00:00Z")).toEqual({ snapshot: kept, stale: false });
    expect(down).not.toHaveBeenCalled();
    expect(await at("2026-12-23T00:00:00Z")).toEqual({ snapshot: kept, stale: true });
    expect(await at("2027-01-20T00:00:00Z")).toBeNull();
  });
});

describe("a ride and a closed bridge", () => {
  const line = Array.from({ length: 60 }, (_, index) => ({ lon: -75.3 + index * 0.001, lat: 40.2 }));
  /** A state feed that speaks for the ride's eastern half only. */
  const EAST = { west: -75.27, south: 39, east: -74, north: 41 };
  const feed = (): RoadAuthoritySource => ({
    info: { id: "nj", label: "NJ work zones", authority: "authoritative-operational", family: "road-authority", facet: "closures", coverage: [EAST], precedence: 0 },
    budget: createPaClosedBridgesSource(list(state([]))).budget,
    probe: () => ({ available: true, reason: null }),
    snapshot: async () => ({ status: "fresh", fetchedAt: "2026-12-23T00:00:00.000Z", reason: null, records: [], covered: [EAST] }),
  });
  const verdict = async (closed: unknown[], sources: readonly RoadAuthoritySource[] = [feed()]) => {
    const coordinator = createRoadAuthorityCoordinator({ sources: [...sources, createPaClosedBridgesSource(list(state(closed)))] });
    return (await coordinator.assess({ west: -75.4, south: 40, east: -75, north: 40.4 }, new AbortController().signal)).evaluate(line);
  };
  const checked = (result: Awaited<ReturnType<typeof verdict>>) =>
    rideTruth({ evidence: result.evidence, warnings: result.warnings } as unknown as Parameters<typeof rideTruth>[0])[2];

  it("a ride over it is warned about, by road and creek, never as clear", async () => {
    const result = await verdict([bridge(1, -75.27, 40.20005)]);
    expect(result.warnings).toEqual([{ code: "road-closure-reported", message: "Golf Road reported closed: Pennsylvania lists its bridge over Pickering Creek as closed." }]);
    expect(result.failures).toEqual([]);
    expect(result.evidence.closures).toMatchObject({ status: "known", value: 0.9 });
    expect(checked(result)).toEqual({ tone: "bad", text: "A road closure was reported on this route" });
  });

  it("a bridge on the next road over is no warning", async () => {
    expect((await verdict([bridge(1, -75.27, 40.2002)])).warnings).toEqual([]);
  });

  it("no closed bridge is not no closures: the list knows bridges only", async () => {
    const result = await verdict([bridge(1, -75.27, 40.3)]);
    expect(result.evidence.closures.status).toBe("unknown");
    expect(checked(result)).toEqual({ tone: "unknown", text: "Checked for closed PA bridges, not every closure" });
    expect((await verdict([], [])).evidence.closures.status).toBe("unknown");
  });
});
