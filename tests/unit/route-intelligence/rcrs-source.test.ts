import { describe, expect, it, vi } from "vitest";

import { createRoadAuthorityCoordinator } from "@/application/route-intelligence/coordinator";
import { rideTruth } from "@/application/planner/ride-truth";
import { createRcrsSource, parseLiveEvents, parseWinterConditions } from "@/infrastructure/route-intelligence/pa-rcrs/rcrs-source";
import { roadAuthoritySourcesFromEnv } from "@/server/planning/road-authority";

/** PennDOT's documented sample events, with the two ends a real one carries. */
const EVENT = {
  EventID: 501,
  EventType: "downed tree",
  Facility: "PA - 093",
  FromLocLatLong: "40.9000,-75.9000",
  ToLocLatLong: "40.9200,-75.9000",
  IncidentLocLatLong: "",
  DateTimeEventOccurs: "2026-08-20 15:00",
  LaneStatus: "closed",
  VehicleRestrictText: "",
  VehicleRestrictTier: "",
  Description: "Downed tree on PA 93 both directions between DEWEY ST and MONTGOMERY ST [BORO]. All lanes closed.",
  ActualDateTimeOpened: "",
};
const WINTER = {
  RoadSectionID: 233,
  Facility: "0001 (US - 001)",
  FromLocLatLong: "40.121135439041,-74.9779317190033",
  ToLocLatLong: "40.2060970735319,-74.7740916763213",
  ConditionID: 5,
  Condition: "Icy",
  LastUpdate: "01/10/2027 08:21 AM",
};
const live = (...events: readonly object[]) => parseLiveEvents({ Values: events.map((event) => ({ ...EVENT, ...event })) });
const box = { west: -76, south: 40.8, east: -75.8, north: 41 };
const signal = new AbortController().signal;
const answers = (events: unknown, winter: unknown) => vi.fn(async (url: string | URL | Request) =>
  Response.json(String(url).endsWith("liveEvents") ? events : winter)) as unknown as typeof fetch;
const login = { username: "rider", password: "pass" };

