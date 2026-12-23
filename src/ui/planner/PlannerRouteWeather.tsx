"use client";

/**
 * The planned ride's weather, bound to the ride's own departure
 * (MAP-EXPERIENCE-NEXT Wave 2, item 7).
 *
 * The strip itself is a projection of `useRouteWeather`; what this wrapper owns
 * is the subject it is asked about. The departure is the same one the briefing
 * and the map's daylight split use — an arrive-by ride leaves when it must, a
 * future ride leaves at its authored instant, and a "now" ride leaves now — so
 * two surfaces cannot describe different hours of the same ride.
 *
 * Each sample uses its actual ETA to select the provider’s hourly reading.
 */

import type { PlannerPreparationRoute } from "@/application/preparation/planner-context";
import type { DepartureIntent, RideIntent, TimeIntent } from "@/domain/ride/types";
import { lingerSeconds } from "@/application/planner/arrive-by";
import { plannerDepartureOf, useMinuteClock, usePlannerDaylight } from "@/ui/planner/hooks/usePlannerDaylight";
import { conditions } from "@/application/weather/ride-conditions";
import { formatDuration } from "@/application/planner/measurements";
import { sunriseOnDepartureDay, sunsetOnDepartureDay, type SunState } from "@/application/long-trip/daylight";
import { WeatherGlyph, routeWeatherGlyph, RouteWeatherStrip } from "@/ui/weather/RouteWeatherStrip";
import { useRouteWeather, type RouteWeatherSubject } from "@/ui/weather/useRouteWeather";
import { DirtAfterRainLine, dirtAfterRainWarns, useDirtAfterRain } from "@/ui/weather/DirtAfterRain";
import type { DirtRunShare } from "@/application/weather/dirt-after-rain";
import type { RouteInstruction } from "@/domain/route/types";
import { RideFeelLine, SunGlareLine, rideFeelOf, underTheSky, useSunGlare } from "@/ui/weather/RiderForecast";
import { BestTimeLine, bestTimeReading } from "@/ui/weather/BestTimeToRide";
import { useRideWindow } from "@/ui/weather/useRideWindow";

function departureDaylight(start: RouteWeatherSubject["line"][number] | undefined, departure: string): SunState | null {
  if (start === undefined) return null;
  const sunrise = sunriseOnDepartureDay(start, departure);
  const sunset = sunsetOnDepartureDay(start, departure);
  if (sunrise === null || sunset === null) return null;
  const dawn = Date.parse(sunrise), dusk = Date.parse(sunset.sunset), instant = Date.parse(departure);
  if (dawn >= dusk) return null;
  return instant < dawn || instant >= dusk ? "night" : "day";
}

export interface PlannerRouteWeatherProps {
  /** The selected route, or `null` while there is nothing to preview. */
  readonly route: (Pick<PlannerPreparationRoute, "geometry" | "durationSeconds"> & { readonly distanceMeters?: number }) | null;
  /** The selected ride's surface (shares of the line); with gravel or dirt on it, say how wet that dirt is. */
  readonly surfaceRuns?: readonly DirtRunShare[] | undefined;
  /** The selected ride's turn instructions on this same line, so the low-sun line can name the road. */
  readonly instructions?: readonly RouteInstruction[] | undefined;
  readonly departure: DepartureIntent;
  readonly time: TimeIntent;
  /** The ride's points, so an arrival at a stop leaves by the legs up to it. */
  readonly ride?: Pick<RideIntent, "start" | "stops" | "finish"> | undefined;
  readonly showVerdict?: boolean;
  readonly onExpand?: (() => void) | undefined;
  /** Sets the ride's departure: "Leave then" on the best time to ride. */
  readonly onDepartureChange?: ((departure: DepartureIntent) => void) | undefined;
  /**
   * "70 mi to the start" when leaving now means riding there first. Nobody knows
   * yet when the ride itself begins, so nothing here may promise dark, light or
   * an hour to leave; the sky is still worth reading.
   */
  readonly toStart?: string | null | undefined;
}

