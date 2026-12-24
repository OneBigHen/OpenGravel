import { describe, expect, it, vi } from "vitest";
import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { createLiveSuggestionQuery } from "@/application/free-ride/live-suggestion-query";
import type { InfoFeature } from "@/application/map-layers";
import { createRideDocument } from "@/domain/ride/create";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";

const document = createRideDocument({ now: "2026-09-22T12:00:00.000Z" });
const navigation: SessionNavigationState = {
  sessionId: "sess_live" as SessionNavigationState["sessionId"],
  activity: "free", resumeActivity: null, startedAt: "2026-09-22T12:00:00.000Z",
  endedAt: null, endReason: null,
  plan: { rideId: document.rideId, rideRevision: document.revision, route: null },
  recordingId: null, aheadGuidanceSuspended: false, instruction: null, offRouteState: null,
  nextStopId: null, completedStopIds: [], remainingStopIds: [],
  position: { coordinate: { lon: -77, lat: 40 }, observedAt: "2026-09-22T12:00:00.000Z", ageMs: 0,
    accuracyMeters: 8, headingDegrees: 90, speedMps: 12, quality: "fresh-good" },
};

describe("createLiveSuggestionQuery", () => {
  it("plans only for the current document revision and persists a route handle", async () => {
    const geometry = createMemoryGeometryStore();
    let request: ProviderRouteRequest | null = null;
    const provider = {
      id: "api", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
      beginAttempt: vi.fn(),
      candidates: vi.fn(async (next: ProviderRouteRequest) => {
        request = next;
        return { candidates: [{
          providerId: "api", profile: "motorcycle", geometry: [
            { lon: -77, lat: 40 }, { lon: -76.999, lat: 40 }, { lon: -76.99, lat: 40 },
          ], distanceMeters: 900, durationSeconds: 240,
          instructions: [
            {
              text: "Continue",
              type: "continue",
              maneuver: "straight" as const,
              geometryIndex: 0,
              distanceMeters: 85,
              durationSeconds: 20,
              roadName: "Current Road",
            },
            {
              text: "Turn onto Old Mill Road",
              type: "turn",
              maneuver: "right" as const,
              geometryIndex: 1,
              distanceMeters: 815,
              durationSeconds: 220,
              roadName: "Old Mill Road",
            },
          ],
        }] };
      }),
    };
    const query = createLiveSuggestionQuery({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
      geometry,
      provider,
      rideHistory: async () => [{
        geometry: [{ lon: -77, lat: 40 }, { lon: -76.999, lat: 40 }],
        riddenAt: "2026-08-01T12:00:00.000Z",
      }],
      now: () => "2026-09-22T12:00:01.000Z",
    });

    const candidates = await query.propose(navigation, new AbortController().signal);

    expect(provider.beginAttempt).toHaveBeenCalledWith({
      rideId: document.rideId, rideRevision: document.revision, planningGeneration: expect.any(Number),
    });
    expect(request).toMatchObject({
      origin: navigation.position.coordinate,
      destination: expect.objectContaining({ lon: expect.any(Number), lat: expect.any(Number) }),
      profile: "motorcycle", options: { vehicle: "motorcycle", includeAlternatives: true },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.distanceToDecisionMeters).toBeGreaterThan(80);
    expect(candidates[0]!.distanceToDecisionMeters).toBeLessThan(90);
    expect(candidates[0]).toMatchObject({
      label: "Old Mill Road",
      entry: { lon: -76.999, lat: 40 },
      distanceToDecisionMeters: expect.any(Number),
      distanceMeters: 900,
      durationSeconds: 240,
      requiresUTurn: false,
    });
    expect(candidates[0]!.evidence?.novelty.status).toBe("estimated");
    expect(candidates[0]!.evidence?.novelty.value).toBeGreaterThan(0.8);
    expect(await geometry.get(candidates[0]!.routeGeometryRef!)).toMatchObject({
      payload: { kind: "line", coordinates: expect.arrayContaining([{ lon: -76.99, lat: 40 }]) },
    });
  });

  it("does not call the provider when the saved ride revision moved", async () => {
    const provider = { id: "api", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }), beginAttempt: vi.fn(), candidates: vi.fn() };
    const query = createLiveSuggestionQuery({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: { ...document, revision: document.revision + 1 } })) } as never,
      geometry: createMemoryGeometryStore(), provider,
    });
    expect(await query.propose(navigation, new AbortController().signal)).toEqual([]);
    expect(provider.candidates).not.toHaveBeenCalled();
  });

  it("does not re-suggest a segment the rider marked less like", async () => {
    const geometry = createMemoryGeometryStore();
    const provider = {
      id: "api", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
      beginAttempt: vi.fn(), candidates: vi.fn(async () => ({ candidates: [{
        providerId: "api", profile: "motorcycle", geometry: [{ lon: -77, lat: 40 }, { lon: -76.999, lat: 40 }],
        distanceMeters: 900, durationSeconds: 240, providerMetadata: { fingerprint: "disliked" },
      }] })),
    };
    const query = createLiveSuggestionQuery({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
      geometry, provider, dislikedSuggestionIds: () => ["disliked"],
    });
    expect(await query.propose(navigation, new AbortController().signal)).toEqual([]);
  });

  describe("with a list of good roads", () => {
    /** Creek Road starts 2 mi east and bends north-east for 3 mi. */
    const creek: InfoFeature = {
      id: "curvy:1", layerId: "great-roads", name: "Creek Road", detail: "Twisty · 3.0 mi", weight: 1_000,
      geometry: { type: "LineString", coordinates: [[-76.96, 40], [-76.95, 40.01], [-76.94, 40.02], [-76.93, 40.03]] },
    };
    const west: InfoFeature = { ...creek, id: "curvy:2", name: "Behind Road", geometry: { type: "LineString", coordinates: [[-77.04, 40], [-77.05, 40.01], [-77.06, 40.02], [-77.07, 40.03]] } };
    const line = [[-77, 40], [-76.98, 40], [-76.96, 40], [-76.95, 40.01], [-76.94, 40.02], [-76.93, 40.03]].map(([lon, lat]) => ({ lon: lon!, lat: lat! }));

    function ask(roads: readonly InfoFeature[] | null, geometry = line, turnIndex = 2, text = "Turn left onto Creek Road") {
      const requests: ProviderRouteRequest[] = [];
      const provider = {
        id: "api", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
        beginAttempt: vi.fn(),
        candidates: vi.fn(async (next: ProviderRouteRequest) => {
          requests.push(next);
          return { candidates: [{
            providerId: "api", profile: "motorcycle", geometry, distanceMeters: 8_000, durationSeconds: 600,
            instructions: [{ text, type: "turn", maneuver: "left" as const, geometryIndex: turnIndex, distanceMeters: 100, durationSeconds: 10, roadName: "Creek Road" }],
          }] };
        }),
      };
      const query = createLiveSuggestionQuery({
        rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
        geometry: createMemoryGeometryStore(), provider, goodRoads: async () => roads, now: () => "2026-09-22T12:00:01.000Z",
      });
      return { requests, propose: () => query.propose(navigation, new AbortController().signal) };
    }

    it("offers the good road ahead by name, with the turn onto it and how it rides", async () => {
      const { requests, propose } = ask([west, creek]);
      const [road] = await propose();
      expect(requests).toHaveLength(1);
      expect(requests[0]?.destination).toEqual({ lon: -76.93, lat: 40.03 });
      expect(requests[0]?.shaping[0]?.lon).toBeCloseTo(-76.96, 2);
      expect(road).toMatchObject({ id: "curvy:1", label: "Creek Road", entry: { lon: -76.96, lat: 40 }, requiresUTurn: false });
      expect(road?.road?.detail).toMatch(/^Twisty · \d\.\d mi$/);
      // East, then north-east: a left, however the road bent on the way there.
      expect(road!.headingDeltaDegrees).toBeLessThan(-30);
    });

    it("names a dirt road the list has no name for from the way there", async () => {
      const { propose } = ask([{ ...creek, id: "gravel:1", layerId: "gravel", name: "Dirt road", weight: 0.4 }]);
      expect((await propose())[0]).toMatchObject({ label: "Creek Road", road: { detail: expect.stringMatching(/^Gravel · /) } });
    });

    it("says nothing about a turn that is already here", async () => {
      const near = { ...creek, geometry: { type: "LineString" as const, coordinates: [[-76.99, 40], [-76.98, 40.01], [-76.97, 40.02], [-76.96, 40.03]] as const } };
      const { propose } = ask([near], [[-77, 40], [-76.9985, 40], [-76.99, 40], [-76.98, 40.01], [-76.97, 40.02], [-76.96, 40.03]].map(([lon, lat]) => ({ lon: lon!, lat: lat! })), 1);
      expect(await propose()).toEqual([]);
    });

    it("drops a road that takes a U-turn to ride", async () => {
      expect(await ask([creek], line, 2, "Make a U-turn onto Creek Road").propose()).toEqual([]);
    });

    it("says nothing rather than a road that is only a turn, or one already shown", async () => {
      const { requests, propose } = ask([west]);
      expect(await propose()).toEqual([]);
      expect(requests).toHaveLength(0);
      const again = ask([creek]);
      expect(await again.propose()).toHaveLength(1);
      expect(await again.propose()).toEqual([]);
    });

    it("drops a road the router would not really ride", async () => {
      const { propose } = ask([creek], [{ lon: -77, lat: 40 }, { lon: -76.98, lat: 40.05 }, { lon: -76.93, lat: 40.03 }]);
      expect(await propose()).toEqual([]);
    });

    it("asks what lies ahead where there is no list", async () => {
      const { requests, propose } = ask(null);
      await propose();
      expect(requests[0]?.options.includeAlternatives).toBe(true);
    });
  });
});
