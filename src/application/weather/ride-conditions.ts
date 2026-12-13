import type { SunState } from "@/application/long-trip/daylight";
import { ROUTE_RAIN_CHANCE_PCT, type RouteWeatherReading, type RouteWeatherSample } from "./route-weather";

type Reading = Pick<RouteWeatherSample, "mile" | "later" | keyof RouteWeatherReading>;

function caution(reading: RouteWeatherReading) {
  const sky = reading.shortForecast ?? "";
  if (/thunder|t-storm/i.test(sky)) return "Storms possible";
  if (/snow|sleet|freezing|ice|icy/i.test(sky) || (reading.tempF !== null && reading.tempF <= 32)) return "Watch for ice";
  if (/fog|smoke/i.test(sky)) return "Low visibility possible";
  if (reading.windMph !== null && reading.windMph >= 25) return "Strong winds";
  return null;
}

function complete(reading: RouteWeatherReading) {
  return reading.tempF !== null && reading.windMph !== null && reading.rainChancePct !== null;
}

function rainy(reading: RouteWeatherReading) {
  return (reading.rainChancePct ?? 0) >= ROUTE_RAIN_CHANCE_PCT || /rain|showers|drizzle/i.test(reading.shortForecast ?? "");
}

/** Compare the same road at two departures. Never trade daylight for a dry forecast. */
export function conditions(samples: readonly Reading[], lightMinutes: number | null, now: boolean, departureLight: SunState | null) {
  const temps = samples.flatMap(s => s.tempF === null ? [] : [Math.round(s.tempF)]);
  const low = Math.min(...temps), high = Math.max(...temps);
  const temperature = !temps.length ? "Unknown" : low === high ? `${low}°F` : `${low}–${high}°F`;
  const winds = samples.filter(s => s.windMph !== null);
  const strongest = winds.sort((a, b) => b.windMph! - a.windMph!)[0];
  const chances = samples.flatMap(s => s.rainChancePct === null ? [] : [s.rainChancePct]);
  const peak = chances.length ? Math.max(...chances) : null;
  const later = samples.length && samples.every(s => s.later?.rainChancePct != null)
    ? Math.max(...samples.map(s => s.later!.rainChancePct!)) : null;
  const wet = samples.find(rainy);
  const hazards: (string | null)[] = samples.map(caution);
  const warning = ["Storms possible", "Watch for ice", "Low visibility possible", "Strong winds"]
    .find(label => hazards.includes(label));
  const partial = !samples.length || !samples.every(complete);
  const wait = now && departureLight === "day" && !partial && lightMinutes !== null && lightMinutes > 60
    && later !== null && peak !== null && peak - later >= 20
    && samples.every(s => s.later && complete(s.later) && !rainy(s.later) && !caution(s.later));
  function verdict() {
    if (warning) return warning;
    if (wet && wait) return "Better in an hour";
    if (wet) {
      const where = wet.mile < 1 ? "at the start" : `from mile ${Math.round(wet.mile)}`;
      return `${(wet.rainChancePct ?? 0) >= 60 ? "Wet" : "Rain possible"} ${where}`;
    }
    if (partial) return peak === null ? "Forecast unavailable" : "Partial forecast";
    if (departureLight === "night") return "Starts in the dark";
    if (departureLight === null) return "Departure daylight unknown";
    if (lightMinutes === null) return "Low chance of rain";
    if (lightMinutes === 0) return "Finish at sunset";
    if (lightMinutes < 0) return "Finish after dark";
    return now ? "Good to go now" : "Looks good as planned";
  }
  return { verdict: verdict(), peak, later, temperature, strongest, partial };
}
