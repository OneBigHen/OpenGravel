"use client";

import { formatDuration, METERS_PER_MILE } from "@/application/planner/measurements";
import { timeAgainst } from "@/application/planner/other-way";
import { milesWords } from "@/application/planner/surface-facts";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import { Icon } from "@/ui/next/icons";
import { measuredSurface } from "@/ui/next/ride-numbers";
import { useFreshHome, type BackBy, type ReadRides } from "@/ui/next/useFreshHome";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The answer comes in lower than the button that asked for it. */
const intoView = (button: HTMLElement | null): void => button?.scrollIntoView?.({ block: "nearest" });

/** "38 of 65 mi new to you", and a way home over roads that are. Nothing at all without recorded rides to go by. */
export function NewToYou({ document, route, readRides, onTake, looseMeters, backBy }: {
  readonly document: RideDocument;
  readonly route: PlannerActiveRoute;
  readonly readRides: ReadRides | undefined;
  /** Takes the ride with the other way home, along the line that was checked. */
  readonly onTake: ((line: readonly Coordinate[]) => void) | undefined;
  /** What this ride has off the pavement, or `null` when nobody measured it. */
  readonly looseMeters: number | null;
  readonly backBy: BackBy;
}) {
  const { newness, recorded, offered, looking, answer, look } = useFreshHome({ document, route, readRides, backBy });
  if (newness === null) return null;
  const { newMeters, totalMeters } = newness;
  const [fresh, total] = [milesWords(newMeters), milesWords(totalMeters)];
  const found = answer?.status === "found" ? answer : null;
  const back = found === null ? null : backBy(found.ride.durationSeconds);
  const against = found === null ? null : timeAgainst(found.ride.durationSeconds, route.durationSeconds);
  const surface = found === null ? null : measuredSurface(found.ride.surface);
  const loose = found === null || found.ride.surface === null ? null : found.ride.surface.gravel + found.ride.surface.dirt;
  // Trading gravel for new roads, or the other way, is the rider's choice to make knowingly.
  const trade = loose === null || looseMeters === null || Math.abs(loose - looseMeters) < METERS_PER_MILE ? "" : `. As it stands ${milesWords(looseMeters)} mi unpaved`;
  return (
    <div className="og-next__way" data-testid="next-new-to-you">
      <Icon name="star" />
      <p>
        <strong>{newMeters < 160 ? "You have ridden all of this before" : totalMeters - newMeters < 160 ? `All ${total} mi are new to you` : `${fresh} of ${total} mi are new to you`}</strong>
        <span>{`Going by ${recorded === 1 ? "your 1 recorded ride" : `your ${recorded} recorded rides`}`}</span>
      </p>
      {!offered || onTake === undefined ? null : found !== null ? (
        <>
          <p role="status" data-testid="next-fresh-home"><strong>{`${milesWords(found.newMeters)} mi new with another way home`}</strong>
            <span>The way out stays the same</span>
            <span>{formatDuration(found.ride.durationSeconds)} · {milesWords(found.ride.distanceMeters)} mi{against === null ? "" : `, ${against}`}</span>
            {back === null ? null : <span data-tone="warn">{back.words}</span>}
            {surface === null ? null : <span>{capital(surface.value === null ? surface.unit : `${surface.value} ${surface.unit}`)}{trade}</span>}</p>
          <button type="button" className="og-secondary" data-testid="next-take-fresh-home" ref={intoView} onClick={() => onTake(found.ride.line)}>Come home that way</button>
        </>
      ) : looking ? <p role="status">Looking for another way home…</p>
        : answer?.status === "none" ? <p role="status">{answer.late ? "The new ways home would get you back too late." : "No better way home on new roads for a ride this long."}</p>
        : <button type="button" className="og-secondary" data-testid="next-look-fresh-home" onClick={look}>{answer === null ? "Find a new way home" : "No answer. Try again"}</button>}
    </div>
  );
}
