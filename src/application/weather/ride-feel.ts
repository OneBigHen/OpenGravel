/**
 * "Dress for 34°F": what the air feels like at riding speed, at the coldest
 * point of the ride, and what that means for gear.
 *
 * A forecast says 45°F. At 50 mph on a motorcycle the rider feels the wind
 * chill of a 50 mph wind, and that is the number that decides heated gear or
 * not. The formula is the National Weather Service wind chill (2001); NWS
 * applies it at or below 50°F, and the motorcycle charts riders use extend the
 * same formula into the 60s, so this does too (up to 65°F), and says
 * "about".
 *
 * Honest limits:
 * - The speed is the route's own average (its distance over its duration),
 *   rounded to 5 mph: the rider at 60 mph on the open stretch feels colder,
 *   so the words say "at 45 mph", never "on this ride".
 * - Wind direction is not known here, so a head or tail wind is not added.
 * - A sample with no temperature is unknown, never warm. With fewer than half
 *   the samples measured there is no line at all.
 *
 * Pure: no clock, no provider.
 */

/** NWS uses the formula at or below 50°F; rider charts extend it into the mid 60s. */
export const WIND_CHILL_MAX_F = 65;

/** The slowest speed "Dress for" assumes. */
export const DRESS_SPEED_FLOOR_MPH = 40;

/** NWS wind chill (°F) for air at `tempF` moving at `mph`. Below 3 mph it is the air itself. */
export function windChillF(tempF: number, mph: number): number {
  if (!Number.isFinite(tempF) || !Number.isFinite(mph)) return tempF;
  if (mph < 3 || tempF > WIND_CHILL_MAX_F) return tempF;
  const v = mph ** 0.16;
  const chill = 35.74 + 0.6215 * tempF - 35.75 * v + 0.4275 * tempF * v;
  return Math.min(tempF, chill);
}

/**
 * The air speed to dress for: the route's average, rounded to 5 mph, but never
 * under 40 (an average counts villages and junctions; the open road between
 * them is faster, and that is where the cold bites) nor over 70. `null` when
 * unmeasurable. The words always name the speed, so the rider can read it.
 */
export function ridingSpeedMph(distanceMeters: number | null | undefined, durationSeconds: number | null | undefined): number | null {
  if (distanceMeters == null || durationSeconds == null) return null;
  if (!Number.isFinite(distanceMeters) || !Number.isFinite(durationSeconds) || distanceMeters <= 0 || durationSeconds <= 0) return null;
  const mph = (distanceMeters / 1609.344) / (durationSeconds / 3600);
  return Math.min(70, Math.max(DRESS_SPEED_FLOOR_MPH, Math.round(mph / 5) * 5));
}

export type GearTier = "freezing" | "cold" | "chilly" | "cool" | "comfortable" | "warm" | "hot";

export interface RideFeelSample {
  readonly mile: number;
  readonly eta: string | null;
  readonly tempF: number | null;
}

export interface RideFeel {
  readonly tier: GearTier;
  /** "Dress for 34°F" or, warm, "Mesh weather". */
  readonly title: string;
  /** "41°F air feels like 34°F at 45 mph near mile 24 · heated gear, winter gloves". */
  readonly detail: string;
  /** The coldest felt temperature, rounded. */
  readonly feelsF: number;
  readonly speedMph: number;
  /** True when the card should show it without a tap (cold enough to change what you wear). */
  readonly prominent: boolean;
}

const GEAR: Readonly<Record<GearTier, string>> = {
  freezing: "heated gear, winter gloves, cover your neck",
  cold: "heated or thermal layer, winter gloves",
  chilly: "jacket liner in, warm gloves",
  cool: "a mid layer under the jacket",
  comfortable: "your usual gear",
  warm: "vented gear",
  hot: "vented gear, carry water",
};

/** The cold end of the ride decides first: a hot afternoon never hides a cold start. */
function tierFor(feelsF: number, warmestF: number): GearTier {
  if (feelsF <= 32) return "freezing";
  if (feelsF <= 45) return "cold";
  if (feelsF <= 55) return "chilly";
  if (warmestF >= 90) return "hot";
  if (feelsF <= 65) return "cool";
  if (warmestF >= 80) return "warm";
  return "comfortable";
}

/**
 * The felt temperature of the ride at `speedMph`, or `null` when too few
 * samples carry a temperature (unknown is never comfortable).
 */
export function rideFeel(samples: readonly RideFeelSample[], speedMph: number | null): RideFeel | null {
  if (speedMph === null || samples.length === 0) return null;
  const measured = samples.filter((sample): sample is RideFeelSample & { tempF: number } => sample.tempF !== null && Number.isFinite(sample.tempF));
  if (measured.length * 2 < samples.length) return null;
  const felt = measured.map((sample) => ({ sample, feels: windChillF(sample.tempF, speedMph) }));
  const coldest = felt.reduce((low, entry) => (entry.feels < low.feels ? entry : low));
  const warmestF = Math.max(...measured.map((sample) => sample.tempF));
  const feelsF = Math.round(coldest.feels);
  const airF = Math.round(coldest.sample.tempF);
  const tier = tierFor(feelsF, warmestF);
  const where = coldest.sample.mile < 1 ? "at the start" : `near mile ${Math.round(coldest.sample.mile)}`;
  const partial = measured.length < samples.length ? " where measured" : "";
  if (tier === "hot" || tier === "warm" || tier === "comfortable") {
    const title = tier === "hot" ? `Hot ride, up to ${Math.round(warmestF)}°F` : tier === "warm" ? "Mesh weather" : "Comfortable riding air";
    return { tier, title, detail: `${GEAR[tier]}${partial}`, feelsF, speedMph, prominent: tier === "hot" };
  }
  const air = airF === feelsF ? `${airF}°F air` : `${airF}°F air feels like about ${feelsF}°F at ${speedMph} mph`;
  // A cold start that turns warm: say so, so the rider packs layers they can shed.
  const warms = warmestF >= 75 ? ` · warms to ${Math.round(warmestF)}°F later, wear layers you can shed` : "";
  return {
    tier,
    title: `Dress for ${feelsF}°F`,
    detail: `${air} ${where}${partial} · ${GEAR[tier]}${warms}`,
    feelsF,
    speedMph,
    prominent: tier === "freezing" || tier === "cold" || tier === "chilly",
  };
}
