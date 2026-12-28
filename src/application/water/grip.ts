/**
 * What takes a motorcycle's tires on an ordinary road: rails that cross it at a
 * sharp angle, and bridges with a bare steel deck. From OpenStreetMap; a ride
 * with none mapped is told nothing, never that its roads are free of them.
 */

export interface RoadGrip {
  /** How far into the ride rails cross its road at less than 45 degrees. */
  readonly rails: readonly number[];
  /** How far into the ride each bridge with a steel deck starts. */
  readonly decks: readonly number[];
}

const areMeters = (value: unknown): boolean => Array.isArray(value) && value.every((meters) => typeof meters === "number" && Number.isFinite(meters));
export const isRoadGrip = (value: unknown): value is RoadGrip => {
  const said = value as Partial<RoadGrip> | null;
  return typeof said === "object" && said !== null && areMeters(said.rails) && areMeters(said.decks);
};

const METERS_PER_MILE = 1609.344;
const mile = (meters: number): string => { const miles = meters / METERS_PER_MILE; return miles < 10 ? miles.toFixed(1) : String(Math.round(miles)); };

function placesOf(what: string, meters: readonly number[]): string {
  if (meters.length === 1) return `${what} at mile ${mile(meters[0]!)}`;
  if (meters.length > 4) return `${what} in ${meters.length} places, the first at mile ${mile(meters[0]!)}`;
  const at = meters.map(mile);
  return `${what} at miles ${at.slice(0, -1).join(", ")} and ${at.at(-1)!}`;
}

export interface GripLine { readonly kind: "rails" | "decks"; readonly text: string; readonly fromMeters: number }

/** "Angled railroad tracks at miles 4.2 and 11". */
export function gripLines({ rails, decks }: RoadGrip): readonly GripLine[] {
  return [
    ...(rails.length === 0 ? [] : [{ kind: "rails" as const, text: placesOf("Angled railroad tracks", rails), fromMeters: rails[0]! }]),
    ...(decks.length === 0 ? [] : [{ kind: "decks" as const, text: placesOf("Steel bridge deck", decks), fromMeters: decks[0]! }]),
  ];
}
