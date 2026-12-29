import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { findTrees, packTrees } from "@/server/trees/find-trees";
import { handleRideTrees } from "@/server/trees/handler";
import { fileOf, readHeader, type Heights } from "@/server/trees/height-map";

const SIDE = 540;
const heights = (crowns: readonly (readonly [number, number, number, number])[]): Heights => {
  const metres = new Uint8Array(SIDE * SIDE);
  for (const [column, row, tall, wide] of crowns) {
    for (let y = -wide; y <= wide; y += 1) for (let x = -wide; x <= wide; x += 1) {
      const away = Math.hypot(x, y) / wide;
      if (away < 1) metres[(row + y) * SIDE + column + x] = Math.max(metres[(row + y) * SIDE + column + x]!, Math.round(tall * Math.sqrt(1 - away * away)));
    }
  }
  return { metres, width: SIDE, height: SIDE, left: 14, top: 14 };
};

describe("single trees out of the height map", () => {
  it("finds each crown once, at its own place, height and width", () => {
    const trees = findTrees(heights([[114, 214, 16, 6], [314, 214, 8, 3]]), 0.9);
    expect(trees).toHaveLength(2);
    const [big, small] = trees;
    expect(big!.x).toBeCloseTo(100.5 / 512, 2);
    expect(big!.y).toBeCloseTo(200.5 / 512, 2);
    expect(big!.height).toBeGreaterThan(13);
    expect(big!.radius).toBeGreaterThan(small!.radius * 1.5);
  });

  it("fills a closed wood, and finds nothing on open ground or a low hedge", () => {
    const wood = heights([]);
    wood.metres.fill(12);
    expect(findTrees(wood, 0.9).length).toBeGreaterThan(600);
    wood.metres.fill(2);
    expect(findTrees(wood, 0.9)).toHaveLength(0);
  });

  it("leaves a tree over the edge to the next square", () => {
    expect(findTrees(heights([[6, 200, 12, 5]]), 0.9)).toHaveLength(0);
  });

  it("packs a tree in six bytes", () => {
    const view = new DataView(packTrees([{ x: 0.5, y: 0.25, height: 12, radius: 4 }]).buffer);
    expect([view.getUint16(0, true), view.getUint16(2, true), view.getUint8(4), view.getUint8(5)]).toEqual([32_768, 16_384, 60, 80]);
  });
});

/** A height map file as the shelf packs it: every row the same line, deflated as differences. */
function shelf(line: Uint8Array): (url: string, init?: RequestInit) => Promise<Response> {
  const packed = deflateSync(line);
  const [counts, offsets, data] = [4_096, 4_096 + 65_536 * 8, 4_096 + 65_536 * 16];
  const header = Buffer.alloc(2_048);
  header.write("II", 0, "latin1"); header.writeUInt16LE(43, 2); header.writeBigUInt64LE(16n, 8);
  const tags = [[256, 65_536], [258, 8], [259, 8], [273, offsets], [278, 1], [279, counts], [317, 2]] as const;
  header.writeBigUInt64LE(BigInt(tags.length), 16);
  tags.forEach(([tag, value], nth) => { header.writeUInt16LE(tag, 24 + nth * 20); header.writeBigUInt64LE(BigInt(value), 36 + nth * 20); });
  const eight = (from: number, length: number, value: (row: number) => number): Buffer => {
    const out = Buffer.alloc(length);
    for (let at = 0; at < length; at += 8) out.writeBigUInt64LE(BigInt(value((from + at) / 8)), at);
    return out;
  };
  return async (_url, init) => {
    const [from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("range") ?? "")!.slice(1).map(Number) as [number, number];
    const length = to - from + 1;
    const body = from < 2_048 ? header.subarray(from, to + 1)
      : from < offsets ? eight(from - counts, length, () => packed.length)
        : from < data ? eight(from - offsets, length, (row) => data + row * packed.length)
          : Buffer.concat(Array.from({ length: length / packed.length }, () => packed));
    return new Response(new Uint8Array(body), { status: 206 });
  };
}

describe("GET /api/ride-trees", () => {
  const ask = (query: string, reach: unknown) => handleRideTrees(new Request(`https://ride.test/api/ride-trees?${query}`), reach as typeof fetch);

  it("reads the square it was asked for", async () => {
    // Twelve metres high over the file's first square, bare after it.
    const line = new Uint8Array(65_536);
    line[0] = 12; line[400] = 244;
    const answer = await ask("x=18432&y=24576", shelf(line));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toContain("max-age");
    const view = new DataView(await answer.arrayBuffer());
    const across = Array.from({ length: view.byteLength / 6 }, (_, nth) => view.getUint16(nth * 6, true) / 65_536);
    expect(across.length).toBeGreaterThan(400);
    expect(Math.max(...across)).toBeLessThan(401 / 512);
  });

  it("has no trees where nothing was measured, and says so when it could not read", async () => {
    const none = await ask("x=1&y=30000", async () => new Response(null, { status: 404 }));
    expect([none.status, (await none.arrayBuffer()).byteLength]).toEqual([200, 0]);
    expect((await ask("x=2&y=2", async () => { throw new Error("no signal"); })).status).toBe(503);
    expect((await ask("x=2&y=2", async () => new Response(null, { status: 500 }))).status).toBe(503);
    // Turned away is not "no trees here": that answer would be kept for a month.
    expect((await ask("x=2&y=2", async () => new Response(null, { status: 403 }))).status).toBe(503);
    expect((await ask("x=300&y=30000", shelf(new Uint8Array(300)))).status).toBe(503);
  });

  it("refuses what is not a square", async () => {
    for (const query of ["", "x=1", "x=-1&y=2", "x=65536&y=1", "x=1.5&y=1"]) expect((await ask(query, async () => new Response())).status, query).toBe(400);
  });

  it("names the file of a square, and turns down one packed another way", () => {
    expect(fileOf(19_094, 24_768)).toBe("032010103");
    expect(readHeader(Buffer.from("MM not this one, no, not at all"))).toBeNull();
  });
});
