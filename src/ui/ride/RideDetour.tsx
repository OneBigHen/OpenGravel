"use client";

/**
 * Back on track and a stop ahead (UX rework phase 9; SwitchBack parity for
 * off-route recovery and "detour to fuel").
 *
 * Off the line, the ride replans by itself; this block says so, and offers the
 * same thing as a button for a rider who wants it now. "Add a stop" asks the two
 * quick questions — Gas and Food along the rest of the route, nearest first — and
 * then the wider one: the app's own place search, ordered by distance ahead
 * (`RideStopSearch`), so a coffee, a motel or a town can become the next stop
 * without leaving the ride. Either way one tap routes through the chosen place
 * and on to the stops still ahead.
 */

import { useEffect, useEffectEvent, useState } from "react";

import {
  METERS_PER_MILE,
  nextPassAlong,
  riderAlong,
  type AlongStop,
  type LngLat,
  type MapLayersSource,
} from "@/application/map-layers";
import type { PlaceSearchPort } from "@/application/geocoding/place-search";
import type { RerouteDetour } from "@/application/ride-session/guided-reroute";
import type { Coordinate } from "@/domain/ride/types";

import { RideStopSearch } from "./RideStopSearch";

export interface RideDetourProps {
  readonly offRoute: boolean;
  readonly busy: boolean;
  readonly message: string | null;
  readonly error: string | null;
  readonly routeLine: readonly Coordinate[];
  /** The last known position: enough to list what is ahead. */
  readonly position: Coordinate | null;
  /** Whether the fix is fresh and accurate enough to replan from. */
  readonly fixGood: boolean;
  readonly source?: MapLayersSource | undefined;
  /**
   * Whether this block is showing something the rider is reading right now (the
   * Gas/Food picker, its loading note, or a station list). The ride sheet uses
   * it to keep itself open: a list that vanishes mid-decision is worse than no
   * list at all.
   */
  readonly onHoldChange?: (held: boolean) => void;
  /** The app's own place search, for "search along this ride". */
  readonly search?: PlaceSearchPort | undefined;
  /** How far along the line the navigation holds the rider, or `null` when it can't say. */
  readonly alongMeters?: number | null;
  /**
   * The map's search button was pressed: show the stop finder alone, on Gas,
   * with a way back to the map. Without it this is one block of the ride menu.
   */
  readonly onCloseFinder?: (() => void) | undefined;
  /** The ride's own distance and time left, so a stop's cost is measured. */
  readonly remainingMeters?: number | null;
  readonly remainingSeconds?: number | null;
  readonly onReroute: (detour?: RerouteDetour) => void;
  readonly onEasierWayBack: () => void;
  readonly onTurnAround: () => void;
}

/** How far ahead "Add a stop" looks: a tank's worth for most bikes. */
const LOOK_AHEAD_METERS = 120 * METERS_PER_MILE;
const MAX_CHOICES = 6;
/** Closer than this the rider is at it, or past it. */
const JUST_PASSED_METERS = 150;

/** What "Add a stop" can look for along the rest of the route. */
type StopKind = "fuel" | "food";

const STOP_COPY: Readonly<Record<StopKind, { readonly plural: string; readonly noun: string }>> = {
  fuel: { plural: "gas stations", noun: "Gas" },
  food: { plural: "places to eat", noun: "Food" },
};

type FuelAhead =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly stops: readonly { readonly stop: AlongStop; readonly aheadMeters: number }[] };

function miles(meters: number): string {
  const value = meters / METERS_PER_MILE;
  return value < 10 ? value.toFixed(1) : String(Math.round(value));
}

