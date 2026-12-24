import type { GeometryStore } from "@/application/geometry/geometry-store";
import { buildProviderRequest } from "@/application/planner/build-plan-request";
import type { RideRepositoryPort } from "@/application/persistence/ride-repository";
import type {
  ProviderCandidate,
  ProviderCandidateSet,
  ProviderRouteRequest,
} from "@/application/planner/route-provider";
import { newRouteCandidateId } from "@/domain/route/ids";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import type { LiveSuggestionCandidate } from "./live-suggestions";
import {
  buildGoodRoadIntent,
  buildLiveSuggestionIntent,
} from "./suggestion-request";
import {
  isUsableEvidence,
  unknownEvidence,
  type EvidenceValue,
} from "@/domain/evidence/types";
import {
  personalNoveltyEvidence,
  type PersonalRideTrace,
} from "@/application/roads/personal-road-history";
import { haversine } from "@/domain/geometry/analysis";
import type { RouteInstruction } from "@/domain/route/types";
import type { Coordinate } from "@/domain/ride/types";
import type { InfoFeature } from "@/application/map-layers/types";
import { angleBetween, goodRoadsAhead, shareRidden, type GoodRoadAhead } from "./good-road-ahead";

export interface LiveSuggestionRouteProvider {
  beginAttempt(identity: {
    readonly rideId: string;
    readonly rideRevision: number;
    readonly planningGeneration: number;
  }): void;
  candidates(
    request: ProviderRouteRequest,
    signal: AbortSignal,
  ): Promise<ProviderCandidateSet>;
}

/** A routed answer has to ride at least this much of the road it was asked for. */
const MINIMUM_SHARE_RIDDEN = 0.6;
/** Getting to the road may take this many times the straight line, plus a block or two. */
const LONGEST_WAY_THERE = 1.6;
const WAY_THERE_SLACK_METERS = 800;
/** Roads the router is asked about before this look ahead gives up. */
const ROADS_TRIED = 2;
/** A road the rider was shown and did not take is not shown again for this long. */
const SHOWN_AGAIN_MS = 20 * 60_000;
/** A road the router had no good way to (over the river, say) is left alone for this long. */
const ASKED_AGAIN_MS = 3 * 60_000;
/** The turn has to be this far off, in time and in metres: enough to hear it, look and brake. */
const LEAD_SECONDS = 12;
const LEAD_METERS = 200;

function bearingDegrees(
  from: { lon: number; lat: number },
  to: { lon: number; lat: number },
): number {
  const startLat = (from.lat * Math.PI) / 180;
  const endLat = (to.lat * Math.PI) / 180;
  const deltaLon = ((to.lon - from.lon) * Math.PI) / 180;
  return (
    ((Math.atan2(
      Math.sin(deltaLon) * Math.cos(endLat),
      Math.cos(startLat) * Math.sin(endLat) -
        Math.sin(startLat) * Math.cos(endLat) * Math.cos(deltaLon),
    ) *
      180) /
      Math.PI +
      360) %
    360
  );
}

function headingDelta(left: number, right: number): number {
  return ((left - right + 540) % 360) - 180;
}

function actionableInstruction(
  instructions: readonly RouteInstruction[] | undefined,
  geometryLength: number,
): RouteInstruction | null {
  if (instructions === undefined) return null;
  return (
    instructions.find((instruction) => {
      const index = instruction.geometryIndex;
      if (index === undefined || index < 0 || index >= geometryLength) return false;
      if (
        instruction.maneuver !== undefined &&
        instruction.maneuver !== "straight"
      ) {
        return true;
      }
      return (
        instruction.type === "turn" ||
        instruction.type === "keep-left" ||
        instruction.type === "keep-right" ||
        instruction.type === "roundabout"
      );
    }) ?? null
  );
}

function distanceAlong(
  geometry: readonly Coordinate[],
  throughIndex: number,
): number {
  let meters = 0;
  for (let index = 0; index < throughIndex; index += 1) {
    const from = geometry[index];
    const to = geometry[index + 1];
    if (from === undefined || to === undefined) break;
    meters += haversine(from, to);
  }
  return meters;
}

/** The router says a U-turn in words only; no road is worth making one on a bike in traffic. */
function turnsRound(candidate: ProviderCandidate): boolean {
  return candidate.instructions?.some(({ text, maneuver }) => maneuver === "uturn" || /^make a u-?turn\b/i.test(text)) === true;
}

