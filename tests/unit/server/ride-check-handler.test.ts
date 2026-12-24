import { describe, expect, it } from "vitest";

import { createRoadAuthorityCoordinator } from "@/application/route-intelligence/coordinator";
import { noticeText, stoppingNotices, type LineCheck } from "@/application/route-intelligence/line-check";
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
