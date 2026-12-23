"use client";
import { useRef, useState, type FormEvent } from "react";

import type { RiderOpportunity } from "@/application/discover/rider-opportunities";
import { createHttpPlaceSearch, type PlaceMatch, type PlaceSearchPort } from "@/application/geocoding/place-search";
import type { ThingsSpot } from "@/application/explore/ride-there";
import type { Coordinate } from "@/domain/ride/types";
import { ThingsRow } from "@/ui/explore/ThingsRow";
import "@/ui/explore/things.css";
import { dayWindow, THINGS_DAYS, useThings, type Lookup, type ThingsDay } from "@/ui/explore/use-things";

const DAY_NAME: Readonly<Record<ThingsDay, string>> = {
  today: "Today",
  weekend: "This weekend",
  "next-weekend": "Next weekend",
};

/** "Dec 25–27", so the rider knows which weekend without working it out. */
function dates(day: ThingsDay, now: Date): string {
  const { from, to } = dayWindow(day, now);
  const last = new Date(to.getTime() - 1);
  const text = (date: Date): string => date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (day === "today") return text(now);
  if (from.toDateString() === last.toDateString()) return text(last);
  return from.getMonth() === last.getMonth() ? `${text(from)}–${last.getDate()}` : `${text(from)} – ${text(last)}`;
}

const SOURCE_NAME: Readonly<Record<string, string>> = {
  "events.henning.rodeo": "Events",
  "osm-rider-places": "Places",
  wikimedia: "Places",
};

/** Source caveats are for the curious, not the headline (owner review 2026-10-04). */
function Gaps({ lookup }: { readonly lookup: Lookup }) {
  const gaps = lookup.part?.sources.filter((source) => source.status !== "ok") ?? [];
  if (gaps.length === 0) return null;
  return (
    <details className="og-things__gaps">
      <summary>Some results may be missing</summary>
      {gaps.map((source) => (
        <p key={source.id}>{SOURCE_NAME[source.id] ?? source.id}: {source.reason ?? "Not every result came back."}</p>
      ))}
    </details>
  );
}

function Skeleton() {
  return (
    <ul className="og-things__list og-things__list--waiting" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map((row) => <li key={row} />)}
    </ul>
  );
}

