/** Provider-instruction → RideSession guidance normalization (08 §6). */

import type { ProviderInstruction } from "@/application/planner/route-provider";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { asSessionInstructionId } from "@/domain/ride-session/ids";
import type { RouteManeuver } from "@/domain/ride-session/progress";
import type { SessionRouteBinding } from "@/domain/ride-session/types";
import type { StopId } from "@/domain/ride/ids";
import type { ResolvedNavigationRoute } from "./navigation-engine";
import { addedStopLabel } from "./rejoin-splice";

/** A stop added mid-ride has no place in the saved ride, so it has no id of its own there. */
const ADDED_STOP_ID = "stop_added_on_the_way" as StopId;

function cumulativeDistances(geometry: readonly Coordinate[]): readonly number[] {
  const cumulative = [0];
  for (let index = 0; index + 1 < geometry.length; index += 1) {
    const start = geometry[index];
    const finish = geometry[index + 1];
    if (start === undefined || finish === undefined) continue;
    cumulative.push((cumulative.at(-1) ?? 0) + haversine(start, finish));
  }
  return cumulative;
}

/**
 * Which way a fork goes. Rides saved before 2026-12-22 carry the two sides
 * swapped, next to the engine's own correct "Keep right" text, so the text wins.
 */
function forkSide(instruction: ProviderInstruction): "keep-left" | "keep-right" | null {
  if (instruction.type !== "keep-left" && instruction.type !== "keep-right") return null;
  const said = /^keep (left|right)\b/i.exec(instruction.text)?.[1]?.toLowerCase();
  return said === "left" ? "keep-left" : said === "right" ? "keep-right" : instruction.type;
}

function normalizedManeuver(
  instruction: ProviderInstruction,
  instructionId: ReturnType<typeof asSessionInstructionId>,
  atDistanceMeters: number,
): RouteManeuver | null {
  if (instruction.type === "continue") {
    return {
      instructionId,
      kind: "continue",
      maneuver: null,
      roadName: instruction.roadName ?? null,
      targetStopId: null,
      atDistanceMeters,
    };
  }
  // A stop the rider added mid-ride says its own name; the router's bare "Waypoint 1" says nothing.
  const stop = addedStopLabel(instruction);
  if (stop !== null) {
    return {
      instructionId,
      kind: "arrive",
      maneuver: null,
      roadName: stop,
      targetStopId: ADDED_STOP_ID,
      atDistanceMeters,
    };
  }
  if (instruction.type === "finish") {
    return {
      instructionId,
      kind: "arrive",
      maneuver: null,
      roadName: instruction.roadName ?? null,
      targetStopId: null,
      atDistanceMeters,
    };
  }
  // Roundabouts and forks are their own instruction kinds, not opaque turns:
  // without them a rider gets no card at all exactly where the decision is
  // hardest. The exit number is carried only when the provider stated one (8 §6).
  if (instruction.type === "roundabout") {
    return {
      instructionId,
      kind: "roundabout",
      maneuver: null,
      roadName: instruction.roadName ?? null,
      targetStopId: null,
      atDistanceMeters,
      ...(instruction.exitNumber === undefined
        ? {}
        : { exitNumber: instruction.exitNumber }),
    };
  }
  const fork = forkSide(instruction);
  if (fork !== null) {
    return {
      instructionId,
      kind: fork,
      maneuver: null,
      roadName: instruction.roadName ?? null,
      targetStopId: null,
      atDistanceMeters,
    };
  }
  // The router's U-turn (out of a dead-end stop) has no turn side, only its words.
  const maneuver = /^make a u-?turn\b/i.test(instruction.text) ? "uturn" : instruction.maneuver;
  if (maneuver === undefined || maneuver === "straight") {
    return null;
  }
  return {
    instructionId,
    kind: "turn",
    maneuver,
    roadName: instruction.roadName ?? null,
    targetStopId: null,
    atDistanceMeters,
  };
}

/**
 * Builds a guidance route from provider facts. Opaque/unsupported instruction
 * kinds are omitted instead of being inferred from provider-authored prose.
 */
export function buildGuidedNavigationRoute(
  binding: SessionRouteBinding,
  geometry: readonly Coordinate[],
  instructions: readonly ProviderInstruction[],
): ResolvedNavigationRoute {
  const cumulative = cumulativeDistances(geometry);
  const maneuvers: RouteManeuver[] = [];
  let instructionDistance = 0;
  instructions.forEach((instruction, index) => {
    const indexedDistance =
      instruction.geometryIndex === undefined
        ? undefined
        : cumulative[Math.max(0, Math.min(cumulative.length - 1, instruction.geometryIndex))];
    const atDistanceMeters = indexedDistance ?? instructionDistance;
    const instructionId = asSessionInstructionId(
      `instr_${binding.routeId}_${index}`,
    );
    const maneuver = normalizedManeuver(
      instruction,
      instructionId,
      atDistanceMeters,
    );
    if (maneuver !== null) maneuvers.push(maneuver);
    instructionDistance += Math.max(0, instruction.distanceMeters);
  });
  // "Continue" with no road to name says nothing, and hides the real turn after it.
  const nameless = (maneuver: RouteManeuver): boolean => maneuver.kind === "continue" && !maneuver.roadName;
  const lastReal = maneuvers.map((maneuver) => !nameless(maneuver)).lastIndexOf(true);
  return {
    mode: "guided",
    binding,
    geometry: geometry.map((coordinate) => ({ ...coordinate })),
    maneuvers: maneuvers.filter((maneuver, index) => index > lastReal || !nameless(maneuver)),
  };
}
