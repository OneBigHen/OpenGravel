import { useEffect, useMemo, useState } from "react";

import { compareWays, goesAlong, turnedRound, worthTurning, type WayOutlook, type WayVerdict } from "@/application/planner/other-way";
import { quietPlan, type QuietAnswer, type QuietRide } from "@/application/planner/quiet-plan";
import { sunGlareAlong } from "@/application/weather/sun-glare";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import type { RideDocument } from "@/domain/ride/types";
import { usePlannerDaylight } from "@/ui/planner/hooks/usePlannerDaylight";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";
import { useRouteWeather, type RouteWeatherState } from "@/ui/weather/useRouteWeather";

export type OtherWay =
  /** Nothing asked yet. */
  | { readonly status: "idle" }
  | { readonly status: "checking" }
  /** The roads do not let it be ridden the other way. */
  | { readonly status: "blocked" }
  /** No answer from the planner. */
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly ride: QuietRide; readonly verdict: WayVerdict | null };

const settled = (sky: RouteWeatherState): boolean => sky.status === "ready" || sky.status === "unavailable";

/**
 * The same loop the other way round, planned out of sight: the router says
 * whether its roads can be ridden that way and how long it takes, and the
 * forecast is read again for the times it would pass each place. It never
 * touches the ride on the screen.
 *
 * By itself it only reads the forecast, and asks the router once that looks
 * better the other way; everything else waits for the rider (`ask`).
 */
export function useOtherWay({ document, route, skyKnown }: {
  readonly document: RideDocument;
  readonly route: PlannerActiveRoute;
  /** The ride starts where the rider is, so its hours are known and its sky can be compared. */
  readonly skyKnown: boolean;
}): { readonly way: OtherWay; readonly ask: () => void } {
  const { intent } = document;
  const key = `${document.rideId}:${document.revision}:${route.routeId}`;
  const [asked, setAsked] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ readonly key: string; readonly turned: QuietAnswer } | null>(null);
  const found = answer?.key === key ? answer.turned : null;
  const turned = found === null || typeof found === "string" ? null : found;

  const { departureAt } = usePlannerDaylight({ departure: intent.departure, time: intent.time, durationSeconds: route.durationSeconds, ride: intent, line: route.geometry });
  const leaves = departureAt === null || !skyKnown ? null : new Date(Math.floor(Date.parse(departureAt) / 60_000) * 60_000).toISOString();
  const back = useMemo(() => [...route.geometry].reverse(), [route.geometry]);
  const line = turned?.line ?? back;
  const seconds = turned?.durationSeconds ?? route.durationSeconds;

  const hereSky = useRouteWeather(leaves === null ? null : { line: route.geometry, departureTime: leaves, durationSeconds: route.durationSeconds });
  const hereGlare = useMemo(() => (leaves === null ? null : sunGlareAlong({ line: route.geometry, departureMs: Date.parse(leaves), durationSeconds: route.durationSeconds })), [leaves, route.geometry, route.durationSeconds]);
  const here: WayOutlook = { samples: hereSky.status === "ready" ? hereSky.report.samples : null, glare: hereGlare };
  const wanted = asked === key;
  const curious = settled(hereSky) && worthTurning(here);
  const thereSky = useRouteWeather(leaves !== null && (wanted || curious) ? { line, departureTime: leaves, durationSeconds: seconds } : null);
  const thereGlare = useMemo(() => (leaves === null ? null : sunGlareAlong({ line, departureMs: Date.parse(leaves), durationSeconds: seconds })), [leaves, line, seconds]);
  const known = settled(hereSky) && settled(thereSky);
  const verdict = known ? compareWays(here, { samples: thereSky.status === "ready" ? thereSky.report.samples : null, glare: thereGlare }) : null;

  // Once asked for it stays asked for: the sky moving on a minute does not call the answer back.
  const looksBetter = curious && verdict?.kind === "better";
  if (looksBetter && asked !== key) setAsked(key);
  const planning = wanted && found === null;
  useEffect(() => {
    if (!planning) return;
    const asking = new AbortController();
    void quietPlan(turnedRound(intent), asking.signal, back).then((ride) => {
      if (asking.signal.aborted) return;
      setAnswer({ key, turned: typeof ride === "string" ? ride : !goesAlong(ride.line, back) || (ride.deadEnd && countDeadEndSpurs(back) === 0) ? "blocked" : ride });
    });
    return () => asking.abort();
    // The ride, its revision and the line on screen say everything that is asked here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planning, key]);

  const way: OtherWay = !wanted ? { status: "idle" }
    : found === "blocked" || found === "failed" ? { status: found }
    : turned === null || (leaves !== null && !known) ? { status: "checking" }
    : { status: "ready", ride: turned, verdict };
  return { way, ask: () => { if (found === "failed") setAnswer(null); setAsked(key); } };
}