describe("PennDOT live road reports", () => {
  it("reads a closure at both ends, on Pennsylvania's clock, in a rider's words", () => {
    const [from, to, ...rest] = live({});
    expect(rest).toEqual([]);
    expect(from).toMatchObject({
      kind: "closure",
      allLanesClosed: true,
      roadName: "PA 93",
      geometry: { type: "point", coordinate: { lat: 40.9, lon: -75.9 } },
      validFrom: "2026-08-20T19:00:00.000Z",
      validUntil: null,
    });
    expect(from?.description).toBe("Downed tree on PA 93 both directions between Dewey St and Montgomery St. All lanes closed.");
    expect(to?.geometry).toEqual({ type: "point", coordinate: { lat: 40.92, lon: -75.9 } });
  });

  it("drops what has reopened and never places what has no place", () => {
    expect(live({ ActualDateTimeOpened: "2026-08-20 16:00:00" }, { LaneStatus: "open" }, { EventType: "incident cleared" })).toEqual([]);
    expect(live({ FromLocLatLong: "", ToLocLatLong: "0,0" }, { FromLocLatLong: ",", ToLocLatLong: null })).toEqual([]);
  });

  it("tells work, trouble and a motorcycle ban apart", () => {
    const kinds = (event: object) => live(event)[0];
    expect(kinds({ EventType: "roadwork", LaneStatus: "lane restriction" })?.kind).toBe("work-zone");
    expect(kinds({ EventType: "flooding", LaneStatus: "traffic disruption" })?.kind).toBe("incident");
    const ban = kinds({ EventType: "winter weather", LaneStatus: "vehicle restriction", VehicleRestrictTier: "TIER 1", Description: "Winter weather on PA 93." });
    expect(ban).toMatchObject({ kind: "restriction", description: "Motorcycles not allowed right now. Winter weather on PA 93." });
    expect(kinds({ LaneStatus: "vehicle restriction", VehicleRestrictText: "LOADED BOX TRUCKS" })?.description).not.toMatch(/motorcycle/i);
  });

  it("reports a road that isn't clear for one day, and says nothing of a clear one", () => {
    const [icy] = parseWinterConditions({ Values: [WINTER, { ...WINTER, ConditionID: 1 }, { ...WINTER, LastUpdate: "" }] });
    expect(icy).toMatchObject({
      kind: "winter-condition", roadName: "US 1", description: "Icy, PennDOT reports.",
      validFrom: "2027-01-10T13:21:00.000Z", validUntil: "2027-01-11T13:21:00.000Z",
    });
    expect(parseWinterConditions({ Values: [{ ...WINTER, ConditionID: 1 }] })).toEqual([]);
    expect(parseWinterConditions({ Values: [{ ...WINTER, ConditionID: 6 }] })[0]?.kind).toBe("restriction");
  });

  it("asks twice for a minute of plans, with the login only in the header", async () => {
    const fetchMock = answers({ Values: [EVENT] }, { Values: [] });
    const source = createRcrsSource({ ...login, fetch: fetchMock });
    expect((await source.snapshot(box, signal)).records).toHaveLength(2);
    expect((await source.snapshot({ ...box, west: -80, east: -79 }, signal)).records).toEqual([]);
    const calls = vi.mocked(fetchMock).mock.calls;
    expect(calls.map(([url]) => String(url))).toEqual(["https://eventsdata.dot.pa.gov/liveEvents", "https://eventsdata.dot.pa.gov/winterConditions"]);
    expect(calls[0]?.[1]).toMatchObject({ redirect: "error", headers: { authorization: `Basic ${btoa("rider:pass")}` } });
  });

  it("is unavailable, not empty, when either half fails, and keeps its last answer ten minutes", async () => {
    let now = Date.parse("2026-08-20T20:00:00Z");
    let down = false;
    const good = answers({ Values: [EVENT] }, { Values: [] });
    const fetchMock = ((url: string) => down && url.endsWith("winterConditions") ? Promise.resolve(new Response("", { status: 401 })) : good(url)) as unknown as typeof fetch;
    const source = createRcrsSource({ ...login, fetch: fetchMock, now: () => now });
    expect((await source.snapshot(box, signal)).status).toBe("fresh");
    down = true;
    now += 2 * 60_000;
    expect(await source.snapshot(box, signal)).toMatchObject({ status: "stale", records: [{}, {}] });
    now += 20 * 60_000;
    expect(await source.snapshot(box, signal)).toMatchObject({ status: "unavailable", records: [], covered: [] });
  });

  it("warns a ride past the closure once, rejects nothing, and its silence is not 'open'", async () => {
    const evaluate = async (events: unknown) => {
      const coordinator = createRoadAuthorityCoordinator({
        sources: [createRcrsSource({ ...login, fetch: answers(events, { Values: [] }) })],
        now: () => "2026-08-21T12:00:00Z",
      });
      const line = [{ lat: 40.89, lon: -75.9 }, { lat: 40.93, lon: -75.9 }];
      return (await coordinator.assess(box, signal)).evaluate(line);
    };
    const closed = await evaluate({ Values: [EVENT] });
    expect(closed.failures).toEqual([]);
    expect(closed.warnings.map((warning) => warning.code)).toEqual(["road-closure-reported"]);
    const flood = await evaluate({ Values: [{ ...EVENT, EventType: "flooding", LaneStatus: "traffic disruption" }] });
    expect(flood.warnings.map((warning) => warning.code)).toEqual(["road-trouble-on-route"]);
    expect(rideTruth({ evidence: { closures: flood.evidence.closures }, warnings: flood.warnings }).map((line) => line.text)).toContain("Trouble was reported on a road on this route");
    const quiet = await evaluate({ Values: [] });
    expect(rideTruth({ evidence: { closures: quiet.evidence.closures } }).map((line) => line.text)).toContain("Only Pennsylvania's state roads were checked");
    expect(quiet.evidence.closures.status).toBe("unknown");
  });

  it("exists only with both halves of the login", () => {
    const ids = (env: Record<string, string>) => roadAuthoritySourcesFromEnv(env).map((source) => source.info.id);
    expect(ids({})).not.toContain("pa-rcrs");
    expect(ids({ PENNDOT_RCRS_USERNAME: "rider" })).not.toContain("pa-rcrs");
    expect(ids({ PENNDOT_RCRS_USERNAME: "rider", PENNDOT_RCRS_PASSWORD: "pass" })).toContain("pa-rcrs");
  });
});
