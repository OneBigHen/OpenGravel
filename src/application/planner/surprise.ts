import { sunriseOnDepartureDay, sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import { routeBends } from "@/application/ride-session/curves-ahead";
import { bearingDegrees, loopCentroid } from "./loop-heading";
import { topCurvyRoad } from "@/application/roads/known-roads";
import type { Coordinate, LoopHeading } from "@/domain/ride/types";
import { SUNSET_LOOP_MARGIN_MINUTES } from "./loop-until-sunset";
import { arrivalClock } from "./arrival";
import { formatDistance, formatDuration } from "./measurements";

type Direction = Exclude<LoopHeading, "any">;

export function surpriseHeading(previous: LoopHeading = "any", random = Math.random()): Direction {
  const directions = (["north", "east", "south", "west"] as const).filter(value => value !== previous);
  return directions[Math.floor(random * directions.length)] ?? directions[0]!;
}

/** Keep the whole requested window inside daylight, including the router's allowance. */
export function surpriseBudget(minutes: number | null, dark: boolean) {
  if (dark || minutes === null || minutes < 45) {
    const note = dark ? "Already dark · Short loop" : minutes === null
      ? "Daylight unknown · Short loop" : "Under 45 min of light · Evening loop";
    return { targetMinutes: 20, toleranceMinutes: 5, note };
  }
  const limit = Math.floor(minutes) - SUNSET_LOOP_MARGIN_MINUTES;
  const toleranceMinutes = Math.min(15, Math.floor(limit / 5));
  return { targetMinutes: Math.min(120, limit - toleranceMinutes), toleranceMinutes, note: null };
}

export function surprisePlan(coordinate: Coordinate, previous: LoopHeading, now: Date) {
  const start = now.getTime();
  const sunrise = sunriseOnDepartureDay(coordinate, now.toISOString());
  const setting = sunsetOnDepartureDay(coordinate, now.toISOString());
  const sunset = setting === null ? null : Date.parse(setting.sunset);
  const dark = (sunrise !== null && start < Date.parse(sunrise)) || (sunset !== null && start >= sunset);
  const budget = surpriseBudget(sunset === null ? null : (sunset - start) / 60000, dark);
  return { ...budget, start, sunset: dark ? null : sunset, heading: surpriseHeading(previous) };
}

export function surpriseReturn(plan: ReturnType<typeof surprisePlan>, seconds: number, now = plan.start) {
  const end = Math.max(plan.start, now) + seconds * 1000;
  const left = plan.sunset === null ? null : Math.floor((plan.sunset - end) / 60000);
  const margin = left === null ? "" : left === 0 ? " · Around sunset"
    : `, ${formatDuration(Math.abs(left) * 60)} ${left < 0 ? "after" : "before"} sunset`;
  return `Back by ${arrivalClock(end)}${margin}`;
}

export function surpriseHero(plan: ReturnType<typeof surprisePlan>, seconds: number,
  evidence: unknown, line: readonly Coordinate[]) {
  const road = topCurvyRoad(evidence);
  const centre = loopCentroid(line);
  const heading = centre && line[0] ? ["north", "east", "south", "west"][Math.round(bearingDegrees(line[0], centre) / 90) % 4] : null;
  const bend = road ? undefined : routeBends(line).sort((a, b) => b.turnDegrees - a.turnDegrees)[0];
  return {
    // "Head west and back" read as an out-and-back; a loop is named as one.
    title: road ? `${road.name} loop` : heading ? `${heading[0]!.toUpperCase()}${heading.slice(1)} loop` : "Surprise loop",
    back: surpriseReturn(plan, seconds),
    plan, seconds,
    note: plan.note,
    curve: road ? `${formatDistance(road.riddenMeters)} of curves on ${road.name}`
      : bend ? `${bend.severity === "hairpin" ? "Hairpin" : "Tight"} ${bend.direction} at ${formatDistance(bend.startMeters)}` : null,
  };
}
