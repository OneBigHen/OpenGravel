import { afterEach, describe, expect, it, vi } from "vitest";

import type { LibraryExploreRide } from "@/application/library/library-service";
import { passportTracesFrom } from "@/application/passport/device-traces";
import { lastKnownPlace } from "@/ui/passport/passport-data";
import { plannedStampLine, rideStampsLine, stampCount } from "@/ui/passport/stamp-words";
import { passportPlacesFromIndex } from "@/server/passport/handler";

const INDEX = passportPlacesFromIndex({
  places: [
    { id: "osm:w1", name: "Knecht's Covered Bridge", c: ["bridge"], at: [-75.3, 40.5] },
    { id: "osm:n3", name: "Hawk Falls", c: ["waterfall"], at: [-75.3, 40.52] },
  ],
})!;

function ride(rideId: string, type: string, riddenAt: string | undefined, geometry = [{ lon: -75.3, lat: 40.49 }, { lon: -75.3, lat: 40.5 }, { lon: -75.3, lat: 40.51 }]): LibraryExploreRide {
  return {
    summary: { rideId, title: `Ride ${rideId}` },
    document: { provenance: { type } },
    geometry,
    ...(riddenAt === undefined ? {} : { riddenAt }),
  } as unknown as LibraryExploreRide;
}

afterEach(() => vi.unstubAllGlobals());

function stubPlaces(body: unknown, ok = true): void {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 })));
}

describe("passportTracesFrom", () => {
  it("keeps only recordings with a real end time and a line", () => {
    const traces = passportTracesFrom([
      ride("a", "recorded", "2026-06-01T12:00:00Z"),
      ride("b", "import", "2026-06-01T12:00:00Z"),
      ride("c", "recorded", undefined),
      ride("d", "recorded", "2026-06-01T12:00:00Z", []),
    ]);
    expect(traces.map((trace) => trace.rideId)).toEqual(["a"]);
    expect(traces[0]!.name).toBe("Ride a");
  });

  it("finds where the rider last was from the newest recording's start", () => {
    const traces = passportTracesFrom([
      ride("old", "recorded", "2026-05-01T12:00:00Z", [{ lon: -70, lat: 40 }, { lon: -70, lat: 40.01 }]),
      ride("new", "recorded", "2026-06-01T12:00:00Z", [{ lon: -75, lat: 41 }, { lon: -75, lat: 41.01 }]),
    ]);
    expect(lastKnownPlace(traces)).toEqual({ lon: -75, lat: 41 });
    expect(lastKnownPlace([])).toBeNull();
  });
});

describe("the sentences", () => {
  it("says how many stamps in plain words", () => {
    expect(stampCount(1)).toBe("1 stamp");
    expect(stampCount(12)).toBe("12 stamps");
    expect(plannedStampLine([])).toBeNull();
    expect(plannedStampLine([{ name: "Knecht's Covered Bridge" }, { name: "Hawk Mountain overlook" }]))
      .toBe("Passport: 2 new stamps on this ride · Knecht's Covered Bridge, Hawk Mountain overlook");
    expect(plannedStampLine([{ name: "A" }])).toBe("Passport: 1 new stamp on this ride · A");
    expect(plannedStampLine([{ name: "A" }, { name: "B" }, { name: "C" }])).toContain("A, B and 1 more");
    expect(rideStampsLine([])).toBeNull();
    expect(rideStampsLine([{ name: "A" }])).toBe("New stamps on this ride: A");
  });
});

describe("readPassport", () => {
  it("matches this device's recordings to the served places", async () => {
    stubPlaces(INDEX);
    const { readPassport: read } = await import("@/ui/passport/passport-data");
    const result = await read({ listExploreRides: async () => [ride("a", "recorded", "2026-06-01T12:00:00Z")] });
    expect(result.status).toBe("ready");
    if (result.status === "ready") expect(result.snapshot.stamps.map((stamp) => [stamp.placeId, stamp.rideId])).toEqual([["osm:w1", "a"]]);
  });

  it("says so, instead of showing an empty passport, when the places did not load", async () => {
    stubPlaces({ status: "unavailable", reason: "x" });
    const { readPassport: read } = await import("@/ui/passport/passport-data");
    expect((await read({ listExploreRides: async () => [] })).status).toBe("places-unavailable");
  });

  it("says so when this device's rides could not be read", async () => {
    stubPlaces(INDEX);
    const { readPassport: read } = await import("@/ui/passport/passport-data");
    expect((await read({ listExploreRides: async () => { throw new Error("blocked"); } })).status).toBe("rides-unavailable");
    expect((await read({})).status).toBe("rides-unavailable");
  });
});

describe("passportAlongLine", () => {
  const line = [{ lon: -75.3, lat: 40.49 }, { lon: -75.3, lat: 40.53 }];

  it("splits a planned line into new and already stamped places", async () => {
    stubPlaces(INDEX);
    const { passportAlongLine: along } = await import("@/ui/passport/passport-data");
    const library = { listExploreRides: vi.fn(async () => [ride("a", "recorded", "2026-06-01T12:00:00Z", [{ lon: -75.3, lat: 40.49 }, { lon: -75.3, lat: 40.5 }, { lon: -75.3, lat: 40.505 }])]) };
    const result = await along(library, line);
    expect(result?.fresh.map((place) => place.id)).toEqual(["osm:n3"]);
    expect(result?.stamped.map((place) => place.id)).toEqual(["osm:w1"]);
  });

  it("draws nothing when the places or this device cannot be read", async () => {
    stubPlaces({ status: "unavailable" });
    const { passportAlongLine: along } = await import("@/ui/passport/passport-data");
    expect(await along({ listExploreRides: async () => [] }, line)).toBeNull();
    stubPlaces(INDEX);
    const again = await import("@/ui/passport/passport-data");
    expect(await again.passportAlongLine({ listExploreRides: async () => { throw new Error("x"); } }, line)).toBeNull();
    expect(await again.passportAlongLine(undefined, line)).toBeNull();
  });

  it("does not read the device when the line passes nothing", async () => {
    stubPlaces(INDEX);
    const { passportAlongLine: along } = await import("@/ui/passport/passport-data");
    const listExploreRides = vi.fn(async () => []);
    const result = await along({ listExploreRides }, [{ lon: -70, lat: 40 }, { lon: -70, lat: 40.1 }]);
    expect(result).toEqual({ fresh: [], stamped: [] });
    expect(listExploreRides).not.toHaveBeenCalled();
  });
});
