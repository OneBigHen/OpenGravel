import { isBendCrashes, type BendCrashes } from "./bend-crashes";
import { isRoadGrip, type RoadGrip } from "./grip";
import { isLaneApproaches, type LaneApproach } from "./lanes";

/**
 * Water crossings on a ride: the fords OpenStreetMap has on the ride's own
 * roads, and how high the nearest measured river runs today. Nothing here says
 * a crossing is safe, and a ride with none mapped is told nothing.
 */

export type RiverLevel = "very-low" | "low" | "normal" | "high" | "very-high";

export interface CrossingRiver {
  /** "Pine Creek at Cedar Run". */
  readonly name: string;
  readonly level: RiverLevel;
  /** From the crossing nearest to it, in a straight line. */
  readonly awayMeters: number;
}

export interface WaterCrossings {
  /** How far into the ride each one is, in riding order. */
  readonly alongMeters: readonly number[];
  /** `null`: no river with a usable reading near any of them. */
  readonly river: CrossingRiver | null;
  /** The rivers were asked about and answered. */
  readonly riversRead: boolean;
  /** Tracks and steel decks on the same line, told by the same map; left out when there are none. */
  readonly grip?: RoadGrip;
  /** Bends on it where motorcycles crashed again and again; left out when no report says so. */
  readonly bends?: BendCrashes;
  /** The lanes painted before the junctions on it; left out when none are mapped. */
  readonly lanes?: readonly LaneApproach[];
}

export const isWaterCrossings = (value: unknown): value is WaterCrossings => {
  const said = value as Partial<WaterCrossings> | null;
  return typeof said === "object" && said !== null && Array.isArray(said.alongMeters) && said.alongMeters.every((meters) => typeof meters === "number")
    && typeof said.riversRead === "boolean" && (said.river === null || typeof said.river?.name === "string")
    && (said.grip === undefined || isRoadGrip(said.grip))
    && (said.bends === undefined || isBendCrashes(said.bends))
    && (said.lanes === undefined || isLaneApproaches(said.lanes));
};

const METERS_PER_MILE = 1609.344;
const mile = (meters: number): string => { const miles = meters / METERS_PER_MILE; return miles < 10 ? miles.toFixed(1) : String(Math.round(miles)); };

/** "3 water crossings on the map, at miles 4.2, 11 and 18". */
export function crossingsLine({ alongMeters }: WaterCrossings): string {
  const [first] = alongMeters;
  if (alongMeters.length === 1) return `1 water crossing on the map, at mile ${mile(first!)}`;
  if (alongMeters.length > 4) return `${alongMeters.length} water crossings on the map, the first at mile ${mile(first!)}`;
  const at = alongMeters.map(mile);
  return `${alongMeters.length} water crossings on the map, at miles ${at.slice(0, -1).join(", ")} and ${at.at(-1)!}`;
}

export interface RiverLine { readonly text: string; readonly tone: "warn" | "unknown" }

/** What the nearest gauge says, and what it does not. */
export function riverLine({ river, riversRead }: WaterCrossings): RiverLine {
  if (!riversRead) return { text: "River levels couldn't be checked. Look before you ride in.", tone: "unknown" };
  if (river === null) return { text: "No river reading nearby, so the depth is unknown. Look before you ride in.", tone: "unknown" };
  const where = `${river.name}, ${mile(river.awayMeters)} mi away, is`;
  if (river.level === "very-high") return { text: `${where} very high for today's date. The crossings could be deep and fast.`, tone: "warn" };
  if (river.level === "high") return { text: `${where} high for today's date. The crossings may be deeper than usual.`, tone: "warn" };
  return { text: `${where} ${river.level === "normal" ? "normal" : river.level === "low" ? "low" : "very low"} for today's date. A creek can still be deeper: look first.`, tone: "unknown" };
}

/** The first one, with enough road around it to see on the map. */
export function firstCrossingStretch(alongMeters: readonly number[]): { readonly fromMeters: number; readonly toMeters: number } {
  return { fromMeters: Math.max(0, alongMeters[0]! - 400), toMeters: alongMeters[0]! + 400 };
}