/** The road name most of the route carries from `joinIndex` on: a list without names still gets a real one. */
function nameRidden(candidate: ProviderCandidate, joinIndex: number): string | null {
  const instructions = candidate.instructions ?? [];
  const meters = new Map<string, number>();
  instructions.forEach((instruction, order) => {
    const name = instruction.roadName?.trim() ?? "";
    if (name === "" || instruction.geometryIndex === undefined) return;
    const to = instructions[order + 1]?.geometryIndex ?? candidate.geometry.length - 1;
    const from = Math.max(joinIndex, instruction.geometryIndex);
    if (to <= from) return;
    meters.set(name, (meters.get(name) ?? 0) + distanceAlong(candidate.geometry.slice(from, to + 1), to - from));
  });
  return [...meters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function numericEvidence(
  value: EvidenceValue<unknown> | undefined,
  reason: string,
): EvidenceValue<number> {
  return value !== undefined &&
    typeof value.value === "number" &&
    Number.isFinite(value.value)
    ? (value as EvidenceValue<number>)
    : unknownEvidence(reason);
}

function validCandidate(candidate: ProviderCandidate): boolean {
  return (
    candidate.geometry.length >= 2 &&
    Number.isFinite(candidate.distanceMeters) &&
    candidate.distanceMeters > 0 &&
    Number.isFinite(candidate.durationSeconds) &&
    candidate.durationSeconds > 0
  );
}

function nearestGeometryIndex(
  geometry: readonly Coordinate[],
  point: Coordinate,
): number | null {
  if (geometry.length < 2) return null;

  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < geometry.length - 1; index += 1) {
    const current = geometry[index];
    if (current === undefined) continue;
    const distance = haversine(current, point);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return Number.isFinite(bestDistance) ? bestIndex : null;
}

/** The first point of the line some 25 m on from `index`, one way or the other: past the kinks a junction is drawn with. */
function pointAway(geometry: readonly Coordinate[], index: number, step: 1 | -1): Coordinate | null {
  const at = geometry[index];
  if (at === undefined) return null;
  let last: Coordinate | null = null;
  for (let next = index + step; next >= 0 && next < geometry.length; next += step) {
    last = geometry[next]!;
    if (haversine(at, last) >= 25) return last;
  }
  return last;
}

async function storedSuggestion(input: {
  readonly candidate: ProviderCandidate;
  readonly suggestionId: string;
  readonly label: string;
  readonly decisionIndex: number;
  readonly currentHeadingDegrees: number;
  readonly planningGeneration: number;
  readonly geometry: GeometryStore;
  readonly rideHistory: readonly PersonalRideTrace[] | null;
  readonly now: () => string;
  readonly road?: GoodRoadAhead;
  /** Along the route, to where the good road starts. */
  readonly wayThereMeters?: number;
}): Promise<LiveSuggestionCandidate | null> {
  const entry = input.candidate.geometry[input.decisionIndex];
  const afterDecision = input.candidate.geometry[input.decisionIndex + 1];
  if (entry === undefined || afterDecision === undefined) return null;

  const distanceToDecisionMeters = distanceAlong(
    input.candidate.geometry,
    input.decisionIndex,
  );
  if (
    !Number.isFinite(distanceToDecisionMeters) ||
    distanceToDecisionMeters < 0
  ) {
    return null;
  }

  const geometry = await input.geometry.put(
    { kind: "line", coordinates: input.candidate.geometry },
    { kind: "route", now: input.now() },
  );
  // The turn as the rider meets it: a road that bends on the way there must not
  // turn a left into "ahead". With nothing before it, it is measured from now.
  const before = pointAway(input.candidate.geometry, input.decisionIndex, -1);
  const delta = headingDelta(
    bearingDegrees(entry, pointAway(input.candidate.geometry, input.decisionIndex, 1) ?? afterDecision),
    before === null ? input.currentHeadingDegrees : bearingDegrees(before, entry),
  );
  const setsOff = pointAway(input.candidate.geometry, 0, 1) ?? afterDecision;
  const serverNovelty = numericEvidence(
    input.candidate.assessment?.evidence.novelty,
    "Ride history is unknown.",
  );
  const localNovelty =
    input.rideHistory === null
      ? null
      : personalNoveltyEvidence(
          input.candidate.geometry,
          input.rideHistory,
          { now: input.now() },
        );

  return {
    id: input.suggestionId,
    label: input.label,
    entry,
    distanceToDecisionMeters,
    distanceMeters: input.candidate.distanceMeters,
    route: {
      planningGeneration: input.planningGeneration,
      routeId: newRouteCandidateId(),
    },
    routeGeometryRef: geometry.geometryRef,
    durationSeconds: input.candidate.durationSeconds,
    headingDeltaDegrees: delta,
    requiresUTurn: Math.abs(delta) > 120 ||
      angleBetween(bearingDegrees(input.candidate.geometry[0]!, setsOff), input.currentHeadingDegrees) > 120,
    ...(input.road === undefined ? {} : { road: { detail: input.road.detail, awayMeters: input.wayThereMeters ?? input.road.awayMeters } }),
    ...(input.candidate.instructions === undefined
      ? {}
      : { instructions: input.candidate.instructions }),
    evidence: {
      roadCharacterFit: numericEvidence(
        input.candidate.assessment?.evidence.roadClassMix,
        "Road character is unknown.",
      ),
      surfaceFit: numericEvidence(
        input.candidate.assessment?.evidence.surfaceMix,
        "Surface evidence is unknown.",
      ),
      novelty:
        localNovelty !== null && isUsableEvidence(localNovelty)
          ? localNovelty
          : serverNovelty,
    },
  };
}

/** Routes a short ahead segment through the same constraints and endpoint as planning. */
export function createLiveSuggestionQuery(deps: {
  readonly rides: RideRepositoryPort;
  readonly geometry: GeometryStore;
  readonly provider: LiveSuggestionRouteProvider;
  readonly dislikedSuggestionIds?: () => readonly string[];
  /** Local-only ride history. Nothing returned here crosses the route API. */
  readonly rideHistory?: () => Promise<readonly PersonalRideTrace[]>;
  /**
   * The rated roads around here, or `null` where there is no list (or it could
   * not be read). With a list, only its roads are suggested: silence says "keep
   * going" better than a road picked for being a turn.
   */
  readonly goodRoads?: (here: Coordinate, signal: AbortSignal) => Promise<readonly InfoFeature[] | null>;
  readonly now?: () => string;
}) {
  let generation = Math.max(1, Date.now());
  const now = deps.now ?? (() => new Date().toISOString());
  const shownAt = new Map<string, number>();
  const refusedAt = new Map<string, number>();

  return {
    async propose(
      navigation: SessionNavigationState,
      signal: AbortSignal,
    ): Promise<readonly LiveSuggestionCandidate[]> {
      if (
        navigation.activity !== "free" ||
        navigation.position.coordinate === null ||
        navigation.position.headingDegrees === null ||
        navigation.position.observedAt === null ||
        navigation.position.accuracyMeters === null
      ) {
        return [];
      }

      const loaded = await deps.rides.loadRide(navigation.plan.rideId);
      if (signal.aborted) throw signal.reason;
      if (
        loaded === null ||
        !loaded.ok ||
        loaded.document.revision !== navigation.plan.rideRevision
      ) {
        return [];
      }

      const disliked = new Set(deps.dislikedSuggestionIds?.() ?? []);
      const rideHistory =
        deps.rideHistory === undefined
          ? null
          : await deps.rideHistory().catch(() => null);
      if (signal.aborted) throw signal.reason;

      const position = navigation.position;
      const here = position.coordinate!;
      const heading = position.headingDegrees!;
      const roads = await deps.goodRoads?.(here, signal).catch(() => null) ?? null;
      if (signal.aborted) throw signal.reason;
      if (roads !== null && roads.length > 0) {
        const nowMs = Date.parse(now());
        const since = (when: ReadonlyMap<string, number>, ms: number) => [...when].filter(([, at]) => nowMs - at < ms).map(([key]) => key);
        const passed = new Set([...since(shownAt, SHOWN_AGAIN_MS), ...since(refusedAt, ASKED_AGAIN_MS)]);
        const leadMeters = Math.max(LEAD_METERS, (position.speedMps ?? 0) * LEAD_SECONDS);
        const paved = loaded.document.intent.surface.preference === "pavement" || loaded.document.intent.surface.preference === "mostly-pavement";
        const wanted = paved ? roads.filter((road) => road.layerId !== "gravel") : roads;
        for (const road of goodRoadsAhead(wanted, here, heading, passed).slice(0, ROADS_TRIED)) {
          if (disliked.has(road.id)) continue;
          const key = road.name ?? road.id;
          const planningGeneration = ++generation;
          const planned = await buildProviderRequest(
            buildGoodRoadIntent({ document: loaded.document, origin: here, road: road.line, accuracyMeters: position.accuracyMeters!, at: position.observedAt! }),
            {
              requestId: `free-good-road-${planningGeneration}`,
              includeAlternatives: false,
              resolveGeometry: async (ref) => (await deps.geometry.get(ref))?.payload ?? null,
            },
          );
          // A constraint the rider drew that can't be read would be dropped: stay quiet instead.
          if (!planned.ok || planned.unresolvedRefs.length > 0) return [];
          deps.provider.beginAttempt({
            rideId: navigation.plan.rideId,
            rideRevision: navigation.plan.rideRevision,
            planningGeneration,
          });
          const answer = await deps.provider.candidates(planned.request, signal);
          if (signal.aborted) throw signal.reason;
          const candidate = answer.candidates.find(validCandidate);
          // Refused until shown otherwise; a good answer below takes this back.
          refusedAt.set(key, nowMs);
          if (candidate === undefined || shareRidden(candidate.geometry, road.line) < MINIMUM_SHARE_RIDDEN) continue;
          const joinIndex = nearestGeometryIndex(candidate.geometry, road.line[0]!);
          if (joinIndex === null) continue;
          const wayThereMeters = distanceAlong(candidate.geometry, joinIndex);
          if (wayThereMeters > road.awayMeters * LONGEST_WAY_THERE + WAY_THERE_SLACK_METERS) continue;
          // The next thing to do is the first turn on the way there, not the road's own start.
          const turnIndex = actionableInstruction(candidate.instructions, candidate.geometry.length)?.geometryIndex;
          const suggestion = await storedSuggestion({
            candidate,
            suggestionId: road.id,
            label: road.name ?? nameRidden(candidate, joinIndex) ?? (road.detail.startsWith("Gravel") ? "Gravel road" : "Twisty road"),
            decisionIndex: turnIndex === undefined ? joinIndex : Math.min(turnIndex, joinIndex),
            currentHeadingDegrees: heading,
            planningGeneration,
            geometry: deps.geometry,
            rideHistory,
            now,
            road,
            wayThereMeters,
          });
          if (suggestion === null || suggestion.requiresUTurn || turnsRound(candidate)) continue;
          refusedAt.delete(key);
          // Too late for this turn; the next look may find another way in.
          if (suggestion.distanceToDecisionMeters < leadMeters) continue;
          shownAt.set(key, nowMs);
          return [suggestion];
        }
        return [];
      }

      // No list here: ask the router what lies ahead, with its alternatives.
      const intent = buildLiveSuggestionIntent({
        document: loaded.document,
        origin: navigation.position.coordinate,
        headingDegrees: navigation.position.headingDegrees,
        accuracyMeters: navigation.position.accuracyMeters,
        at: navigation.position.observedAt,
        segmentDistanceMeters: 2_000,
      });
      const planningGeneration = ++generation;
      const planned = await buildProviderRequest(intent, {
        requestId: `free-suggestion-${planningGeneration}`,
        includeAlternatives: true,
        resolveGeometry: async (ref) =>
          (await deps.geometry.get(ref))?.payload ?? null,
      });
      if (!planned.ok || planned.unresolvedRefs.length > 0) return [];

      deps.provider.beginAttempt({
        rideId: navigation.plan.rideId,
        rideRevision: navigation.plan.rideRevision,
        planningGeneration,
      });
      const answer = await deps.provider.candidates(planned.request, signal);
      if (signal.aborted) throw signal.reason;

      const result: LiveSuggestionCandidate[] = [];
      for (const candidate of answer.candidates) {
        if (!validCandidate(candidate)) continue;
        const fingerprint = candidate.providerMetadata?.["fingerprint"];
        const suggestionId =
          typeof fingerprint === "string"
            ? fingerprint
            : `live-${result.length + 1}`;
        if (disliked.has(suggestionId)) continue;

        const decision = actionableInstruction(
          candidate.instructions,
          candidate.geometry.length,
        );
        if (decision?.geometryIndex === undefined) continue;
        const decisionIndex = decision.geometryIndex;
        const roadName =
          decision.roadName?.trim() ||
          candidate.instructions
            ?.find(
              (instruction) =>
                instruction.roadName !== undefined &&
                instruction.roadName.trim().length > 0,
            )
            ?.roadName?.trim();

        const suggestion = await storedSuggestion({
          candidate,
          suggestionId,
          label: roadName ?? "Suggested road",
          decisionIndex,
          currentHeadingDegrees: navigation.position.headingDegrees,
          planningGeneration,
          geometry: deps.geometry,
          rideHistory,
          now,
        });
        if (suggestion !== null) result.push(suggestion);
      }
      return result;
    },
  };
}
