"use client";

import { useMemo } from "react";

import { formatDistance } from "@/application/planner/measurements";
import type { Stretch } from "@/application/planner/stretch-extent";
import { milesWords } from "@/application/planner/surface-facts";
import { chainage } from "@/application/ride-session/rejoin-splice";
import { heldOff, lineOfRoad, roadsOf, sameRoad, type MarkedRoad } from "@/application/roads/marked-roads";
import { distanceToLineMeters } from "@/domain/road/spans";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";
import { RouteLinePreview } from "@/ui/explore/RouteLinePreview";
import { Icon } from "@/ui/next/icons";
import type { MarkRoad } from "@/ui/next/useRoadMarks";

/** "River Rd", "River Rd and Mill Rd", "River Rd and 2 more". */
const listed = (names: readonly string[]): string => (names.length < 3 ? names.join(" and ") : `${names[0]} and ${names.length - 1} more`);

/** The ride still uses a road never wanted: said wherever the ride is. `null` when it does not. */
export function neverWarning(marks: readonly MarkedRoad[], line: readonly Coordinate[]): string | null {
  const { on } = heldOff(marks, line);
  if (on.length === 0) return null;
  const meters = on.reduce((sum, road) => sum + road.meters, 0);
  return meters === 0 ? `Goes by ${listed(on.map(({ name }) => name))}` : `Takes ${milesWords(meters)} mi of ${listed(on.map(({ name }) => name))}`;
}

const SHOWN_ON_RIDE = 4;

/** The ride's main roads: a tap shows one on the map, the star saves it, the other keeps rides off it. */
export function RoadsOnRide({ line, instructions, distanceMeters, marks, onMark, onForget, onShow }: {
  readonly line: readonly Coordinate[];
  readonly instructions: readonly RouteInstruction[] | undefined;
  readonly distanceMeters: number | undefined;
  readonly marks: readonly MarkedRoad[];
  readonly onMark: MarkRoad;
  readonly onForget: (id: string) => void;
  readonly onShow: (stretch: Stretch) => void;
}) {
  const roads = useMemo(() => {
    // The ride's own length and its line's differ a little; the map is asked in the ride's.
    const scale = distanceMeters === undefined ? 1 : distanceMeters / Math.max(1, chainage(line).at(-1) ?? 1);
    return roadsOf(line, instructions, SHOWN_ON_RIDE).map((road) => ({ ...road, line: lineOfRoad(line, road), stretch: { fromMeters: road.fromMeters * scale, toMeters: road.toMeters * scale } }));
  }, [line, instructions, distanceMeters]);
  const kept = useMemo(() => heldOff(marks, line).off, [marks, line]);
  const warning = useMemo(() => neverWarning(marks, line), [marks, line]);
  if (roads.length === 0 && kept.length === 0 && warning === null) return null;
  return (
    <div className="og-next__road-marks" role="group" aria-label="Roads on this ride" data-testid="next-roads-on-ride">
      {warning === null ? null : <p className="og-next__told" data-tone="warn" data-testid="next-never-on">{`${warning}, which you never want`}</p>}
      {kept.length === 0 ? null : <p className="og-next__told" data-testid="next-never-off">{`Stays off ${listed(kept)}`}</p>}
      {roads.map((road) => {
        const mark = marks.find((each) => sameRoad(each.line, road.line));
        const toggle = (kind: MarkedRoad["mark"]) => () => { if (mark?.mark === kind) onForget(mark.id); else onMark(kind, road.name, road.line); };
        return (
          <div key={road.name} data-testid="next-road">
            <button type="button" onClick={() => onShow(road.stretch)}><span>{road.name}</span><small>{`${milesWords(road.toMeters - road.fromMeters)} mi`}</small></button>
            <button type="button" className="og-next__square" aria-pressed={mark?.mark === "like"} aria-label={`Save ${road.name}`} onClick={toggle("like")}><Icon name="star" /></button>
            <button type="button" className="og-next__square" data-never aria-pressed={mark?.mark === "never"} aria-label={`Never ride ${road.name} again`} onClick={toggle("never")}><Icon name="never" /></button>
          </div>
        );
      })}
    </div>
  );
}

export interface SavedRoadsAsk {
  readonly marks: readonly MarkedRoad[];
  /** What a tap does: "Loops along it", or a road in the trip there is. */
  readonly joins: boolean;
  readonly onRide: (road: MarkedRoad) => void;
}

const SHOWN_SAVED = 5;

/** The roads the rider saved, nearest first: one tap from a ride along one. */
export function SavedRoads({ marks, joins, onRide, from }: SavedRoadsAsk & { readonly from: Coordinate | undefined }) {
  const roads = useMemo(() => marks.filter(({ mark, line }) => mark === "like" && line.length > 1)
    .map((road) => ({ road, meters: chainage(road.line).at(-1) ?? 0, away: from === undefined ? null : distanceToLineMeters(from, road.line) }))
    .sort((a, b) => (a.away ?? 0) - (b.away ?? 0)).slice(0, SHOWN_SAVED), [marks, from]);
  if (roads.length === 0) return null;
  return (
    <section className="og-next__roads" aria-labelledby="next-saved-roads" data-testid="next-saved-roads">
      <h2 id="next-saved-roads">Roads you saved</h2>
      <ul className="og-next__near">
        {roads.map(({ road, meters, away }) => {
          const name = road.name ?? "A road with no name";
          return (
            <li key={road.id}>
              <button type="button" aria-label={`${joins ? "Add" : "Find loops along"} ${name}, ${formatDistance(meters)}${away === null ? "" : `, ${formatDistance(away)} away`}`} onClick={() => onRide(road)}>
                <RouteLinePreview line={road.line} name={name} className="og-next__near-line og-routes__shape" square />
                <span><strong>{name}</strong><small>{`${formatDistance(meters)} · ${joins ? "add to this ride" : "loops along it"}`}</small></span>
                {away === null ? null : <span className="og-place-search__miles">{formatDistance(away)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
