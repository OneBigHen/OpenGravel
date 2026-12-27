"use client";

/**
 * "Near you this weekend" (R3-8): up to three rides a rider can reach from
 * where they are standing, in one sideways-scrolling row on a phone.
 *
 * The picks themselves, their order, the mix rule and every weather phrase are
 * decided in `application/explore/weekend-picks`, never here. This component
 * owns the one network job the strip needs: a forecast for each card's start,
 * asked once per visit and shared when two cards start in the same place.
 */

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import type { Coordinate } from "@/domain/ride/types";
import type { CatalogEntry } from "@/application/explore/catalog";
import type { WeatherSnapshot } from "@/application/preparation/providers";
import {
  localDayKey,
  weekendDayPlan,
  weekendPicks,
  weekendStripTitle,
  type WeekendPick,
  type WeekendPickBike,
  type WeekendPickForecastDay,
} from "@/application/explore/weekend-picks";
import { askRoads, roadsAskedAt } from "@/application/planner/road-gate";
import { rememberRoadNews, useLibraryRoadNews } from "@/ui/explore/library-road-news";
import { rememberListPosition } from "@/ui/explore/list-position";
import { awayLabel } from "@/ui/explore/rider-distance";
import { RouteLinePreview } from "@/ui/explore/RouteLinePreview";
import { RideCardFacts } from "@/ui/explore/RideCardFacts";
import { RowMiles } from "@/ui/next/LibraryTabs";

import "./weekend-picks.css";

export interface WeekendPicksProps {
  readonly entries: readonly CatalogEntry[];
  /** The rider's position as `[lon, lat]`; absent means no strip at all. */
  readonly origin?: readonly [number, number] | undefined;
  readonly bike?: WeekendPickBike | null | undefined;
  /** Routes the rider asked Explore not to show. */
  readonly hiddenIds?: ReadonlySet<string> | undefined;
  readonly mapboxToken?: string | undefined;
}

/** At most this many forecast requests per Explore visit, whatever the rider does. */
const MAX_REQUESTS = 3;
/** The rows and their weather come first. */
const ROADS_AFTER_MS = 1_500;

/** Rounded like the conditions chip, so panning a street does not refetch. */
function startKey(entry: CatalogEntry): string | null {
  const start = entry.geometry[0];
  if (start === undefined) return null;
  return `${Math.round(start.lat * 10) / 10},${Math.round(start.lon * 10) / 10}`;
}

/** The two days' weather on one line. */
function Sky({ phrases, testId }: { readonly phrases: readonly string[]; readonly testId: string }) {
  return (
    <span className="og-weekend-row__weather" data-testid={testId}>
      {phrases.map((phrase, index) => <span key={`${index}-${phrase}`}>{phrase.replace(": ", " ")}</span>)}
    </span>
  );
}

/** The redesign's Library: a weekend ride is a row like every other, plus the two days' weather. */
function PickRow({ pick, sameSky }: { readonly pick: WeekendPick; readonly sameSky: boolean }) {
  const { entry } = pick;
  const news = useLibraryRoadNews(entry.id);
  const away = awayLabel(pick.distanceKm);
  return (
    <li className="og-explore-card og-explore-card--ride" data-testid="weekend-pick">
      <Link className="og-explore-card__link" href={`/explore/${encodeURIComponent(entry.id)}`} onClick={(event) => rememberRow(event, entry.id)}>
        <RouteLinePreview line={entry.previewGeometry ?? entry.geometry} name={entry.name} className="og-explore-card__preview og-routes__shape" square />
        <span className="og-explore-card__body">
          <strong className="og-explore-card__title">{entry.name}</strong>
          {news === null ? null : <span className="og-library-news" data-testid="row-road-news">{news}</span>}
          {sameSky ? null : <Sky phrases={pick.weather} testId="weekend-pick-weather" />}
          <RideCardFacts entry={entry} className="og-explore-card__facts" away={away} />
        </span>
        <RowMiles meters={(entry.distanceKm ?? 0) * 1000} minutes={entry.estimatedTimeMinutes} timed />
      </Link>
    </li>
  );
}

/** Remembers the rider's place in the list, unless the tap opens its own tab. */
function rememberRow(event: MouseEvent, routeId: string): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  rememberListPosition(window.scrollY, Date.now(), { routeId, search: window.location.search });
}

