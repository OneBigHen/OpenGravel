import { useState } from "react";

import { laneWords, lanesForTurn, type LaneApproach, type LaneArrow } from "@/application/water/lanes";

import "./ride-lanes.css";

const PATHS: Readonly<Record<LaneArrow, string>> = {
  straight: "M12 21V4m-5 5 5-5 5 5",
  left: "M15 21v-8a4 4 0 0 0-4-4H4m5-5L4 9l5 5",
  right: "M9 21v-8a4 4 0 0 1 4-4h7m-5-5 5 5-5 5",
  "slight-left": "M15 21v-7L6 5m0 7V5h7",
  "slight-right": "M9 21v-7l9-9m0 7V5h-7",
  uturn: "M17 21V10a5 5 0 0 0-10 0v8m-4-4 4 4 4-4",
};

/** The measured place of one turn shifts by a few meters as the rider comes to it. */
const SAME_TURN_METERS = 25;

/** The lanes before this turn as they are painted, the ones to be in lit. Nothing when they are not mapped or do not help. */
export function RideLanes({ approaches, turnMeters, riderMeters, glyph }: {
  readonly approaches: readonly LaneApproach[] | undefined;
  readonly turnMeters: number | null;
  readonly riderMeters: number | null;
  readonly glyph: string;
}) {
  // Where the rider was when this turn became the next one: its marks stay up until it is made, also once they are ridden over.
  const [since, setSince] = useState<{ readonly turnMeters: number; readonly glyph: string; readonly fromMeters: number } | null>(null);
  const known = approaches !== undefined && turnMeters !== null && riderMeters !== null;
  const same = known && since !== null && since.glyph === glyph && Math.abs(since.turnMeters - turnMeters) < SAME_TURN_METERS;
  if (known && !same) setSince({ turnMeters, glyph, fromMeters: riderMeters });
  const lanes = !known ? null : lanesForTurn(approaches, turnMeters, same ? since.fromMeters : riderMeters, glyph);
  if (lanes === null) return null;
  return (
    <div className="og-ride-lanes" role="img" aria-label={laneWords(lanes)} data-testid="ride-lanes">
      {lanes.map(({ arrow, use }, nth) => (
        <svg key={nth} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-use={use || undefined} data-arrow={arrow}><path d={PATHS[arrow]} /></svg>
      ))}
    </div>
  );
}
