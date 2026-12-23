import type { RoutePlanIdentityWire } from "@/application/planner/ports/route-plan-contract";
import type { ProviderCandidateSet, ProviderRouteRequest } from "@/application/planner/route-provider";

/**
 * How long the rides on screen still answer the same question. Road closures
 * and traffic move, so this only covers a look at another page and back.
 */
export const RECENT_ANSWER_MS = 5 * 60_000;
/** A line is a few hundred kilobytes in memory; a rider goes back to the last ride or two. */
const MOST_ANSWERS = 4;

/**
 * The last answers of this page life, for going to the Library and back: the
 * same ride at the same revision used to be planned again from nothing, five
 * seconds of waiting for rides the rider had just been looking at.
 *
 * An answer is only for the next planner, never for the one that got it: asking
 * again on the same screen always plans again. Memory only, so a rider's
 * places are not written anywhere.
 */
export interface RecentAnswers {
  read(asker: object, identity: RoutePlanIdentityWire, request: ProviderRouteRequest): ProviderCandidateSet | null;
  keep(asker: object, identity: RoutePlanIdentityWire, request: ProviderRouteRequest, answer: ProviderCandidateSet): void;
}

function keyOf(identity: RoutePlanIdentityWire, request: ProviderRouteRequest): string {
  // The request id is new on every ask and says nothing about the question.
  return JSON.stringify([identity.rideId, identity.rideRevision, { ...request, requestId: null }]);
}

export function createRecentAnswers(now: () => number = Date.now): RecentAnswers {
  const answers = new Map<string, { readonly asker: object; readonly at: number; readonly answer: ProviderCandidateSet }>();
  return {
    read(asker, identity, request) {
      const found = answers.get(keyOf(identity, request));
      if (found === undefined || found.asker === asker) return null;
      const age = now() - found.at;
      return age >= 0 && age <= RECENT_ANSWER_MS ? found.answer : null;
    },
    keep(asker, identity, request, answer) {
      const key = keyOf(identity, request);
      answers.delete(key);
      answers.set(key, { asker, at: now(), answer });
      for (const oldest of answers.keys()) {
        if (answers.size <= MOST_ANSWERS) break;
        answers.delete(oldest);
      }
    },
  };
}
