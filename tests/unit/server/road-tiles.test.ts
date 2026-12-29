import { copyFileSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { ROADS_BOX, ownRoadTileUrl, tileInside } from "@/application/map/road-tiles";
import { tileAt } from "@/application/offline/ride-pack";
import { handleRoadTile } from "@/server/maps/road-tiles";

const fixtures = join(process.cwd(), "tests/fixtures/basemap");
const root = mkdtempSync(join(tmpdir(), "og-roads-"));
copyFileSync(join(fixtures, readdirSync(fixtures).find((file) => file.endsWith(".pmtiles"))!), join(root, "20261229.pmtiles"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const deps = { root, limiter: { check: () => null } };
const OFM = "20261227_080001_pt";
const ask = (query = `?else=${OFM}`) => new Request(`http://ogv.test/api/map-tiles/roads${query}`);
const at = (z: number, lon: number, lat: number, version = "20261229") => {
  const tile = tileAt({ lon, lat }, z);
  return { version, z: String(tile.z), x: String(tile.x), y: String(tile.y) };
};
const INSIDE = [-75.4375, 40.1375] as const;

describe("our road tile handler", () => {
  it("serves our tile, to be kept for a year", async () => {
    const response = await handleRoadTile(ask(), at(14, ...INSIDE), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("immutable");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(1_000);
  });

  it.runIf(process.platform === "linux")("lets go of a build that was deleted, asked for again or not", async () => {
    const holds = (name: string) => readdirSync("/proc/self/fd").some((fd) => { try { return readlinkSync(`/proc/self/fd/${fd}`).startsWith(join(root, name)); } catch { return false; } });
    const source = join(root, "20261229.pmtiles");
    for (const version of ["asked", "forgotten"]) {
      copyFileSync(source, join(root, `${version}.pmtiles`));
      expect((await handleRoadTile(ask(), at(14, ...INSIDE, version), deps)).status).toBe(200);
      expect(holds(`${version}.pmtiles`)).toBe(true);
    }
    rmSync(join(root, "asked.pmtiles"));
    rmSync(join(root, "forgotten.pmtiles"));
    expect((await handleRoadTile(ask(), at(14, ...INSIDE, "asked"), deps)).status).toBe(307);
    copyFileSync(source, join(root, "next.pmtiles"));
    await handleRoadTile(ask(), at(14, ...INSIDE, "next"), deps);
    await expect.poll(() => holds("asked.pmtiles") || holds("forgotten.pmtiles")).toBe(false);
  });

  it.each([
    ["a tile we did not build", at(14, -77.89, 40.72)],
    ["a build we do not have", at(14, ...INSIDE, "20200101")],
    ["a tile wider than the build", at(5, ...INSIDE)],
  ])("sends the phone to OpenFreeMap for %s, and keeps nothing", async (_, params) => {
    const response = await handleRoadTile(ask(), params, deps);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`https://tiles.openfreemap.org/planet/${OFM}/${params.z}/${params.x}/${params.y}.pbf`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("never sends anyone to an address the caller made up", async () => {
    for (const query of ["", "?else=https://example.com", "?else=../../x"]) {
      expect((await handleRoadTile(ask(query), at(14, -77.89, 40.72), deps)).status).toBe(404);
    }
  });

  it("refuses what is not a tile or not a build's name", async () => {
    expect((await handleRoadTile(ask(), { version: "20261229", z: "3", x: "8", y: "0" }, deps)).status).toBe(400);
    expect((await handleRoadTile(ask(), { version: "../secret", z: "3", x: "0", y: "0" }, deps)).status).toBe(400);
  });
});

describe("a build kept at a web address", () => {
  const bytes = readFileSync(join(root, "20261229.pmtiles"));
  const asked: string[] = [];
  const servers: Server[] = [];
  const serve = async (answers: boolean): Promise<string> => {
    const server = createServer((request, response) => {
      asked.push(request.url ?? "");
      if (!answers) return;
      const [from, to] = /bytes=(\d+)-(\d+)/.exec(request.headers.range ?? "")!.slice(1).map(Number) as [number, number];
      const part = bytes.subarray(from, to + 1);
      response.writeHead(206, { "content-range": `bytes ${from}-${from + part.length - 1}/${bytes.length}`, "content-length": part.length });
      response.end(part);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/files/roads`;
  };
  afterAll(() => servers.forEach((server) => { server.closeAllConnections(); server.close(); }));

  it("gives the same tile as the file on disk", async () => {
    const far = await serve(true);
    const [web, disk] = await Promise.all([handleRoadTile(ask(), at(14, ...INSIDE), { ...deps, root: far }), handleRoadTile(ask(), at(14, ...INSIDE), deps)]);
    expect(web.status).toBe(200);
    expect(Buffer.from(await web.arrayBuffer())).toEqual(Buffer.from(await disk.arrayBuffer()));
    expect(asked[0]).toBe("/files/roads/20261229.pmtiles");
  });

  it("hands over to OpenFreeMap when the address hangs, then leaves it alone", async () => {
    const dead = await serve(false);
    const gone = { ...deps, root: dead, waitMs: 100 };
    expect((await handleRoadTile(ask(), at(14, ...INSIDE), gone)).status).toBe(307);
    const after = asked.length;
    expect((await handleRoadTile(ask(), at(14, ...INSIDE), gone)).status).toBe(307);
    expect(asked.length).toBe(after);
  });
});

describe("which road tiles are ours", () => {
  const ours = "https://ogv.test/api/map-tiles/roads/20261229";
  const theirs = (z: number, lon: number, lat: number) => {
    const tile = tileAt({ lon, lat }, z);
    return `https://tiles.openfreemap.org/planet/${OFM}/${tile.z}/${tile.x}/${tile.y}.pbf`;
  };

  it("takes ours inside the riding area and theirs outside it or too wide for it", () => {
    const tile = tileAt({ lon: -75.73, lat: 40.87 }, 14);
    expect(ownRoadTileUrl(theirs(14, -75.73, 40.87), ours)).toBe(`${ours}/14/${tile.x}/${tile.y}?else=${OFM}`);
    for (const url of [theirs(14, -84, 39), theirs(5, -75.73, 40.87), "https://tiles.openfreemap.org/styles/liberty", "https://tiles.openfreemap.org/natural_earth/ne2sr/5/9/11.png"]) {
      expect(ownRoadTileUrl(url, ours)).toBe(url);
    }
  });

  it("covers exactly the box the builder is given", () => {
    const env = readFileSync(join(process.cwd(), "infra/maps/regions/riding-area.env"), "utf8");
    const value = (name: string) => Number(new RegExp(`^${name}=(.+)$`, "m").exec(env)?.[1]);
    expect(ROADS_BOX).toEqual({ west: value("BBOX_WEST"), south: value("BBOX_SOUTH"), east: value("BBOX_EAST"), north: value("BBOX_NORTH") });
    expect(tileInside(ROADS_BOX, 0, 0, 0)).toBe(false);
  });
});