/** Find somewhere by name: the way on when the phone's location is off. */
function TownSearch({ search, near, onChoose }: {
  readonly search: PlaceSearchPort;
  readonly near: Coordinate | null;
  readonly onChoose: (coordinate: Coordinate, label: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<readonly PlaceMatch[]>([]);
  const [message, setMessage] = useState("");
  const asked = useRef(0);
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (query.trim().length < 2) return;
    const mine = ++asked.current;
    setMessage("Searching…");
    const outcome = await search.search(query, near === null ? {} : { bias: near });
    if (mine !== asked.current) return;
    setMatches(outcome.status === "ok" ? outcome.places.slice(0, 4) : []);
    setMessage(outcome.status !== "ok" ? "Town search is unavailable right now." : outcome.places.length === 0 ? "No town by that name." : "");
  }
  return (
    <div className="og-things__town">
      <form onSubmit={(event) => void submit(event)} role="search">
        <input aria-label="Town or address" placeholder="Town or address" value={query} onChange={(event) => setQuery(event.target.value)} enterKeyHint="search" />
        <button type="submit" className="og-secondary">Search</button>
      </form>
      {message === "" ? null : <p role="status">{message}</p>}
      {matches.length === 0 ? null : (
        <ul>
          {matches.map((match) => (
            <li key={match.id}>
              <button type="button" onClick={() => onChoose(match.coordinate, match.name)}>
                <strong>{match.name}</strong> <span>{match.context}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function spotName(spot: ThingsSpot): string {
  return spot.kind === "town" ? spot.label : spot.kind === "plan" ? "your ride’s start" : "you";
}

export interface ThingsFeedProps {
  /** The start of the ride already being planned, when there is one. */
  readonly readPlanStart?: (() => Promise<Coordinate | null>) | undefined;
  /** The rider's explicit "Ride there". */
  readonly onRideThere?: ((item: RiderOpportunity, spot: ThingsSpot) => Promise<void>) | undefined;
  readonly search?: PlaceSearchPort;
}

const defaultSearch = createHttpPlaceSearch();

export function ThingsFeed({ readPlanStart, onRideThere, search = defaultSearch }: ThingsFeedProps = {}) {
  const [day, setDay] = useState<ThingsDay>("today");
  const [changing, setChanging] = useState(false);
  const [rideProblem, setRideProblem] = useState("");
  const things = useThings(day, readPlanStart);
  const { spot, events, places } = things;
  const now = new Date();

  const rideThere = onRideThere === undefined || spot === null ? undefined : (item: RiderOpportunity) => {
    setRideProblem("");
    void onRideThere(item, spot).catch(() => setRideProblem("That ride could not be started. Try again."));
  };

  // Which day the events on screen are for, when the chosen one is still loading.
  const heldDay = events.previousKey === null ? null : (events.previousKey.split("|")[3] as ThingsDay);
  const held = heldDay !== null && heldDay !== day ? DAY_NAME[heldDay] : null;
  // Over since the list was fetched or saved.
  const upcoming = (events.part?.items ?? []).filter((item) => item.endsAt === null || Date.parse(item.endsAt) > now.getTime());
  const unchecked = events.part !== null && upcoming.length === 0 && events.part.sources.some((source) => source.status === "unavailable");
  // A source that did not answer found nothing out: that is not "no places".
  const placesUnchecked = places.part !== null && places.part.sources.some((source) => source.status === "unavailable");
  const failed = events.failed || places.failed;
  const loading = events.loading || places.loading;

  // Visible words are short enough for one line on a small phone.
  const chip: Readonly<Record<ThingsDay, string>> = { today: "Today", weekend: "Weekend", "next-weekend": "Next wknd" };
  const panel = (
    <div className="og-things__panel">
      {spot === null ? null : (
        <span className="og-select">
          <select aria-label="Riding radius" value={things.radius} onChange={(event) => things.setRadius(event.target.value)}>
            <option value="50">Within 50 miles</option>
            <option value="100">Within 100 miles</option>
            <option value="125">Within 125 miles</option>
          </select>
        </span>
      )}
      <button type="button" className={spot === null ? "og-primary" : "og-secondary"} disabled={things.locating} onClick={() => { setChanging(false); void things.locate(); }}>
        {things.locating ? "Finding you…" : "Use my location"}
      </button>
      {things.locationProblem === null ? null : (
        <p role="alert">
          {things.locationProblem === "refused"
            ? "Location is off for this site. Type a town instead."
            : "Your location could not be read. Type a town instead."}
        </p>
      )}
      <TownSearch search={search} near={spot?.coordinate ?? null} onChoose={(coordinate, label) => { setChanging(false); things.chooseTown(coordinate, label); }} />
    </div>
  );

  return (
    <section className="og-things" aria-label="Things worth riding to" aria-busy={loading || things.starting}>
      <h2 className="sr-only">Things worth riding to</h2>
      {spot === null ? (things.starting ? <Skeleton /> : panel) : (
        <>
          <div className="og-things__bar" role="group" aria-label="Things time">
            {THINGS_DAYS.map((value) => (
              <button type="button" key={value} aria-label={DAY_NAME[value]} aria-pressed={day === value} onClick={() => setDay(value)}>
                {chip[value]}
              </button>
            ))}
            <button type="button" aria-label={`Where and how far: within ${things.radius} miles of ${spotName(spot)}`} aria-expanded={changing} onClick={() => setChanging((value) => !value)}>
              {things.radius} mi
            </button>
          </div>
          {changing ? panel : null}
          <p className="og-things__progress" role="status" data-on={loading ? "true" : "false"}>
            <span className="sr-only">{!loading ? "" : events.loading ? "Checking events…" : "Looking for places…"}</span>
          </p>
          {rideProblem === "" ? null : <p role="alert">{rideProblem}</p>}
          {failed ? (
            <p className="og-things__failed" role="alert">
              Things could not be checked. <button type="button" className="og-secondary" onClick={things.retry}>Try again</button>
            </p>
          ) : null}

          <div data-held={held === null ? "false" : "true"}>
            <h3>
              {held === null ? `${DAY_NAME[day]}, ${dates(day, now)}` : `${held} (finding ${DAY_NAME[day].toLowerCase()}…)`} · near {spotName(spot)}
            </h3>
            {events.part === null ? (events.loading ? <Skeleton /> : null) : upcoming.length === 0 ? (
              <p className="og-things__empty" role="status">
                {unchecked
                  ? "Events could not be checked right now."
                  : `No rider events ${day === "today" ? "left today" : day === "weekend" ? "this weekend" : "next weekend"} within ${things.radius} miles.`}
                {unchecked ? <button type="button" className="og-secondary" onClick={things.retry}>Try again</button> : null}
                {day === "today" && !unchecked ? <button type="button" className="og-secondary" onClick={() => setDay("weekend")}>See this weekend</button> : null}
              </p>
            ) : (
              <ul className="og-things__list">
                {upcoming.map((item) => <ThingsRow key={item.id} item={item} from={spot.coordinate} onRideThere={rideThere} />)}
              </ul>
            )}
            {events.part?.savedAt === undefined ? null : (
              <p className="og-things__note">Saved copy from {new Date(events.part.savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. A newer one is on the way.</p>
            )}
            <Gaps lookup={events} />
          </div>

          <div>
            <h3>Good any day</h3>
            {places.part === null ? (places.loading ? <Skeleton /> : null) : places.part.items.length === 0 ? (
              <p className="og-things__empty" role="status">
                {placesUnchecked ? "Places could not be checked right now." : `No places found within ${things.radius} miles.`}
                {placesUnchecked ? <button type="button" className="og-secondary" onClick={things.retry}>Try again</button> : null}
              </p>
            ) : (
              <ul className="og-things__list">
                {places.part.items.map((item) => <ThingsRow key={item.id} item={item} from={spot.coordinate} onRideThere={rideThere} />)}
              </ul>
            )}
            <Gaps lookup={places} />
          </div>
          <p className="og-things__note">Miles are straight-line. Check times and access before you go.</p>
        </>
      )}
    </section>
  );
}