export function RideDetour({ offRoute, busy, message, error, routeLine, position, fixGood, source, onHoldChange, search, alongMeters = null, onCloseFinder, remainingMeters = null, remainingSeconds = null, onReroute, onEasierWayBack, onTurnAround }: RideDetourProps) {
  const [kind, setKind] = useState<StopKind | null>(null);
  const [fuel, setFuel] = useState<FuelAhead | null>(null);
  const finder = onCloseFinder !== undefined;
  const [opened, setAdding] = useState(false);
  const adding = opened || finder;
  const hasLine = routeLine.length >= 2 && position !== null;
  // Gas and Food are POI layers along the line; the search only needs the
  // geocoder, so each fails on its own and one still works without the other.
  const canFindStops = source?.along !== undefined && hasLine;
  const canAddStop = hasLine && (canFindStops || search !== undefined);

  // What this block is showing that the rider needs to keep: the picker, the
  // status line while a search runs, and the result list. Reported up so the
  // sheet's 8 s idle clock does not take it away.
  const holding = adding || fuel !== null;
  useEffect(() => {
    onHoldChange?.(holding);
  }, [holding, onHoldChange]);
  // A block that unmounts (the ride ended) releases the hold it was keeping.
  useEffect(() => () => onHoldChange?.(false), [onHoldChange]);

  const findStops = (next: StopKind): void => {
    if (source?.along === undefined || position === null) return;
    const line: readonly LngLat[] = routeLine.map((point) => [point.lon, point.lat] as const);
    const here = riderAlong(line, [position.lon, position.lat], alongMeters);
    setKind(next);
    setFuel({ status: "loading" });
    void source.along(line, next).then(
      (result) => {
        if (!result.available) {
          setFuel({ status: "unavailable" });
          return;
        }
        const ahead = result.stops
          .map((stop) => {
            const { geometry } = stop.feature;
            // A road ridden out and home again passes a stop twice: the next time counts.
            const pass = geometry.type === "Point" ? nextPassAlong(line, geometry.coordinates, here + JUST_PASSED_METERS) : stop;
            return { stop, aheadMeters: pass.alongMeters - here };
          })
          .filter((entry) => entry.aheadMeters >= JUST_PASSED_METERS && entry.aheadMeters < LOOK_AHEAD_METERS)
          .sort((a, b) => a.aheadMeters - b.aheadMeters)
          .slice(0, MAX_CHOICES);
        setFuel({ status: "ready", stops: ahead });
      },
      () => setFuel({ status: "unavailable" }),
    );
  };
  // The search button is nearly always a question about gas, so it opens on the answer.
  const askGas = useEffectEvent((): void => findStops("fuel"));
  useEffect(() => {
    if (!finder) return;
    const timer = window.setTimeout(() => askGas(), 0);
    return () => window.clearTimeout(timer);
  }, [finder]);
  const done = (): void => {
    setFuel(null);
    setKind(null);
    setAdding(false);
    onCloseFinder?.();
  };
  const copy = STOP_COPY[kind ?? "fuel"];

  const answer = fuel === null ? null : fuel.status === "loading" ? (
        <p className="og-ride__detour-note" role="status">Finding {copy.plural} along the rest of your route…</p>
      ) : fuel.status === "unavailable" ? (
        <p className="og-ride__detour-note" role="status">Stops are unavailable right now.</p>
      ) : fuel.stops.length === 0 ? (
        <p className="og-ride__detour-note" role="status">No {copy.plural} within a mile of the route in the next 120 mi.</p>
      ) : (
        <ul className="og-ride__fuel" aria-label={`${copy.noun} ahead`} data-testid="ride-fuel-list">
          {fuel.stops.map(({ stop, aheadMeters }) => {
            const point = stop.feature.geometry.type === "Point" ? stop.feature.geometry.coordinates : null;
            return (
              <li key={stop.feature.id} className="og-ride__fuel-row">
                <span className="og-ride__fuel-ahead">{miles(aheadMeters)} mi</span>
                <span className="og-ride__fuel-name">
                  {stop.feature.name}
                  <small>{stop.offMeters < 160 ? "On your route" : `${miles(stop.offMeters)} mi off route`}</small>
                </span>
                {point === null ? null : (
                  <button
                    type="button"
                    className="og-ride__action og-ride__action--primary og-ride__fuel-go"
                    disabled={busy || !fixGood}
                    title={fixGood ? undefined : "Routing needs a fresh, accurate GPS fix."}
                    aria-label={`Route via ${stop.feature.name}`}
                    onClick={(): void => {
                      done();
                      onReroute({ coordinate: { lon: point[0], lat: point[1] }, label: stop.feature.name });
                    }}
                  >
                    Go
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      );

  const quick = (["fuel", "food"] as const).map((id) => ({
    id: `ride-${id}-ahead`, label: STOP_COPY[id].noun, pressed: kind === id, onPress: (): void => findStops(id),
  }));

  return (
    <section className="og-ride__detour" aria-label="Route changes" data-testid="ride-detour" data-off-route={offRoute ? "true" : "false"}>
      {/* Off the line with nothing in flight, the top card already says so. */}
      {message === null && error === null ? null : (
        <p
          className="og-ride__detour-status"
          data-testid="ride-reroute-status"
          data-tone={error !== null ? "error" : busy ? "info" : "done"}
          role="status"
        >
          {error ?? message}
        </p>
      )}
      {/* Plain 56 px rows, one thing each, in the order a rider needs them:
          a stop first, then a new route from here. The rarer changes wait
          behind "More". */}
      {finder ? (
        <header className="og-ride-search__head">
          <h2>Stops ahead</h2>
          <button type="button" className="og-ride__action" data-testid="ride-finder-close" onClick={done}>Close</button>
        </header>
      ) : !canAddStop ? null : (
        <div className="og-ride__sheet-rows">
          <button
            type="button"
            className="og-ride__sheet-row"
            data-testid="ride-add-stop"
            aria-expanded={adding}
            disabled={busy}
            onClick={(): void => {
              setAdding(!adding);
              if (adding) {
                setKind(null);
                setFuel(null);
              }
            }}
          >
            <span className="og-ride__sheet-row-label">Add a stop</span>
            <span className="og-ride__sheet-row-hint">Gas, food or anywhere</span>
          </button>
        </div>
      )}
      {!adding || !canAddStop ? null : (
        <>
          {/* Without a place search, gas and food still stand on their own. */}
          {search !== undefined ? null : (
            <>
              {!canFindStops ? null : (
                <div className="og-ride__detour-actions" role="group" aria-label="Add a stop">
                  {quick.map((choice) => (
                    <button key={choice.id} type="button" className="og-ride__action" data-testid={choice.id} aria-pressed={choice.pressed} disabled={busy} onClick={choice.onPress}>
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}
              {answer}
            </>
          )}
          {/* The search box first, one row of quick choices, then one list:
              gas until the rider asks for something else. */}
          <RideStopSearch
            mode="along"
            search={search}
            lead={canFindStops ? quick : []}
            leadAnswer={answer}
            alongMeters={alongMeters}
            position={position}
            routeLine={routeLine}
            remainingMeters={remainingMeters}
            remainingSeconds={remainingSeconds}
            busy={busy}
            fixGood={fixGood}
            onGo={(place): void => {
              done();
              onReroute({ coordinate: place.coordinate, label: place.name });
            }}
          />
        </>
      )}
      {finder ? null : (
        <>
      <div className="og-ride__sheet-rows">
        <button
          type="button"
          className="og-ride__sheet-row"
          data-testid="ride-reroute"
          disabled={busy || !fixGood}
          aria-busy={busy ? "true" : undefined}
          title={fixGood ? undefined : "Rerouting needs a fresh, accurate GPS fix."}
          onClick={(): void => onReroute()}
        >
          <span className="og-ride__sheet-row-label">{busy ? "Routing…" : "New route from here"}</span>
        </button>
      </div>
      <details className="og-ride__more" data-testid="ride-more">
        <summary className="og-ride__action">More</summary>
        <div className="og-ride__detour-actions">
          <button
            type="button"
            className="og-ride__action"
            data-testid="ride-easier-way-back"
            disabled={busy || !fixGood}
            title={fixGood ? undefined : "An easier return needs a fresh, accurate GPS fix."}
            onClick={onEasierWayBack}
          >
            Easier way back
          </button>
          <button
            type="button"
            className="og-ride__action"
            data-testid="ride-turn-around"
            disabled={busy || !fixGood}
            title={fixGood ? undefined : "Turn Around needs a fresh, accurate GPS fix."}
            onClick={onTurnAround}
          >
            Turn around
          </button>
        </div>
      </details>
        </>
      )}
    </section>
  );
}
