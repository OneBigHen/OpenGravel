import { useEffect, useMemo, useState } from "react";

import type { LibraryServicePort } from "@/application/library/library-service";
import { passportTracesFrom } from "@/application/passport/device-traces";
import { freshWayHome, knownOnTheWayHome, newnessOf, worthAnotherWayHome, type FreshHome, type Newness } from "@/application/planner/fresh-home";
import { canTurnRound } from "@/application/planner/other-way";
import { quietPlan } from "@/application/planner/quiet-plan";
import type { PersonalRideTrace } from "@/application/roads/personal-road-history";
import type { RideDocument } from "@/domain/ride/types";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";

/** What a ride of this many seconds does to the time the rider has to be back; `null` when there is none, or time to spare. */
export type BackBy = (seconds: number) => { readonly late: boolean; readonly words: string } | null;

export type ReadRides = NonNullable<LibraryServicePort["listExploreRides"]>;

/**
 * What of this ride is new to the rider, going by the rides recorded on this
 * phone, and another way home when much of the way home is not. The recordings
 * stay on the phone; the planner is asked for ways home only when the rider asks.
 */
export function useFreshHome({ document, route, readRides, backBy }: {
  readonly document: RideDocument;
  readonly route: PlannerActiveRoute;
  readonly readRides: ReadRides | undefined;
  readonly backBy: BackBy;
}): {
  /** `null` while there is nothing to go by. */
  readonly newness: Newness | null;
  readonly recorded: number;
  readonly offered: boolean;
  readonly looking: boolean;
  readonly answer: FreshHome | null;
  readonly look: () => void;
} {
  const { intent } = document;
  const key = `${document.rideId}:${document.revision}:${route.routeId}`;
  const [traces, setTraces] = useState<readonly PersonalRideTrace[]>([]);
  const [asked, setAsked] = useState<string | null>(null);
  const [found, setFound] = useState<{ readonly key: string; readonly answer: FreshHome } | null>(null);
  const answer = found?.key === key ? found.answer : null;
  const looking = asked === key && answer === null;

  useEffect(() => {
    let live = true;
    // Rides that cannot be read say nothing about what is new.
    readRides?.().then((rides) => { if (live) setTraces(passportTracesFrom(rides)); }).catch(() => undefined);
    return () => { live = false; };
  }, [readRides]);

  const newness = useMemo(() => newnessOf(route.geometry, traces), [route.geometry, traces]);
  const offered = useMemo(() => canTurnRound(intent) && intent.stops.length === 0 && worthAnotherWayHome(knownOnTheWayHome(route.geometry, traces)), [intent, route.geometry, traces]);

  useEffect(() => {
    if (!looking) return;
    const asking = new AbortController();
    void freshWayHome({ intent, line: route.geometry, durationSeconds: route.durationSeconds, traces,
      // A ride that is late as it stands is no reason to refuse one that is not later.
      tooLate: (seconds) => backBy(seconds)?.late === true && seconds > route.durationSeconds, ask: (each, keepLine) => quietPlan(each, asking.signal, keepLine) })
      .then((each) => { if (!asking.signal.aborted) setFound({ key, answer: each }); });
    return () => asking.abort();
    // The ride, its revision and the line on screen say everything that is asked here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looking, key]);

  return { newness, recorded: traces.length, offered, looking, answer, look: () => { if (answer?.status === "failed") setFound(null); setAsked(key); } };
}
