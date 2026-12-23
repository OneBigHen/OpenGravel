import { describe, expect, it } from "vitest";

import { defaultPrivacyTrim, isBlurredRoute } from "@/domain/sharing/privacy";
import { buildShareSnapshot } from "@/domain/sharing/snapshot";
import type { ShareSource } from "@/domain/sharing/types";
import { shareMetadata } from "@/server/sharing/share-metadata";

const HOME = { lon: -75.4, lat: 40.1 };
const source: ShareSource = {
  sourceRevision: 1, title: "Hawk Mountain", provenance: "new", authorPseudonym: null,
  route: { segments: [[HOME, { lon: -75.4, lat: 40.2 }, { lon: -75.4, lat: 40.3 }]] },
  summary: { distanceMeters: 80_467, durationSeconds: 7_200 },
  surface: { preference: "mixed", unknownSurfacePolicy: "allow-with-warning" },
};

describe("a shared ride's link preview", () => {
  it("says which ride it is, how far and how long, over its own map", () => {
    const meta = shareMetadata(buildShareSnapshot(source, defaultPrivacyTrim()), "pk.test");
    expect(meta.title).toBe("Hawk Mountain · 50 mi · OpenGravel");
    expect(meta.description).toContain("2 h");
    expect((meta.openGraph?.images as readonly { url: string }[])[0]?.url).toContain("api.mapbox.com/styles/v1/mapbox/outdoors-v12/static/");
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.referrer).toBe("no-referrer");
  });

  it("draws only the shared line: a hidden start is not in the picture's address", () => {
    const shown = shareMetadata(buildShareSnapshot(source, { ...defaultPrivacyTrim(), hideStart: false, hideFinish: false, blurCoordinates: false }), "pk.test");
    const hidden = shareMetadata(buildShareSnapshot(source, defaultPrivacyTrim()), "pk.test");
    const address = (meta: typeof shown): string => (meta.openGraph?.images as readonly { url: string }[])[0]!.url;
    // The encoded line begins with its first point: 40.1, -75.4.
    const first = encodeURIComponent("_qosF");
    expect(address(hidden).split("-0.95(")[1]!.slice(0, 12)).not.toBe(address(shown).split("-0.95(")[1]!.slice(0, 12));
    expect(address(hidden)).not.toContain(`(${first}`);
  });

  it("can tell a blurred line from an exact one, so the page can warn", () => {
    const exact = { ...source, route: { segments: [[{ lon: -75.41234, lat: 40.10001 }, { lon: -75.40987, lat: 40.20444 }, { lon: -75.4, lat: 40.3 }]] } };
    expect(isBlurredRoute(buildShareSnapshot(exact, defaultPrivacyTrim()).route)).toBe(true);
    expect(isBlurredRoute(buildShareSnapshot(exact, { ...defaultPrivacyTrim(), blurCoordinates: false }).route)).toBe(false);
  });

  it("names whose route it is, and tells nothing about a removed link", () => {
    const credited = { ...source, credit: { author: "Bobby Brown", sourceName: "PA Adventure Bike Rides" } };
    expect(shareMetadata(buildShareSnapshot(credited, defaultPrivacyTrim()), undefined).description).toContain("Bobby Brown");
    const gone = shareMetadata(null, "pk.test");
    expect(gone.openGraph).toBeUndefined();
    expect(gone.robots).toEqual({ index: false, follow: false });
  });
});
