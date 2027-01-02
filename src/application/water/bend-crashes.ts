/**
 * Bends where motorcycles have crashed again and again, from the police reports
 * a state publishes (today Pennsylvania's, through PennDOT). A busy road has
 * more of them than a quiet one, so this names places to take care, and a ride
 * with none is told nothing: it never says its bends are safe.
 */

export interface BendCrashSpot {
  /** How far into the ride the first and the last of them are. */
  readonly fromMeters: number;
  readonly toMeters: number;
  readonly crashes: number;
  /** How many of them killed or seriously hurt somebody. */
  readonly severe: number;
}
export interface BendCrashes { readonly fromYear: number; readonly toYear: number; readonly spots: readonly BendCrashSpot[] }

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const isBendCrashes = (value: unknown): value is BendCrashes => {
  const said = value as Partial<BendCrashes> | null;
  return typeof said === "object" && said !== null && isNumber(said.fromYear) && isNumber(said.toYear) && Array.isArray(said.spots)
    && said.spots.every((spot: Partial<BendCrashSpot> | null) => [spot?.fromMeters, spot?.toMeters, spot?.crashes, spot?.severe].every(isNumber));
};

const METERS_PER_MILE = 1609.344;
const mile = (meters: number): string => { const miles = meters / METERS_PER_MILE; return miles < 10 ? miles.toFixed(1) : String(Math.round(miles)); };

export interface BendLine { readonly text: string; readonly fromMeters: number }

/** "5 motorcycle crashes on the bends at mile 4.2, 2 of them serious (PennDOT, 2018 to 2025)"; the worst place leads. */
export function bendLine({ fromYear, toYear, spots }: BendCrashes): BendLine | null {
  const worst = [...spots].sort((a, b) => b.crashes - a.crashes || b.severe - a.severe || a.fromMeters - b.fromMeters)[0];
  if (worst === undefined) return null;
  const serious = worst.severe === 0 ? "" : `, ${worst.severe === worst.crashes ? "all" : worst.severe} of them serious`;
  const others = spots.length - 1;
  const more = others === 0 ? "" : `, and ${others} more ${others === 1 ? "place" : "places"} like it`;
  return { text: `${worst.crashes} motorcycle crashes on the bends at mile ${mile(worst.fromMeters)}${serious}${more} (PennDOT, ${fromYear} to ${toYear})`, fromMeters: worst.fromMeters };
}
