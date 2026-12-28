import { describe, expect, it } from "vitest";

import { createRoadAuthorityCoordinator } from "@/application/route-intelligence/coordinator";
import { noticeText, stoppingNotices, stopsInShort, type LineCheck, type LineNotice } from "@/application/route-intelligence/line-check";
import type { RoadAuthoritySource } from "@/application/route-intelligence/road-authority-source";
import type { RoadAuthorityRecord } from "@/application/route-intelligence/types";
import { handleRideCheck } from "@/server/ride-check/handler";

const LINE = [[-75.7, 40.1], [-75.69, 40.1], [-75.68, 40.1]];

function source(facet: "closures" | "access", records: readonly Partial<RoadAuthorityRecord>[], down = false): RoadAuthoritySource {
  const id = `test-${facet}`;
  return {
    info: { id, label: `Test ${facet}`, authority: "authoritative-operational", family: "road-authority", facet, coverage: [{ west: -77, south: 39, east: -75, north: 41 }], precedence: 0 },
    budget: { maxRemoteCallsPerPlan: 1, maxRecords: 100, timeoutMs: 1_000, concurrency: 1, cacheTtlMs: 60_000, serveStaleMs: 60_000, retry: "none", cancellable: false },
    probe: () => ({ available: true, reason: null }),
    snapshot: async (corridor) => down
      ? { status: "unavailable", fetchedAt: null, reason: "Down.", records: [], covered: [] }
      : {
          status: "fresh", fetchedAt: "2026-12-23T14:00:00.000Z", reason: null, covered: [corridor],
          records: records.map((record, index) => ({ sourceId: id, sourceRecordId: String(index), kind: "closure", geometry: { type: "point", coordinate: { lon: -75.69, lat: 40.1 } }, roadName: "Golf Road", description: "Bridge out.", validFrom: null, validUntil: null, ...record }) as RoadAuthorityRecord),
        },
  };
}

const ask = (sources: readonly RoadAuthoritySource[] | null, body: unknown = { line: LINE }): Promise<Response> =>
  handleRideCheck(new Request("http://test/api/ride-check", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), {
    coordinator: sources === null ? null : createRoadAuthorityCoordinator({ sources }),
  });

