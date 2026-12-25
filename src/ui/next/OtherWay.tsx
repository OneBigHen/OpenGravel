"use client";

import { formatDuration } from "@/application/planner/measurements";
import { timeAgainst } from "@/application/planner/other-way";
import { milesWords } from "@/application/planner/surface-facts";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { SurfaceMeters } from "@/application/roads/engine-road-evidence";
import { Icon } from "@/ui/next/icons";
import { surfaceChange } from "@/ui/next/ride-numbers";
import type { BackBy } from "@/ui/next/useFreshHome";
import { useOtherWay } from "@/ui/next/useOtherWay";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";

/** "Ride it the other way": what that would change, and one tap to do it. */
export function OtherWay({ document, route, skyKnown, surface, backBy, onTurn }: {
  readonly document: RideDocument;
  readonly route: PlannerActiveRoute;
  readonly skyKnown: boolean;
  /** What is under the ride as it stands, or `null` when nobody measured it. */
  readonly surface: SurfaceMeters | null;
  readonly backBy: BackBy;
  /** Turns the ride round, along the line that was checked. */
  readonly onTurn: (line: readonly Coordinate[]) => void;
}) {
  const { way, ask } = useOtherWay({ document, route, skyKnown });
  if (way.status === "idle") return <button type="button" className="og-next__row og-next__turn" onClick={ask} data-testid="next-other-way"><Icon name="other" />Ride it the other way</button>;
  if (way.status !== "ready") {
    return (
      <div className="og-next__way og-next__turn" data-testid="next-other-way" role="status">
        <Icon name="other" />
        <p>{way.status === "checking" ? "Checking the other way…" : way.status === "blocked" ? <><strong>It only goes this way</strong> One-way roads or turns would make it another ride.</> : <><strong>The other way could not be checked</strong> No answer right now.</>}</p>
        {way.status === "failed" ? <button type="button" className="og-secondary" onClick={ask}>Try again</button> : null}
      </div>
    );
  }
  const { ride, verdict } = way;
  const [under, back] = [surfaceChange(ride.surface, surface), backBy(ride.durationSeconds)];
  const against = timeAgainst(ride.durationSeconds, route.durationSeconds);
  return (
    <div className="og-next__way og-next__turn" data-testid="next-other-way" data-kind={verdict?.kind ?? "unknown"}>
      <Icon name="other" />
      <p role="status"><strong>{verdict?.title ?? "The same roads the other way"}</strong> {verdict === null || verdict.detail === null ? null : <span>{verdict.detail}</span>} <span>{formatDuration(ride.durationSeconds)} · {milesWords(ride.distanceMeters)} mi{against === null ? "" : `, ${against}`}</span>{back === null ? null : <> <span data-tone="warn">{back.words}</span></>}{under === null ? null : <> <span>{under}</span></>}</p>
      <button type="button" className="og-secondary" data-testid="next-turn-round" onClick={() => onTurn(ride.line)}>Ride it that way</button>
    </div>
  );
}