export function PlannerRouteWeather({ route, departure, time, ride, showVerdict = true, onExpand, onDepartureChange, surfaceRuns, instructions, toStart = null }: PlannerRouteWeatherProps) {
  const durationSeconds =
    route === null || !Number.isFinite(route.durationSeconds) || route.durationSeconds <= 0
      ? null
      : route.durationSeconds;
  const { departureAt, riderTimeZone } = usePlannerDaylight({ departure, time, durationSeconds, ride, line: route?.geometry });
  const subject: RouteWeatherSubject | null =
    route === null || departureAt === null || durationSeconds === null
      ? null
      // Whole minutes: the clock ticks once a minute, so a remount in the same
      // minute reuses the same answer instead of asking again.
      : { line: route.geometry, departureTime: new Date(Math.floor(Date.parse(departureAt) / 60_000) * 60_000).toISOString(), durationSeconds };
  const state = useRouteWeather(subject);
  // A separate, optional provider: the dirt line shows even when the forecast is down.
  const dirt = useDirtAfterRain(route?.geometry ?? null, showVerdict ? surfaceRuns : undefined, route?.distanceMeters, departureAt);
  const dirtWarning = dirtAfterRainWarns(dirt) && dirt !== null ? <DirtAfterRainLine verdict={dirt} /> : null;
  const dirtFact = dirt !== null && !dirtAfterRainWarns(dirt) ? <DirtAfterRainLine verdict={dirt} /> : null;
  // Geometry, not weather: the low sun line shows even when the forecast is down.
  const glare = underTheSky(
    useSunGlare(showVerdict && toStart === null ? route?.geometry ?? null : null, departureAt, durationSeconds, riderTimeZone ?? null, instructions),
    state.status === "ready" ? state.report.samples : null,
  );
  const glareLine = glare === null ? null : <SunGlareLine reading={glare} />;
  // Best time to ride: only when the rider picks the departure (an arrive-by or
  // return-by ride leaves when it must), and never for a hike.
  const picksDeparture = time.kind === "none" || time.kind === "budget";
  const asksWindow = showVerdict && toStart === null && picksDeparture && route !== null && durationSeconds !== null;
  // The minute clock keeps "today"/"tomorrow" true and refreshes an answer a tab has held too long.
  const clock = useMinuteClock(asksWindow);
  const nowMs = clock === null ? null : Date.parse(clock);
  const rideWindow = useRideWindow(asksWindow
    ? { line: route.geometry, durationSeconds, distanceMeters: route.distanceMeters ?? null, timeZone: riderTimeZone ?? null }
    : null, nowMs);
  const best = departureAt === null || nowMs === null ? null : bestTimeReading(rideWindow, Date.parse(departureAt), nowMs, riderTimeZone ?? null);
  const bestLine = best === null ? null : <BestTimeLine reading={best}
    onLeave={onDepartureChange === undefined ? undefined : (at) => onDepartureChange(at === null ? { kind: "now" } : { kind: "future", at })} />;
  if (subject === null || departureAt === null || durationSeconds === null) return null;
  // Lines out of the fold; a phone's half sheet folds them behind the conditions row, which then wears a dot.
  const outOfFold = (best?.prominent ? 1 : 0) + (glare?.prominent ? 1 : 0) + (dirtWarning === null ? 0 : 1);
  const strip = <RouteWeatherStrip state={state} timeZone={riderTimeZone ?? null} />;
  if (!showVerdict) return <div className="og-route-weather-well" data-testid="planner-route-weather">{strip}</div>;

  const leavesNow = toStart === null && plannerDepartureOf({ departure, time, durationSeconds, ride, line: subject.line }).kind === "now";
  const finish = Date.parse(departureAt) + (durationSeconds + lingerSeconds(ride?.stops ?? [])) * 1000;
  const end = subject.line.at(-1);
  const startLight = toStart !== null ? "day" : departureDaylight(subject.line[0], departureAt);
  const arrival = new Date(finish).toISOString();
  const sunset = end && sunsetOnDepartureDay(end, arrival);
  const sunrise = end && sunriseOnDepartureDay(end, arrival);
  const beforeDawn = toStart === null && sunrise && finish < Date.parse(sunrise);
  const margin = toStart === null && sunset && sunrise ? Math.round((Date.parse(sunset.sunset) - finish) / 60_000) : null;
  const light = toStart !== null ? `${toStart} first. This forecast is for being there now.`
    : beforeDawn ? "Finish before sunrise" : margin === null ? "Sunset unknown"
    : margin === 0 ? "Finish at sunset" : `Finish ${formatDuration(Math.abs(margin) * 60)} ${margin > 0 ? "before" : "after"} sunset`;
  if (state.status !== "ready") return <div className="og-route-weather-well" data-testid="planner-route-weather" data-loud={outOfFold > 0 || undefined}>
    <details>
      <summary data-testid="ride-conditions" onClick={onExpand}>
        <WeatherGlyph kind="unknown" />
        {state.status === "loading"
          ? <strong data-testid="route-weather-loading" role="status">Checking the forecast…</strong>
          : <strong data-testid="route-weather-unavailable">Forecast unavailable</strong>}
      </summary>
      <div className="og-condition-facts"><span data-testid="ride-daylight">{light}</span>{glare?.prominent ? null : glareLine}{best?.prominent ? null : bestLine}{dirtFact}</div>
    </details>
    {best?.prominent ? bestLine : null}
    {glare?.prominent ? glareLine : null}
    {dirtWarning}
  </div>;

  const { verdict, peak, later, temperature, strongest, partial } = conditions(
    state.report.samples, beforeDawn ? -1 : margin, leavesNow, startLight,
  );
  const feel = rideFeelOf(state.report.samples, route?.distanceMeters, durationSeconds);
  const feelLine = feel === null ? null : <RideFeelLine feel={feel} />;
  const loud = outOfFold + (feel?.prominent ? 1 : 0) > 0;
  const rain = peak === null ? "Unknown" : `${Math.round(peak)}%`;
  const wind = strongest ? `${Math.round(strongest.windMph!)} mph` : "Unknown";
  return <div className="og-route-weather-well" data-testid="planner-route-weather" data-loud={loud || undefined}><details>
    <summary data-testid="ride-conditions" onClick={onExpand} aria-label={`Ride conditions. ${verdict}. Peak rain chance ${rain}. ${light}.`}>
      <WeatherGlyph kind={routeWeatherGlyph(state.report)} />
      <strong data-testid="ride-verdict">{verdict}</strong>
      {peak === null ? null : <span>{rain}</span>}
    </summary>
    <div className="og-condition-facts" data-testid="ride-forecast">
      <dl>
        <div><dt>Rain up to</dt><dd>{rain}</dd></div>
        <div><dt>Temp</dt><dd>{temperature}</dd></div>
        <div><dt>Wind up to</dt><dd>{wind}</dd></div>
      </dl>
      <strong data-testid="ride-daylight">{light}</strong>
      {partial && <span>Some miles have missing readings.</span>}
      {leavesNow && later !== null && <span>Leave in an hour · rain up to {Math.round(later)}%{margin !== null && !beforeDawn && margin > 0 && margin < 60 ? ", finish after sunset" : ""}</span>}
      {feel?.prominent ? null : feelLine}
      {glare?.prominent ? null : glareLine}
      {best?.prominent ? null : bestLine}
      {dirtFact}
      {strip}
    </div>
  </details>{best?.prominent ? bestLine : null}{glare?.prominent ? glareLine : null}{feel?.prominent ? feelLine : null}{dirtWarning}</div>;
}