describe("a ready-made ride held against the road authorities", () => {
  it("names a closure on its line", async () => {
    const check = (await (await ask([source("closures", [{}])])).json()) as LineCheck;
    expect(stoppingNotices(check).map(({ message }) => message)).toEqual(["Golf Road reported closed: Bridge out."]);
    expect(check.closures.value).toBeGreaterThanOrEqual(0.9);
    // 0.01 degree of longitude here is just over half a mile.
    expect(check.notices.map(noticeText)).toEqual(["Mile 0.5: Golf Road reported closed: Bridge out."]);
  });

  it("says a road shut to motorcycles, and puts what stops the ride before road work", async () => {
    const line = { type: "line" as const, coordinates: LINE.map(([lon, lat]) => ({ lon: lon!, lat: lat! })) };
    const check = (await (await ask([
      source("closures", [{ kind: "work-zone", description: "One lane." }]),
      source("access", [{ kind: "motor-vehicle-designation", geometry: line, roadName: "Forest Road", motorcycleAccess: { status: "closed", seasons: null } } as Partial<RoadAuthorityRecord>]),
    ])).json()) as LineCheck;
    expect(check.notices.map(({ code }) => code)).toEqual(["access-prohibited", "road-work-on-route"]);
  });

  it("says where the ride meets the shut road, and what a way around must stay off", async () => {
    const check = (await (await ask([source("closures", [{}])])).json()) as LineCheck;
    expect(check.blocks).toHaveLength(1);
    const { fromMeters, toMeters, avoid } = check.blocks![0]!;
    expect(fromMeters).toBeGreaterThan(780);
    expect(toMeters).toBeLessThan(920);
    expect(avoid).toHaveLength(1);
    // A long closed road is one stretch with several spots on it, none at its ends, where open roads meet it.
    const road = { type: "line" as const, coordinates: [{ lon: -75.695, lat: 40.1 }, { lon: -75.685, lat: 40.1 }] };
    const long = (await (await ask([source("access", [{ kind: "motor-vehicle-designation", geometry: road, roadName: "Forest Road", motorcycleAccess: { status: "closed", seasons: null } } as Partial<RoadAuthorityRecord>])])).json()) as LineCheck;
    expect(long.blocks).toHaveLength(1);
    expect(long.blocks![0]!.avoid.length).toBeGreaterThan(2);
    for (const ring of long.blocks![0]!.avoid) for (const { lon } of ring) { expect(lon).toBeGreaterThan(-75.695); expect(lon).toBeLessThan(-75.685); }
    // Road work is news, not a stop.
    expect(((await (await ask([source("closures", [{ kind: "work-zone", description: "One lane." }])])).json()) as LineCheck).blocks).toBeUndefined();
  });

  it("says where the road work is, one job once, and not work on a road it only crosses", async () => {
    const at = (lon: number, lat = 40.1) => ({ lon, lat });
    const job = (geometry: RoadAuthorityRecord["geometry"], description = "One lane."): Partial<RoadAuthorityRecord> => ({ kind: "work-zone", geometry, description });
    const work = async (records: readonly Partial<RoadAuthorityRecord>[]) => ((await (await ask([source("closures", records)])).json()) as LineCheck).work;
    const both = await work([job({ type: "point", coordinate: at(-75.69) }), job({ type: "line", coordinates: [at(-75.692), at(-75.688)] }, "Both sides.")]);
    expect(both).toHaveLength(1);
    expect(both![0]!.fromMeters).toBeGreaterThan(640);
    expect(both![0]!.toMeters).toBeLessThan(1_060);
    expect(await work([job({ type: "line", coordinates: [at(-75.69, 40.09), at(-75.69, 40.11)] })])).toBeUndefined();
    // A crossing at an angle is near the ride for longer, and still only a crossing; a short job on its road is not one.
    expect(await work([job({ type: "line", coordinates: [at(-75.70, 40.09464), at(-75.68, 40.10536)] })])).toBeUndefined();
    expect(await work([job({ type: "line", coordinates: [at(-75.6903), at(-75.6897)] })])).toHaveLength(1);
    expect(await work([{}])).toBeUndefined();
    // The report before the start leaves the crossing out too, and keeps the job on its road.
    const told = async (records: readonly Partial<RoadAuthorityRecord>[]) => ((await (await ask([source("closures", records)])).json()) as LineCheck).notices.map(({ code }) => code);
    const crossing: RoadAuthorityRecord["geometry"] = { type: "line", coordinates: [at(-75.70, 40.09464), at(-75.68, 40.10536)] };
    expect(await told([job(crossing)])).toEqual([]);
    expect(await told([job({ type: "line", coordinates: [at(-75.6903), at(-75.6897)] })])).toEqual(["road-work-on-route"]);
    // A closure is still told, even on a road the ride only crosses.
    expect(await told([{ geometry: crossing }])).toEqual(["road-closure-reported"]);
  });

  it("puts every stop in one short line", () => {
    const at = (code: LineNotice["code"], mile?: number): LineNotice => ({ code, message: "x", ...(mile === undefined ? {} : { mile }) });
    expect(stopsInShort([at("road-closure-reported", 48.8), at("access-prohibited", 66.4)])).toBe("Closed at mile 49, motorcycles not allowed at mile 66.");
    expect(stopsInShort([at("road-closed", 0.8), at("road-closed", 30), at("road-closed", 12), at("road-closed", 50)])).toBe("Closed at mile 0.8, 12, 30 and 1 more.");
    expect(stopsInShort([at("road-closed", 5), at("road-closed")])).toBeNull();
  });

  it("is unknown, never clear, when the feed did not answer", async () => {
    const check = (await (await ask([source("closures", [], true)])).json()) as LineCheck;
    expect(check.closures.value).toBeNull();
    expect(check.notices).toEqual([]);
  });

  it("refuses what is not a line, and says so where nothing is checked", async () => {
    for (const body of ["{", {}, { line: [[1, 2]] }, { line: [[-75, 40], ["x", 40]] }]) expect((await ask([], body)).status).toBe(400);
    expect((await ask([], { line: Array.from({ length: 4_000 }, (_, index) => [index % 2 === 0 ? -179 : 0, 40]) })).status).toBe(413);
    expect(await (await ask(null)).json()).toBeNull();
  });
});
