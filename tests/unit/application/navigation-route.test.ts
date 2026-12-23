import { describe, expect, it } from "vitest";

import { buildGuidedNavigationRoute } from "@/application/ride-session/navigation-route";
import type { ProviderInstruction } from "@/application/planner/route-provider";
import { asRouteCandidateId } from "@/domain/route/ids";

describe("routed instruction normalization", () => {
  it("announces a stop the rider added by its name, and stays silent at the router's own waypoints", () => {
    const geometry = [{ lon: -75.44, lat: 40.14 }, { lon: -75.439, lat: 40.14 }, { lon: -75.438, lat: 40.14 }];
    const via = { distanceMeters: 0, durationSeconds: 0, type: "via", geometryIndex: 1 };
    const said = (text: string) => buildGuidedNavigationRoute(
      { planningGeneration: 1, routeId: asRouteCandidateId("route_stop") }, geometry, [{ ...via, text }],
    ).maneuvers;
    expect(said("Arrive at Wawa")).toMatchObject([{ kind: "arrive", roadName: "Wawa", targetStopId: expect.stringMatching(/^stop_/) }]);
    expect(said("Waypoint 1")).toEqual([]);
  });

  it("keeps provider-supplied maneuver semantics and stable identities", () => {
    const binding = {
      planningGeneration: 3,
      routeId: asRouteCandidateId("route_guidance"),
    };
    const geometry = [
      { lon: -75.44, lat: 40.14 },
      { lon: -75.439, lat: 40.14 },
      { lon: -75.438, lat: 40.14 },
    ];
    const instructions: ProviderInstruction[] = [
      {
        text: "Continue",
        distanceMeters: 80,
        durationSeconds: 8,
        type: "continue",
        maneuver: "straight",
        roadName: "Main Street",
        geometryIndex: 0,
      },
      {
        text: "Turn right",
        distanceMeters: 80,
        durationSeconds: 8,
        type: "turn",
        maneuver: "right",
        roadName: "Ridge Road",
        geometryIndex: 1,
      },
    ];

    const route = buildGuidedNavigationRoute(binding, geometry, instructions);

    expect(route.maneuvers).toHaveLength(2);
    expect(route.maneuvers?.[0]).toMatchObject({
      instructionId: "instr_route_guidance_0",
      kind: "continue",
      roadName: "Main Street",
      atDistanceMeters: 0,
    });
    expect(route.maneuvers?.[1]).toMatchObject({
      instructionId: "instr_route_guidance_1",
      kind: "turn",
      maneuver: "right",
      roadName: "Ridge Road",
    });
    expect(route.maneuvers?.[1]?.atDistanceMeters).toBeGreaterThan(80);
  });

  it("drops an opaque provider turn instead of inventing its direction", () => {
    const route = buildGuidedNavigationRoute(
      { planningGeneration: 1, routeId: asRouteCandidateId("route_unknown") },
      [
        { lon: -75.44, lat: 40.14 },
        { lon: -75.43, lat: 40.14 },
      ],
      [
        {
          text: "Take the mystery turn",
          distanceMeters: 100,
          durationSeconds: 10,
          type: "turn",
        },
      ],
    );

    expect(route.maneuvers).toEqual([]);
  });

  it("keeps roundabouts and forks as their own kinds instead of dropping them", () => {
    const geometry = [
      { lon: -75.44, lat: 40.14 },
      { lon: -75.439, lat: 40.14 },
      { lon: -75.438, lat: 40.14 },
      { lon: -75.437, lat: 40.14 },
    ];
    const route = buildGuidedNavigationRoute(
      { planningGeneration: 2, routeId: asRouteCandidateId("route_junctions") },
      geometry,
      [
        {
          text: "At the roundabout, take the 2nd exit",
          distanceMeters: 120,
          durationSeconds: 12,
          type: "roundabout",
          roadName: "PA-23",
          geometryIndex: 2,
          exitNumber: 2,
        },
        {
          text: "Keep left",
          distanceMeters: 90,
          durationSeconds: 9,
          type: "keep-left",
          geometryIndex: 3,
        },
        {
          text: "Keep right",
          distanceMeters: 90,
          durationSeconds: 9,
          type: "keep-right",
          geometryIndex: 3,
        },
      ],
    );

    expect(route.maneuvers).toHaveLength(3);
    expect(route.maneuvers?.[0]).toMatchObject({
      kind: "roundabout",
      maneuver: null,
      roadName: "PA-23",
      exitNumber: 2,
    });
    expect(route.maneuvers?.[1]).toMatchObject({ kind: "keep-left", maneuver: null });
    expect(route.maneuvers?.[2]).toMatchObject({ kind: "keep-right", maneuver: null });
  });

  it("puts a fork saved with its sides swapped the right way round, and skips a nameless Continue", () => {
    // Rides kept before 2026-12-22 say "Keep right" in words and keep-left in kind.
    const step = (text: string, type: string, geometryIndex: number, roadName = "") =>
      ({ text, type, geometryIndex, roadName, distanceMeters: 90, durationSeconds: 9 });
    const route = buildGuidedNavigationRoute(
      { planningGeneration: 2, routeId: asRouteCandidateId("route_saved_forks") },
      [0, 1, 2, 3, 4].map((step) => ({ lon: -75.44 + step * 0.01, lat: 40.14 })),
      [
        step("Keep right onto Germans Road", "keep-left", 1, "Germans Road"),
        step("Keep left", "keep-right", 2),
        step("Continue", "continue", 3),
        step("Continue onto Mill Road", "continue", 4, "Mill Road"),
        step("Make a U-turn onto Trio Circle", "turn", 4, "Trio Circle"),
        // Nothing real after it: it is all there is to say.
        step("Continue", "continue", 4),
      ],
    );
    expect(route.maneuvers?.map((maneuver) => [maneuver.kind, maneuver.roadName])).toEqual([
      ["keep-right", "Germans Road"],
      ["keep-left", ""],
      ["continue", "Mill Road"],
      ["turn", "Trio Circle"],
      ["continue", ""],
    ]);
    expect(route.maneuvers?.at(-2)?.maneuver).toBe("uturn");
  });

  it("carries no exit number when the provider stated none", () => {
    const route = buildGuidedNavigationRoute(
      { planningGeneration: 2, routeId: asRouteCandidateId("route_roundabout") },
      [
        { lon: -75.44, lat: 40.14 },
        { lon: -75.43, lat: 40.14 },
      ],
      [
        {
          text: "At the roundabout",
          distanceMeters: 120,
          durationSeconds: 12,
          type: "roundabout",
        },
      ],
    );

    expect(route.maneuvers?.[0]).toMatchObject({ kind: "roundabout" });
    expect(route.maneuvers?.[0]?.exitNumber).toBeUndefined();
  });
});