export function WeekendPicks({ entries, origin, bike, hiddenIds }: WeekendPicksProps) {
  const [now] = useState(() => new Date());
  const plan = useMemo(() => weekendDayPlan(now), [now]);
  const title = useMemo(() => weekendStripTitle(now), [now]);
  const dayLabels = useMemo(() => plan.map((day) => day.label), [plan]);
  /** Fetch each card start once per visit, even when the position changes. */
  const requested = useRef(new Set<string>());
  const [forecasts, setForecasts] = useState<ReadonlyMap<string, readonly WeekendPickForecastDay[]>>(
    () => new Map<string, readonly WeekendPickForecastDay[]>(),
  );

  /** When the Weather Service answer was read, so the rider can judge its age. */
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);

  const basePicks = useMemo(
    () => weekendPicks({
      entries,
      dayLabels,
      ...(origin === undefined ? {} : { position: origin }),
      ...(bike === undefined || bike === null ? {} : { bike }),
      ...(hiddenIds === undefined ? {} : { hiddenIds }),
    }),
    [bike, dayLabels, entries, hiddenIds, origin],
  );

  const controllers = useRef<AbortController[]>([]);
  // Leaving Explore stops the requests and ends the visit; a new visit asks again.
  useEffect(() => () => {
    for (const controller of controllers.current) controller.abort();
    controllers.current = [];
    requested.current.clear();
  }, []);

  useEffect(() => {
    if (basePicks === null) return;
    // One request per distinct start; the answer serves every card that starts there.
    const idsByKey = new Map<string, { readonly ids: string[]; readonly at: Coordinate }>();
    for (const pick of basePicks) {
      const key = startKey(pick.entry);
      const at = pick.entry.geometry[0];
      if (key === null || at === undefined) continue;
      const known = idsByKey.get(key);
      if (known === undefined) idsByKey.set(key, { ids: [pick.entry.id], at });
      else known.ids.push(pick.entry.id);
    }
    for (const [key, { ids, at }] of idsByKey) {
      if (requested.current.has(key) || requested.current.size >= MAX_REQUESTS) continue;
      requested.current.add(key);
      const controller = new AbortController();
      controllers.current.push(controller);
      // The start itself, near enough: the rounded one can be in the sea.
      void fetch(`/api/weather?lat=${Number(at.lat.toFixed(2))}&lon=${Number(at.lon.toFixed(2))}`, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: { readonly snapshot?: WeatherSnapshot } | null) => {
          if (controller.signal.aborted) return;
          const snapshot = body?.snapshot;
          if (snapshot === undefined || !Array.isArray(snapshot.forecast)) return;
          const days = plan.map((day) => ({
            label: day.label,
            periods: snapshot.forecast.filter((period) => localDayKey(new Date(period.startTime)) === day.dayKey),
          }));
          setFetchedAt((previous) => previous ?? snapshot.fetchedAt);
          setForecasts((previous) => {
            const next = new Map(previous);
            for (const id of ids) next.set(id, days);
            return next;
          });
        })
        .catch(() => undefined);
    }
  }, [basePicks, plan]);

  const picks = useMemo(
    () => weekendPicks({
      entries,
      dayLabels,
      forecasts,
      ...(origin === undefined ? {} : { position: origin }),
      ...(bike === undefined || bike === null ? {} : { bike }),
      ...(hiddenIds === undefined ? {} : { hiddenIds }),
    }),
    [bike, dayLabels, entries, forecasts, hiddenIds, origin],
  );

  const readAt = fetchedAt === null || !Number.isFinite(Date.parse(fetchedAt))
    ? ""
    : new Date(fetchedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  // Near each other they share a sky: said once above them, so each row says what is different about its ride.
  const sameSky = picks !== null && picks.length > 1 && picks.every(({ weather }) => weather.join() === picks[0]!.weather.join());

  // Their roads are asked about once the rows are up: a closed one is said here, not only after a tap.
  const ids = picks?.map(({ entry }) => entry.id).join(",") ?? "";
  const askedRoads = useRef("");
  useEffect(() => {
    if (basePicks === null || ids === "" || askedRoads.current === ids) return;
    const timer = setTimeout(() => {
      askedRoads.current = ids;
      for (const { entry } of basePicks.filter((pick) => pick.entry.geometry.length >= 2)) {
        void askRoads(entry.geometry).then((roads) => { if (roads.answered && roads.check !== null) rememberRoadNews(entry.id, roads.check, roadsAskedAt(entry.geometry) ?? Date.now()); });
      }
    }, ROADS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [basePicks, ids]);

  // No position, no strip. Nothing else on the page depends on this.
  if (picks === null || picks.length === 0) return null;

  return (
    <section className="og-weekend" data-rows="" data-testid="weekend-picks" aria-labelledby="weekend-picks-title">
      <div className="og-weekend__head">
        <h2 id="weekend-picks-title">{title}</h2>
        {readAt === "" ? null : <span className="og-weekend__count" data-testid="weekend-forecast-read">Forecast {readAt}</span>}
      </div>
      {sameSky ? <p className="og-weekend__sky"><Sky phrases={picks[0]!.weather} testId="weekend-sky" /></p> : null}
      <ul className="og-explore__list" aria-label={title}>
        {picks.map((pick) => <PickRow key={pick.entry.id} pick={pick} sameSky={sameSky} />)}
      </ul>
    </section>
  );
}
