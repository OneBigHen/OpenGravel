/**
 * Which lane to be in at a turn, from the arrows painted before it. OpenStreetMap
 * has them for the busier junctions; where it has none, or they do not say which
 * lane goes the ride's way, nothing is shown: never a guess.
 */

/** One marked stretch: where along the ride it ends, and its lanes from left to right, `left|through|through;right`. */
export interface LaneApproach { readonly atMeters: number; readonly lanes: string }

/** The way an arrow points, and whether that lane goes where the ride goes. */
export interface TurnLane { readonly arrow: LaneArrow; readonly use: boolean }
export type LaneArrow = "left" | "slight-left" | "straight" | "slight-right" | "right" | "uturn";

export const isLaneApproaches = (value: unknown): value is readonly LaneApproach[] =>
  Array.isArray(value) && value.every((one: Partial<LaneApproach> | null) => typeof one?.atMeters === "number" && typeof one.lanes === "string");

/** The marks end at the junction, or at the crosswalk just before it. */
const BEFORE_METERS = 70;
const PAST_METERS = 15;

/** The arrows that serve a turn, best first: a "slight left" lane is only for a left where no lane says "left". */
const SERVES: Readonly<Record<string, readonly (readonly string[])[]>> = {
  left: [["left", "sharp_left"], ["slight_left"]],
  right: [["right", "sharp_right"], ["slight_right"]],
  "slight-left": [["slight_left"], ["left"]],
  "slight-right": [["slight_right"], ["right"]],
  "keep-left": [["slight_left"]],
  "keep-right": [["slight_right"]],
  uturn: [["reverse"]],
  straight: [["through", ""]],
};
const ARROWS: Readonly<Record<string, LaneArrow>> = {
  left: "left", sharp_left: "left", slight_left: "slight-left", merge_to_left: "slight-left", through: "straight", "": "straight",
  right: "right", sharp_right: "right", slight_right: "slight-right", merge_to_right: "slight-right", reverse: "uturn",
};
const PLAINEST = ["through", "left", "right", "slight_left", "slight_right", "reverse"];

/** The lanes before the turn `turnMeters` along the ride, when the turn became the next one `fromMeters` along it; `null` when the marks do not help. */
export function lanesForTurn(approaches: readonly LaneApproach[], turnMeters: number, fromMeters: number, glyph: string): readonly TurnLane[] | null {
  const serves = SERVES[glyph];
  if (serves === undefined) return null;
  let nearest: LaneApproach | null = null;
  for (const one of approaches) {
    // What was already behind the rider then belongs to the junction before.
    if (one.atMeters <= fromMeters) continue;
    if (one.atMeters < turnMeters - BEFORE_METERS || one.atMeters > turnMeters + PAST_METERS) continue;
    if (nearest === null || Math.abs(one.atMeters - turnMeters) < Math.abs(nearest.atMeters - turnMeters)) nearest = one;
  }
  if (nearest === null) return null;
  const lanes = nearest.lanes.split("|").map((lane) => lane.split(";"));
  const wanted = serves.find((ways) => lanes.some((lane) => lane.some((way) => ways.includes(way))));
  if (wanted === undefined) return null;
  const told = lanes.map((lane): TurnLane => {
    const mine = lane.find((way) => wanted.includes(way));
    return { arrow: ARROWS[mine ?? PLAINEST.find((way) => lane.includes(way)) ?? lane[0]!] ?? "straight", use: mine !== undefined };
  });
  return told.every(({ use }) => use) ? null : told;
}

const NUMBERS = ["", "", "two", "three", "four", "five", "six", "seven"];
/** "Use the left lane", "Use the right two lanes", "Use lane 2 of 4". */
export function laneWords(lanes: readonly TurnLane[]): string {
  const used = lanes.flatMap(({ use }, nth) => (use ? [nth] : []));
  const [first, last] = [used[0]!, used.at(-1)!];
  if (last - first + 1 !== used.length) return `Use lanes ${used.map((nth) => nth + 1).join(" and ")} of ${lanes.length}`;
  const many = used.length === 1 ? "lane" : `${NUMBERS[used.length]} lanes`;
  if (first === 0) return `Use the left ${many}`;
  if (last === lanes.length - 1) return `Use the right ${many}`;
  if (lanes.length % 2 === 1 && used.length === 1 && first === (lanes.length - 1) / 2) return "Use the middle lane";
  return used.length === 1 ? `Use lane ${first + 1} of ${lanes.length}` : `Use lanes ${first + 1} to ${last + 1} of ${lanes.length}`;
}
