import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { parseCatalogEntry } from "@/application/explore/catalog";
import { GET as getIndex } from "@/app/api/route-library/[version]/index.json/route";
import { GET as getLines } from "@/app/api/route-library/[version]/lines/[state]/route";
import { decodeIndex, INDEX_FORMAT } from "@/application/route-library/index-codec";
import { parseGpx } from "@/infrastructure/import/gpx-parser";
import { libraryRideAsCatalogEntry } from "@/server/route-library/as-catalog-entry";
import { gpxResponse, indexResponse, linesResponse, manifestResponse, rideResponse } from "@/server/route-library/http";
import { packHasLine, packManifest, resetPackForTests } from "@/server/route-library/pack";

const FIXTURE = path.resolve(import.meta.dirname, "../../fixtures/route-library/pack.sqlite");
const work = mkdtempSync(path.join(tmpdir(), "route-library-http-"));

interface RideBody {
  readonly line?: string;
  readonly segments?: readonly string[];
  readonly credit: { readonly creditLine: string };
  readonly [key: string]: unknown;
}

function request(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/route-library/x", { headers });
}

beforeEach(() => {
  process.env["OGV_ROUTE_LIBRARY_PACK"] = FIXTURE;
  resetPackForTests();
});
afterEach(() => {
  delete process.env["OGV_ROUTE_LIBRARY_PACK"];
  resetPackForTests();
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function version(): Promise<string> {
  return ((await manifestResponse().json()) as { version: string }).version;
}

describe("the manifest", () => {
  it("answers with the counts and a five-minute cache", async () => {
    const response = manifestResponse();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("max-age=300");
    expect(await response.json()).toMatchObject({ rides: 14, located: 12, withLine: 11, removed: 1, polylinePrecision: 5, states: { PA: 4, NC: 2, TN: 2, NY: 1 } });
  });

  it("answers off with no pack configured, or a missing file, or a file that is not a pack", async () => {
    delete process.env["OGV_ROUTE_LIBRARY_PACK"];
    expect(await manifestResponse().json()).toEqual({ available: false });
    process.env["OGV_ROUTE_LIBRARY_PACK"] = "/nonexistent/pack.sqlite";
    expect(await manifestResponse().json()).toEqual({ available: false });
    process.env["OGV_ROUTE_LIBRARY_PACK"] = path.resolve(import.meta.dirname, "pack-build.test.ts");
    expect(await manifestResponse().json()).toEqual({ available: false });
    expect(packManifest()).toBeNull();
  });
});

describe("the index and the state lines", () => {
  it("returns JSON for the HTTP server to encode, cached for a year", async () => {
    const response = await getIndex(request({ "accept-encoding": "gzip" }), { params: Promise.resolve({ version: await version() }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const body = (await response.json()) as { rows: unknown[]; precision: number };
    expect(body.rows).toHaveLength(14);
    expect(body.precision).toBe(5);
  });

  it("serves the same index without gzip negotiation", async () => {
    const response = await getIndex(request(), { params: Promise.resolve({ version: await version() }) });
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(((await response.json()) as { rows: unknown[] }).rows).toHaveLength(14);
  });

  it("serves the same cards in compact form when requested", async () => {
    const current = await version();
    const compactRequest = new Request(`http://localhost/api/route-library/${current}/index.json?format=${INDEX_FORMAT}`);
    const response = await getIndex(compactRequest, { params: Promise.resolve({ version: current }) });
    const body: unknown = await response.json();
    expect(body).toHaveProperty("format", INDEX_FORMAT);
    expect(body).not.toHaveProperty("rows");
    const legacy = indexResponse(current);
    expect(response.headers.get("etag")).not.toBe(legacy.headers.get("etag"));
    expect(decodeIndex(body)).toEqual(await legacy.json());
  });

  it("answers 404 for a wrong version", async () => {
    expect(indexResponse("deadbeef0000").status).toBe(404);
    expect(linesResponse("deadbeef0000", "PA.json").status).toBe(404);
  });

  it("serves a state's lines as <ST>.json", async () => {
    const response = await getLines(request({ "accept-encoding": "gzip" }), { params: Promise.resolve({ version: await version(), state: "PA.json" }) });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: string; lines: [string, string][] };
    expect(body.state).toBe("PA");
    expect(body.lines).toHaveLength(4);
    expect(linesResponse(await version(), "ZZ.json").status).toBe(404);
    expect(linesResponse(await version(), "../index.json").status).toBe(404);
  });
});

describe("a ride", () => {
  it("returns the detail with its line and a one-hour cache keyed by the version", async () => {
    const response = rideResponse(request(), "nc-diamondback-loop");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("max-age=3600");
    expect(response.headers.get("etag")).toBe(`"${await version()}"`);
    const ride = (await response.json()) as RideBody;
    expect(ride).toMatchObject({ id: "nc-diamondback-loop", kind: "road", precision: 5, score: 5, states: ["NC", "TN"] });
    expect(typeof ride.line).toBe("string");
    expect(ride.credit.creditLine.length).toBeGreaterThan(5);
  });

  it("gives a bundle as separate segments", async () => {
    const ride = (await rideResponse(request(), "mi-orv-route-slc").json()) as RideBody;
    expect(ride.segments).toHaveLength(3);
    expect(ride.line).toBeUndefined();
  });

  it("answers 304 to a matching ETag, 404 to an unknown or malformed id", async () => {
    expect(rideResponse(request({ "if-none-match": `"${await version()}"` }), "nc-diamondback-loop").status).toBe(304);
    expect(rideResponse(request(), "no-such-ride").status).toBe(404);
    expect(rideResponse(request(), "../../etc").status).toBe(404);
  });
});

describe("a removed ride", () => {
  it("answers 410 with the removal sentence, date and reason, and never caches it as live", async () => {
    const response = rideResponse(request(), "pa-old-mill-road");
    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      error: "This ride was removed from the library.",
      id: "pa-old-mill-road",
      removedAt: "2026-11-01T09:00:00Z",
      reason: "The source withdrew this listing.",
    });
  });

  it("answers 410 for the GPX too, not a bare 404", () => {
    expect(gpxResponse("pa-old-mill-road").status).toBe(410);
  });

  it("still answers 404 for an id that was never in the library", () => {
    expect(rideResponse(request(), "never-existed").status).toBe(404);
    expect(gpxResponse("never-existed").status).toBe(404);
  });

  it("does not send a 304 to an old ETag for a removed ride", () => {
    const response = rideResponse(request({ "if-none-match": `"${packManifest()?.version}"` }), "pa-old-mill-road");
    expect(response.status).toBe(410);
  });
});

describe("a pack from before tombstones", () => {
  it("still serves rides and answers a plain 404 for an unknown id (rollback safety)", async () => {
    const old = path.join(work, "schema-1.sqlite");
    copyFileSync(FIXTURE, old);
    const database = new DatabaseSync(old);
    database.exec("DROP TABLE tombstone");
    database.close();

    process.env["OGV_ROUTE_LIBRARY_PACK"] = old;
    resetPackForTests();
    const manifest = (await manifestResponse().json()) as { rides: number; removed: number };
    expect(manifest.rides).toBe(14);
    expect(manifest.removed).toBe(0);
    expect(rideResponse(request(), "nc-diamondback-loop").status).toBe(200);
    expect(rideResponse(request(), "pa-old-mill-road").status).toBe(404);
  });
});

describe("the GPX", () => {
  it("is written from the stored line with the credit, and opens in the app's own importer", async () => {
    const response = gpxResponse("nc-diamondback-loop");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/gpx+xml");
    expect(response.headers.get("cache-control")).toContain("max-age=3600");
    const xml = await response.text();
    expect(xml).toContain("Route by ");
    expect(xml).toContain("Not checked against today's roads");
    const parsed = parseGpx(xml);
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0]!.segments[0]!.length).toBeGreaterThan(20);
    expect(parsed.sourceDescription).toContain("BestBikingRoads");
  });

  it("keeps a bundle's segments apart", async () => {
    const parsed = parseGpx(await gpxResponse("mi-orv-route-slc").text());
    expect(parsed.tracks[0]!.segments).toHaveLength(3);
  });

  it("answers 403 with the source link for a link-only source", async () => {
    const response = gpxResponse("az-arizona-bdr");
    expect(response.status).toBe(403);
    const body = (await response.json()) as { sourceUrl: string; sourceName: string };
    expect(body.sourceUrl).toMatch(/^https:\/\//);
    expect(body.sourceName).toBeTruthy();
    expect(response.headers.get("link")).toContain(body.sourceUrl);
  });

  it("answers 403 with the source link for a ride that has no track at all", async () => {
    expect(gpxResponse("ok-white-water-orv-area").status).toBe(403);
    expect(gpxResponse("not-a-ride").status).toBe(404);
  });
});

describe("a library ride as a catalog entry", () => {
  it("carries the credit, the source name and honest provenance, and marks itself a reference track", () => {
    const entry = libraryRideAsCatalogEntry("pa-us-220-pennsdale-athens")!;
    expect(entry).toMatchObject({
      id: "pa-us-220-pennsdale-athens",
      source: "catalog",
      provenance: "BestBikingRoads",
      referenceTrack: true,
      region: "Pennsylvania",
    });
    expect(entry.provenanceDetail).toBe("Source track from BestBikingRoads (2010). Not checked against today's roads, closures or surface.");
    expect(entry.credit?.sourceUrl).toMatch(/^https:\/\//);
    expect(entry.geometry.length).toBeGreaterThan(20);
    expect(entry.surfaceSummary).toBe("Paved");
    expect(entry.distanceKm).toBeGreaterThan(100);
  });

  it("says 'undated' when the track has no year, and names a multi-state ride's states", () => {
    const entry = libraryRideAsCatalogEntry("tx-lovelady-loop")!;
    expect(entry.provenanceDetail).toContain("(undated)");
    expect(entry.surfaceSummary).toBeUndefined();
    expect(libraryRideAsCatalogEntry("nc-diamondback-loop")!.region).toBe("North Carolina, Tennessee");
  });

  it("gives empty geometry for a rough track, a trail bundle and a ride with no line", () => {
    expect(libraryRideAsCatalogEntry("al-the-heart-run")!.geometry).toEqual([]);
    expect(libraryRideAsCatalogEntry("mi-orv-route-slc")!.geometry).toEqual([]);
    expect(libraryRideAsCatalogEntry("az-arizona-bdr")!.geometry).toEqual([]);
    expect(libraryRideAsCatalogEntry("ok-white-water-orv-area")!.geometry).toEqual([]);
  });

  it("survives the catalog parser with its reference flag", () => {
    const entry = libraryRideAsCatalogEntry("nc-cherohala-skyway")!;
    const parsed = parseCatalogEntry(JSON.parse(JSON.stringify(entry)));
    expect(parsed?.referenceTrack).toBe(true);
    expect(parsed?.credit?.sourceName).toBe("MotoCurve");
  });

  it("carries a trip's sections, stops and quoted facts to the ride page (L7)", () => {
    const bdr = libraryRideAsCatalogEntry("az-arizona-bdr")!;
    expect(bdr.libraryDetail).toMatchObject({
      kind: "trip",
      sections: [
        "Section 1: Mexico border to Benson (128 mi)",
        "Section 2: Benson to Globe (127 mi)",
        "Section 3: Globe to Young (86 mi)",
        "Section 4: Young to Winona (135 mi)",
        "Section 5: Winona to Cameron (123 mi)",
        "Section 6: Cameron to Utah border (151 mi)",
      ],
      place: null,
      stops: { fuel: [], camping: [] },
    });
    expect(bdr.libraryDetail?.facts.permits.value).toContain("Navajo Nation permit");
    expect(bdr.libraryDetail?.facts.season.value).toBe("May, June, September, October");
    // A single track name is the file's name, not a section.
    expect(libraryRideAsCatalogEntry("ca-fort-bragg-to-medford")!.libraryDetail?.sections).toBeNull();
    // Real stops stay real stops, with their source address.
    expect(libraryRideAsCatalogEntry("nc-cherohala-skyway")!.libraryDetail?.stops.fuel).toHaveLength(2);
  });

  it("gives a trail area a place to ride to, with its permit and season (L8)", () => {
    const area = libraryRideAsCatalogEntry("mi-orv-route-slc")!;
    expect(area.geometry).toEqual([]);
    expect(area.libraryDetail).toMatchObject({
      kind: "area",
      sections: null,
      place: { precision: "area" },
      facts: {
        legal: { value: "designated-ohv" },
        season: { value: null, quote: null, source: null },
      },
    });
    expect(area.libraryDetail?.place?.lat).toBeCloseTo(46.04, 1);
    expect(area.libraryDetail?.place?.lon).toBeCloseTo(-88.33, 1);
    expect(area.libraryDetail?.facts.permits.value).toContain("Michigan DNR ORV license");
    const noPin = libraryRideAsCatalogEntry("ok-white-water-orv-area")!;
    expect(noPin.libraryDetail?.place).toBeNull();
  });

  it("survives the catalog parser with every trip and area field, and rejects a bad one", () => {
    const area = libraryRideAsCatalogEntry("mi-orv-route-slc")!;
    const parsed = parseCatalogEntry(JSON.parse(JSON.stringify(area)));
    expect(parsed?.libraryDetail?.kind).toBe("area");
    expect(parsed?.libraryDetail?.facts.permits.value).toContain("Michigan DNR ORV license");
    expect(parsed?.libraryDetail?.place?.precision).toBe("area");

    const broken = JSON.parse(JSON.stringify(area)) as Record<string, unknown>;
    const block = broken["libraryDetail"] as Record<string, unknown>;
    block["kind"] = "monument";
    expect(parseCatalogEntry(broken)?.libraryDetail).toBeUndefined();

    const badStop = JSON.parse(JSON.stringify(area)) as Record<string, unknown>;
    const badBlock = badStop["libraryDetail"] as Record<string, unknown>;
    (badBlock["stops"] as Record<string, unknown>)["fuel"] = "Somewhere";
    expect(parseCatalogEntry(badStop)?.libraryDetail).toBeUndefined();
  });

  it("is null for an unknown ride and when no pack is configured", () => {
    expect(libraryRideAsCatalogEntry("no-such-ride")).toBeNull();
    delete process.env["OGV_ROUTE_LIBRARY_PACK"];
    expect(libraryRideAsCatalogEntry("nc-cherohala-skyway")).toBeNull();
  });
});

describe("whether a line is already public", () => {
  it("knows a library ride's own line, and no other", () => {
    const line = libraryRideAsCatalogEntry("nc-cherohala-skyway")!.geometry;
    expect(line.length).toBeGreaterThan(2);
    expect(packHasLine(line)).toBe(true);
    expect(packHasLine(line.slice(1))).toBe(false);
    expect(packHasLine([{ lon: -105.2, lat: 39.7 }, ...line])).toBe(false);
    expect(packHasLine([])).toBe(false);
  });

  it("says no when there is no library", () => {
    const line = libraryRideAsCatalogEntry("nc-cherohala-skyway")!.geometry;
    delete process.env["OGV_ROUTE_LIBRARY_PACK"];
    expect(packHasLine(line)).toBe(false);
  });
});

describe("reopening", () => {
  it("reads the environment each time, so unsetting it turns the library off", async () => {
    expect(manifestResponse().status).toBe(200);
    delete process.env["OGV_ROUTE_LIBRARY_PACK"];
    expect(await manifestResponse().json()).toEqual({ available: false });
    process.env["OGV_ROUTE_LIBRARY_PACK"] = FIXTURE;
    expect(manifestResponse().status).toBe(200);
    expect(await version()).toMatch(/^[0-9a-f]{12}$/);
  });
});
