"use client";

/**
 * "Lunch halfway: Dutch Kitchen · mile 41 · on your route · open till 8 pm ·
 * you get there about 12:10 pm", with one tap to add it as a stop.
 *
 * Only for a ride of two hours or more with no stops of its own. The along-route
 * food search runs once per route on the middle stretch only (a few provider
 * calls, cached by the server); the pick is ranked locally against the
 * departure, so changing when the ride leaves asks nothing again. A provider
 * that fails, or a middle with nothing local and open, says nothing.
 */

import { useEffect, useMemo, useState } from "react";

import type { AlongStop, LngLat, MapLayersSource } from "@/application/map-layers";
import {
  HALFWAY_MIN_SECONDS,
  halfwayDetail,
  halfwayMeal,
  halfwayStretch,
  pickHalfwayStops,
  type HalfwayPick,
  type HalfwayStretch,
} from "@/application/places/halfway-stop";
import type { Coordinate } from "@/domain/ride/types";
import { LayerGlyph } from "@/ui/layers/LayerIcon";

export interface HalfwayRoute {
  readonly routeId: string;
  readonly geometry: readonly Coordinate[];
  readonly durationSeconds: number;
}

interface Found {
  readonly routeId: string;
  readonly stretch: HalfwayStretch;
  readonly stops: readonly AlongStop[];
}

/** The along-route food search on the route's middle stretch, once per route. */
export function useHalfwayStops(route: HalfwayRoute | null, source: MapLayersSource | undefined): Found | null {
  const long = route !== null && Number.isFinite(route.durationSeconds) && route.durationSeconds >= HALFWAY_MIN_SECONDS;
  // The id plus the line's length and ends: a re-routed line under the same id asks again.
  const first = route?.geometry[0];
  const last = route?.geometry.at(-1);
  const routeId = long && first !== undefined && last !== undefined
    ? `${route.routeId}|${route.geometry.length}|${first.lat.toFixed(5)},${first.lon.toFixed(5)}|${last.lat.toFixed(5)},${last.lon.toFixed(5)}|${Math.round(route.durationSeconds)}`
    : null;
  const stretch = useMemo(
    () => (long ? halfwayStretch(route.geometry.map((point): LngLat => [point.lon, point.lat])) : null),
    // `routeId` names the line; a new object for the same line is the same question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routeId],
  );
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    if (routeId === null || stretch === null || source?.along === undefined) return;
    const controller = new AbortController();
    void source.along(stretch.line, "food", controller.signal).then(
      (result) => {
        if (!controller.signal.aborted && result.available) setFound({ routeId, stretch, stops: result.stops });
      },
      () => {},
    );
    return () => controller.abort();
  }, [routeId, stretch, source]);
  return routeId !== null && found?.routeId === routeId ? found : null;
}

export interface HalfwayReading {
  readonly title: string;
  readonly detail: string;
  readonly pick: HalfwayPick;
}

/** The line's words for this search and departure, or `null` to stay quiet. */
export function halfwayReading(found: Found | null, durationSeconds: number, departureMs: number | null, timeZone: string | null): HalfwayReading | null {
  if (found === null || departureMs === null) return null;
  const picks = pickHalfwayStops(found.stops, { departureMs, durationSeconds, stretch: found.stretch });
  const pick = picks[0];
  if (pick === undefined) return null;
  const others = picks.slice(1).map((other) => `${other.name} (mile ${Math.round(other.mile)})`);
  return {
    title: `${halfwayMeal(pick.arrivalMs, pick.zone ?? timeZone)} halfway: ${pick.name}`,
    detail: [halfwayDetail(pick, timeZone), ...(others.length === 0 ? [] : [`or ${others.join(" or ")}`])].join(" · "),
    pick,
  };
}

export function HalfwayStopLine({ reading, onAdd }: { readonly reading: HalfwayReading; readonly onAdd?: ((pick: HalfwayPick) => void) | undefined }) {
  return (
    <div className="og-rider-line og-halfway" data-testid="halfway-stop">
      <LayerGlyph id="food" className="og-rider-line__glyph" />
      <span>
        <strong>{reading.title}</strong> <span className="og-rider-line__detail">{reading.detail}</span>
        {onAdd === undefined ? null : (
          <button type="button" className="og-secondary og-rider-line__action" data-testid="halfway-add" onClick={() => onAdd(reading.pick)}>
            Add as a stop
          </button>
        )}
      </span>
    </div>
  );
}
