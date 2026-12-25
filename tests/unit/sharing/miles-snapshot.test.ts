import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildShareSnapshot, serializeShareSnapshot } from "@/domain/sharing/snapshot";
import type { ShareSource } from "@/domain/sharing/types";
import { handlePublishShare } from "@/server/sharing/public-share-handler";
import { SQLitePublicShareStore } from "@/server/sharing/public-share-store";

const LINE = Array.from({ length: 50 }, (_, index) => ({ lon: -76 + index * 0.001, lat: 40.6, observedAt: "2026-12-24T12:00:00Z", speedMps: 20 }));
const source: ShareSource = {
  sourceRevision: 0, title: "Mountain Rd", route: { segments: [LINE] }, summary: null, surface: { preference: "mixed", unknownSurfacePolicy: "allow-with-warning" },
  provenance: "recorded", authorPseudonym: null, miles: true,
};
const NOTHING_HIDDEN = { hideStart: false, hideFinish: false, trimMetersFromEnds: 0, blurCoordinates: false };
const send = async (snapshot: unknown, token: string): Promise<{ status: number; stored: string }> => {
  const store = new SQLitePublicShareStore(join(mkdtempSync(join(tmpdir(), "og-miles-")), "shares.sqlite"));
  const response = await handlePublishShare(new Request("https://og.test/api/shares", { method: "POST", headers: { origin: "https://og.test", host: "og.test", "x-forwarded-proto": "https", "content-type": "application/json" },
    body: JSON.stringify({ shareId: `share_${"1".repeat(8)}-1111-1111-1111-${"1".repeat(12)}`, token, state: "active", snapshot }) }), store);
  const found = store.resolve(token);
  return { status: response.status, stored: found.state === "active" ? found.output : "" };
};

describe("a stretch of road that is shared", () => {
  it("says what it is, all the way to the friend's page, with no time and no speed in it", async () => {
    const snapshot = buildShareSnapshot(source, NOTHING_HIDDEN);
    expect(snapshot).toMatchObject({ miles: true, rideDurationSeconds: null, rideDistanceMeters: null, author: null });
    const { status, stored } = await send(JSON.parse(serializeShareSnapshot(snapshot)), "a".repeat(64));
    expect(status).toBe(201);
    expect(JSON.parse(stored)).toMatchObject({ miles: true, title: "Mountain Rd" });
    expect(stored).not.toMatch(/observedAt|speed|2026/);
  });

  it("is refused when that mark is anything else, and a whole ride carries no mark", async () => {
    const { miles: _miles, ...ride } = source;
    void _miles;
    const whole = buildShareSnapshot(ride, NOTHING_HIDDEN);
    expect("miles" in whole).toBe(false);
    expect((await send({ ...JSON.parse(serializeShareSnapshot(whole)), miles: "yes" }, "b".repeat(64))).status).toBe(400);
  });
});
